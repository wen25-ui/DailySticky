'use strict';

/**
 * P5 手测驱动（临时脚本，不属于产品代码）：
 * 用 CDP 操作真实 Electron 窗口验证任务备注，并保存截图、data.json 与导出文件。
 *
 * 用法：node docs/归档/证据/P5/verify.js
 */

const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const { spawn } = require('node:child_process');

// 仓库根 = 最近一个含 package.json 的祖先目录（本脚本可放在仓库任意层级）
function findRepoRoot(start) {
  let dir = start;
  while (!fs.existsSync(path.join(dir, 'package.json'))) {
    const parent = path.dirname(dir);
    if (parent === dir) throw new Error('找不到 package.json（repo root）');
    dir = parent;
  }
  return dir;
}
const ROOT = findRepoRoot(__dirname);
const ELECTRON = path.join(ROOT, 'node_modules', 'electron', 'dist', 'electron.exe');
const EVIDENCE = __dirname;
const DATA_DIR = path.join(EVIDENCE, 'data');
const PORT = 9333;
const INSPECT_PORT = 9229;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const pad = (n) => String(n).padStart(2, '0');
const dateStr = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const shift = (text, days) => {
  const [y, m, d] = text.split('-').map(Number);
  const base = new Date(y, m - 1, d);
  base.setDate(base.getDate() + days);
  return dateStr(base);
};

function seed(dir, data) {
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'data.json'), JSON.stringify(data, null, 2), 'utf8');
}

const readData = (dir) => JSON.parse(fs.readFileSync(path.join(dir, 'data.json'), 'utf8'));

function getJson(url) {
  return new Promise((resolve, reject) => {
    http
      .get(url, (res) => {
        let body = '';
        res.on('data', (c) => (body += c));
        res.on('end', () => {
          try {
            resolve(JSON.parse(body));
          } catch (err) {
            reject(err);
          }
        });
      })
      .on('error', reject);
  });
}

async function waitForTarget(url, predicate, timeout = 20000) {
  const started = Date.now();
  while (Date.now() - started < timeout) {
    try {
      const list = await getJson(url);
      const target = list.find(predicate);
      if (target && target.webSocketDebuggerUrl) return target;
    } catch {
      /* not up yet */
    }
    await sleep(200);
  }
  throw new Error(`没有等到调试目标: ${url}`);
}

function connect(url) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    ws.onopen = () => resolve(ws);
    ws.onerror = (err) => reject(err);
  });
}

class Cdp {
  constructor(ws) {
    this.ws = ws;
    this.nextId = 0;
    this.pending = new Map();
    ws.onmessage = (event) => {
      const msg = JSON.parse(event.data);
      if (!msg.id || !this.pending.has(msg.id)) return;
      const { resolve, reject } = this.pending.get(msg.id);
      this.pending.delete(msg.id);
      if (msg.error) reject(new Error(JSON.stringify(msg.error)));
      else resolve(msg.result);
    };
  }

  send(method, params = {}) {
    const id = ++this.nextId;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  async eval(expression, awaitPromise = true) {
    const result = await this.send('Runtime.evaluate', {
      expression,
      awaitPromise,
      returnByValue: true,
    });
    if (result.exceptionDetails) {
      throw new Error(
        `${result.exceptionDetails.text} ${JSON.stringify(result.exceptionDetails.exception || {})}`
      );
    }
    return result.result ? result.result.value : undefined;
  }

  async shot(file) {
    try {
      await this.send('Page.enable');
    } catch {
      /* ignore */
    }
    const shot = await this.send('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(file, Buffer.from(shot.data, 'base64'));
  }
}

async function launch(dataDir = DATA_DIR) {
  const env = { ...process.env, DS_DATA_DIR: dataDir };
  delete env.ELECTRON_RUN_AS_NODE;
  const child = spawn(
    ELECTRON,
    ['.', `--remote-debugging-port=${PORT}`, `--inspect=${INSPECT_PORT}`],
    { cwd: ROOT, env, stdio: 'ignore' }
  );
  const page = await waitForTarget(
    `http://127.0.0.1:${PORT}/json/list`,
    (t) => t.type === 'page' && /index\.html/.test(t.url)
  );
  const renderer = new Cdp(await connect(page.webSocketDebuggerUrl));
  await renderer.send('Runtime.enable');

  let main = null;
  try {
    const mainTarget = await waitForTarget(
      `http://127.0.0.1:${INSPECT_PORT}/json/list`,
      (t) => Boolean(t.webSocketDebuggerUrl),
      8000
    );
    main = new Cdp(await connect(mainTarget.webSocketDebuggerUrl));
    await main.send('Runtime.enable');
  } catch (err) {
    console.log('[warn] 主进程 inspector 未连上：', err.message);
  }

  const ready = await renderer.eval(`new Promise((resolve) => {
    const started = Date.now();
    (function poll() {
      if (window.DS && window.DS.getState()) return resolve(true);
      if (Date.now() - started > 15000) return resolve(false);
      setTimeout(poll, 100);
    })();
  })`);
  if (!ready) throw new Error('渲染层未就绪');
  await sleep(900);
  return { child, renderer, main };
}

async function quit(ctx) {
  try {
    await ctx.renderer.eval("window.ds.appAction('quit'); true", false);
  } catch {
    /* app may die */
  }
  await sleep(1200);
  try {
    ctx.renderer.ws.close();
  } catch {
    /* ignore */
  }
  if (ctx.main) {
    try {
      ctx.main.ws.close();
    } catch {
      /* ignore */
    }
  }
  try {
    ctx.child.kill();
  } catch {
    /* ignore */
  }
  await sleep(300);
}

async function rect(cdp, selector) {
  return cdp.eval(`(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width, h: r.height };
  })()`);
}

async function mouseClick(cdp, point) {
  const x = Math.round(point.x);
  const y = Math.round(point.y);
  await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 });
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 });
}

async function clickSelector(cdp, selector) {
  const box = await rect(cdp, selector);
  if (!box) throw new Error(`未找到元素: ${selector}`);
  await mouseClick(cdp, box);
  await sleep(120);
}

// 点开备注按钮并等到 textarea 真正挂上（点击后是异步渲染，固定 sleep 偶发不够）
async function openNote(cdp, selector) {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    await clickSelector(cdp, selector);
    for (let i = 0; i < 24; i += 1) {
      const open = await cdp.eval("Boolean(document.querySelector('#taskList .note-inline textarea'))");
      if (open) return;
      await sleep(50);
    }
  }
  throw new Error(`备注编辑器没有打开: ${selector}`);
}

async function key(cdp, keyName, code, vk, modifiers = 0) {
  await cdp.send('Input.dispatchKeyEvent', {
    type: 'keyDown',
    key: keyName,
    code,
    windowsVirtualKeyCode: vk,
    nativeVirtualKeyCode: vk,
    modifiers,
  });
  await cdp.send('Input.dispatchKeyEvent', {
    type: 'keyUp',
    key: keyName,
    code,
    windowsVirtualKeyCode: vk,
    nativeVirtualKeyCode: vk,
    modifiers,
  });
  await sleep(80);
}

async function main() {
  const today = dateStr(new Date());
  const yesterday = shift(today, -1);
  seed(DATA_DIR, {
    version: 1,
    lastArchivedDate: today,
    lastTickAt: Date.now(),
    window: { x: null, y: null, w: 360, h: 520, alwaysOnTop: true, opacity: 1 },
    settings: {
      hotkey: 'Ctrl+Alt+Q',
      autoStart: false,
      dnd: { enabled: true, start: '22:00', end: '08:00' },
      repeatIntervalMin: 0,
      repeatLimit: 3,
      sound: false,
      dimOnBlur: true,
      pausedUntil: null,
      shortcutAsked: true,
    },
    tasks: [
      {
        id: 'p5-1',
        title: '写本周周报',
        done: false,
        order: 1,
        createdAt: new Date().toISOString(),
        doneAt: null,
        slot: { start: '14:00', end: '15:00' },
        note: '带上去年的数据\n找组长要模板',
        remind: { count: 0, lastAt: null, snoozeUntil: null, attemptDate: null, voidedDate: null },
        carriedDays: 0,
        carriedReviewed: false,
      },
      {
        id: 'p5-2',
        title: '买咖啡豆',
        done: false,
        order: 2,
        createdAt: new Date().toISOString(),
        doneAt: null,
        slot: null,
        note: '',
        remind: { count: 0, lastAt: null, snoozeUntil: null, attemptDate: null, voidedDate: null },
        carriedDays: 0,
        carriedReviewed: false,
      },
      {
        id: 'p5-3',
        title: '预约体检',
        done: false,
        order: 3,
        createdAt: new Date().toISOString(),
        doneAt: null,
        slot: null,
        note: '',
        remind: { count: 0, lastAt: null, snoozeUntil: null, attemptDate: null, voidedDate: null },
        carriedDays: 0,
        carriedReviewed: false,
      },
    ],
    history: [
      {
        date: yesterday,
        total: 2,
        done: 1,
        items: [
          {
            title: '昨天写了一半的周报',
            doneAt: new Date(Date.now() - 86400000).toISOString(),
            archived: false,
            note: '带上去年的数据\n找组长要模板',
          },
          {
            title: '昨天没做完的杂事',
            doneAt: null,
            archived: true,
            note: '',
          },
        ],
      },
    ],
  });

  const ctx = await launch();
  const out = {};
  const rowSel = (id) => `#taskList .task[data-id="${id}"]`;

  await ctx.renderer.shot(path.join(EVIDENCE, 'p5-collapsed.png'));
  out.collapsed = await ctx.renderer.eval(`(() => {
    const row = document.querySelector('#taskList .task[data-id="p5-1"]');
    const btn = row.querySelector('.note-btn');
    return {
      hasNote: row.classList.contains('has-note'),
      noteButtonOpacity: getComputedStyle(btn).opacity,
      noteButtonTitle: btn.title,
      rowHeight: row.getBoundingClientRect().height,
    };
  })()`);

  // 1) 点开备注（真实鼠标），出现 textarea 并聚焦
  await openNote(ctx.renderer, `${rowSel('p5-1')} .note-btn`);
  out.opened = await ctx.renderer.eval(`(() => {
    const area = document.querySelector('#taskList .note-inline textarea');
    const title = document.querySelector('#taskList .task[data-id="p5-1"] .task-title');
    return {
      exists: Boolean(area),
      value: area ? area.value : null,
      focused: document.activeElement === area,
      noteButtonInRow: Boolean(document.querySelector('#taskList .task[data-id="p5-1"] .note-btn')),
      hint: document.querySelector('#taskList .note-hint') ? document.querySelector('#taskList .note-hint').textContent : null,
      titleLeft: title ? Math.round(title.getBoundingClientRect().left * 10) / 10 : null,
      areaLeft: area ? Math.round(area.getBoundingClientRect().left * 10) / 10 : null,
    };
  })()`);
  await ctx.renderer.shot(path.join(EVIDENCE, 'p5-expanded.png'));

  // 2) Ctrl+Enter 保存并收起
  await ctx.renderer.eval(`(() => {
    const area = document.querySelector('#taskList .note-inline textarea');
    area.value = '第一行：带上去年的数据\\n第二行：找组长要模板\\n第三行：周三前发出';
    area.dispatchEvent(new Event('input', { bubbles: true }));
    area.focus();
    return true;
  })()`);
  await key(ctx.renderer, 'Enter', 'Enter', 13, 2);
  await sleep(350);
  out.savedByCtrlEnter = {
    editorGone: await ctx.renderer.eval("!document.querySelector('#taskList .note-inline')"),
    savedNote: readData(DATA_DIR).tasks.find((t) => t.id === 'p5-1').note,
  };

  // 3) 重新点开，内容还在；再用真实鼠标点击空白处触发 blur 保存
  await openNote(ctx.renderer, `${rowSel('p5-1')} .note-btn`);
  out.reopenedValue = await ctx.renderer.eval(
    "document.querySelector('#taskList .note-inline textarea').value"
  );
  await ctx.renderer.eval(`(() => {
    const area = document.querySelector('#taskList .note-inline textarea');
    area.value = 'blur 保存成功';
    area.dispatchEvent(new Event('input', { bubbles: true }));
    area.focus();
    return true;
  })()`);
  await mouseClick(ctx.renderer, { x: 300, y: 430 });
  await sleep(450);
  out.blurSave = {
    editorGone: await ctx.renderer.eval("!document.querySelector('#taskList .note-inline')"),
    savedNote: readData(DATA_DIR).tasks.find((t) => t.id === 'p5-1').note,
  };

  // 4) Esc 放弃修改
  await openNote(ctx.renderer, `${rowSel('p5-2')} .note-btn`);
  await ctx.renderer.eval(`(() => {
    const area = document.querySelector('#taskList .note-inline textarea');
    area.value = '不该保存的内容';
    area.dispatchEvent(new Event('input', { bubbles: true }));
    area.focus();
    return true;
  })()`);
  await key(ctx.renderer, 'Escape', 'Escape', 27);
  await sleep(300);
  out.escCancel = {
    editorGone: await ctx.renderer.eval("!document.querySelector('#taskList .note-inline')"),
    savedNote: readData(DATA_DIR).tasks.find((t) => t.id === 'p5-2').note,
    buttonBack: await ctx.renderer.eval(
      "Boolean(document.querySelector('#taskList .task[data-id=\"p5-2\"] .note-btn'))"
    ),
  };

  // 5) 清空保存 = 删除备注
  await openNote(ctx.renderer, `${rowSel('p5-2')} .note-btn`);
  await ctx.renderer.eval(`(() => {
    const area = document.querySelector('#taskList .note-inline textarea');
    area.value = '临时内容';
    area.dispatchEvent(new Event('input', { bubbles: true }));
    area.focus();
    return true;
  })()`);
  await key(ctx.renderer, 'Enter', 'Enter', 13, 2);
  await sleep(300);
  await openNote(ctx.renderer, `${rowSel('p5-2')} .note-btn`);
  await ctx.renderer.eval(`(() => {
    const area = document.querySelector('#taskList .note-inline textarea');
    area.value = '   ';
    area.dispatchEvent(new Event('input', { bubbles: true }));
    area.focus();
    return true;
  })()`);
  await key(ctx.renderer, 'Enter', 'Enter', 13, 2);
  await sleep(350);
  // 把鼠标移开，确认空备注时按钮回到暗态（非 hover 为 opacity 0）
  await ctx.renderer.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 10, y: 10 });
  await sleep(250);
  out.cleared = {
    editorGone: await ctx.renderer.eval("!document.querySelector('#taskList .note-inline')"),
    savedNote: readData(DATA_DIR).tasks.find((t) => t.id === 'p5-2').note,
    hasNoteClass: await ctx.renderer.eval(
      "document.querySelector('#taskList .task[data-id=\"p5-2\"]').classList.contains('has-note')"
    ),
    buttonOpacity: await ctx.renderer.eval(
      "getComputedStyle(document.querySelector('#taskList .task[data-id=\"p5-2\"] .note-btn')).opacity"
    ),
  };

  // 6) 展开 A 后点 B：A 的修改先保存，B 展开，且至多一个编辑器
  await openNote(ctx.renderer, `${rowSel('p5-3')} .note-btn`);
  await ctx.renderer.eval(`(() => {
    const area = document.querySelector('#taskList .note-inline textarea');
    area.value = '互斥测试：B 的备注';
    area.dispatchEvent(new Event('input', { bubbles: true }));
    area.focus();
    return true;
  })()`);
  await clickSelector(ctx.renderer, `${rowSel('p5-2')} .note-btn`);
  await sleep(450);
  out.switchRows = {
    openEditors: await ctx.renderer.eval("document.querySelectorAll('#taskList .note-inline').length"),
    activeId: await ctx.renderer.eval(`(() => {
      const row = document.querySelector('#taskList .task.note-open');
      return row ? row.dataset.id : null;
    })()`),
    bSaved: readData(DATA_DIR).tasks.find((t) => t.id === 'p5-3').note,
    aNote: readData(DATA_DIR).tasks.find((t) => t.id === 'p5-1').note,
  };
  await key(ctx.renderer, 'Escape', 'Escape', 27);
  await sleep(200);

  // 7) 记录页展开备注
  await ctx.renderer.eval("document.getElementById('btnHistory').click(); true");
  await sleep(300);
  await ctx.renderer.eval("document.querySelector('#historySheet .history-row').click(); true");
  await sleep(300);
  const historyNote = await ctx.renderer.eval(`(() => {
    const btn = document.querySelector('#historySheet .history-note-btn');
    if (btn) btn.click();
    return {
      buttons: document.querySelectorAll('#historySheet .history-note-btn').length,
      lines: document.querySelectorAll('#historySheet .history-line').length,
    };
  })()`);
  await sleep(250);
  historyNote.blockText = await ctx.renderer.eval(`(() => {
    const block = document.querySelector('#historySheet .history-note');
    return block ? { hidden: block.hidden, text: block.textContent } : null;
  })()`);
  await ctx.renderer.shot(path.join(EVIDENCE, 'p5-history-note.png'));
  out.history = historyNote;
  await ctx.renderer.eval("window.Panels.close(); true");
  await sleep(150);

  // 8) 导出 CSV / Markdown：把主进程的保存对话框换成固定路径
  const csvPath = path.join(EVIDENCE, 'export.csv');
  const mdPath = path.join(EVIDENCE, 'export.md');
  if (ctx.main) {
    try {
      out.patchDialog = await ctx.main.eval(`(() => {
        const binding = process._linkedBinding('electron_browser_dialog');
        binding.showSaveDialog = async () => ({ canceled: false, filePath: ${JSON.stringify(
          csvPath
        )} });
        return 'ok';
      })()`);
    } catch (err) {
      out.patchDialog = `failed: ${err.message}`;
    }
  }
  if (out.patchDialog === 'ok') {
    out.csvResult = await ctx.renderer.eval("window.ds.exportHistory('csv')");
    await sleep(300);
    out.csv = fs.existsSync(csvPath) ? fs.readFileSync(csvPath, 'utf8') : null;

    await ctx.main.eval(`(() => {
      const binding = process._linkedBinding('electron_browser_dialog');
      binding.showSaveDialog = async () => ({ canceled: false, filePath: ${JSON.stringify(
        mdPath
      )} });
      return 'ok';
    })()`);
    out.mdResult = await ctx.renderer.eval("window.ds.exportHistory('md')");
    await sleep(300);
    out.md = fs.existsSync(mdPath) ? fs.readFileSync(mdPath, 'utf8') : null;
  }

  await quit(ctx);

  // 9) 旧数据兼容：P3 形状（完全没有 note 字段）
  const oldDir = path.join(EVIDENCE, 'data-old');
  seed(oldDir, {
    version: 1,
    lastArchivedDate: today,
    lastTickAt: Date.now(),
    window: { x: null, y: null, w: 360, h: 520, alwaysOnTop: true, opacity: 0.8 },
    settings: {
      hotkey: 'Ctrl+Alt+Q',
      autoStart: false,
      dnd: { enabled: true, start: '22:00', end: '08:00' },
      repeatIntervalMin: 0,
      repeatLimit: 3,
      sound: false,
      dimOnBlur: true,
      pausedUntil: null,
      shortcutAsked: true,
    },
    tasks: [
      {
        id: 'old-1',
        title: 'P3 版本留下的任务',
        done: false,
        order: 1,
        createdAt: new Date().toISOString(),
        doneAt: null,
        slot: { start: '09:00', end: '10:00' },
        remind: { count: 1, lastAt: null, snoozeUntil: null, attemptDate: null, voidedDate: null },
        carriedDays: 2,
        carriedReviewed: true,
        carriedFrom: yesterday,
      },
    ],
    history: [
      {
        date: yesterday,
        total: 1,
        done: 1,
        items: [
          {
            title: 'P3 的记录',
            doneAt: new Date(Date.now() - 86400000).toISOString(),
            archived: false,
          },
        ],
      },
    ],
  });
  const oldCtx = await launch(oldDir);
  await sleep(1300);
  const oldData = readData(oldDir);
  const oldView = await oldCtx.renderer.eval(`(() => ({
    rows: document.querySelectorAll('#taskList .task').length,
    hasNoteButton: Boolean(document.querySelector('#taskList .note-btn')),
  }))()`);
  await quit(oldCtx);
  out.oldData = {
    version: oldData.version,
    taskCount: oldData.tasks.length,
    taskNote: oldData.tasks[0].note,
    historyCount: oldData.history.length,
    historyItemNote: oldData.history[0].items[0].note,
    carriedFrom: oldData.tasks[0].carriedFrom,
    view: oldView,
  };

  console.log('\n### P5 手测结果');
  console.log(JSON.stringify(out, null, 2));
  if (out.csv) {
    console.log('\n### CSV 前 3 行');
    console.log(out.csv.replace(/^\ufeff/, '').split('\r\n').slice(0, 3).join('\n'));
  }
  if (out.md) {
    console.log('\n### Markdown 片段');
    console.log(
      out.md
        .replace(/^\ufeff/, '')
        .split('\r\n')
        .filter((line) => line.startsWith('- [') || line.startsWith('  > '))
        .slice(0, 6)
        .join('\n')
    );
  }
}

main().catch((err) => {
  console.error('FAILED:', err);
  process.exit(1);
});
