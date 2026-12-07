'use strict';

/**
 * P3 手测驱动（临时脚本，不属于产品代码，不提交）：
 * 用 CDP 操作真实 Electron 窗口，验证 A1 / A3 / A4，并保存截图与 data.json。
 *
 * 用法：node docs/归档/证据/P3/verify.js a1|a3|a4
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
const DATA_ROOT = path.join(EVIDENCE, 'data');
const PORT = 9333;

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

function readData(dir) {
  return JSON.parse(fs.readFileSync(path.join(dir, 'data.json'), 'utf8'));
}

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

async function waitForTarget(timeout = 20000) {
  const started = Date.now();
  while (Date.now() - started < timeout) {
    try {
      const list = await getJson(`http://127.0.0.1:${PORT}/json/list`);
      const page = list.find((t) => t.type === 'page' && /index\.html/.test(t.url));
      if (page) return page;
    } catch {
      /* not up yet */
    }
    await sleep(200);
  }
  throw new Error('没有等到 Electron 渲染进程');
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
    return file;
  }
}

async function launch(dataDir) {
  const env = { ...process.env, DS_DATA_DIR: dataDir };
  delete env.ELECTRON_RUN_AS_NODE;
  const child = spawn(ELECTRON, ['.', `--remote-debugging-port=${PORT}`], {
    cwd: ROOT,
    env,
    stdio: 'ignore',
  });
  const page = await waitForTarget();
  const ws = await connect(page.webSocketDebuggerUrl);
  const cdp = new Cdp(ws);
  await cdp.send('Runtime.enable');
  const ready = await cdp.eval(`new Promise((resolve) => {
    const started = Date.now();
    (function poll() {
      if (window.DS && window.DS.getState()) return resolve(true);
      if (Date.now() - started > 15000) return resolve(false);
      setTimeout(poll, 100);
    })();
  })`);
  if (!ready) throw new Error('渲染层状态未就绪');
  await sleep(900); // 让启动后的 rollover / 首帧渲染完成
  return { child, ws, cdp };
}

async function quit(ctx) {
  try {
    await ctx.cdp.eval("window.ds.appAction('quit'); true", false);
  } catch {
    /* app may die before replying */
  }
  await sleep(1200);
  try {
    ctx.ws.close();
  } catch {
    /* ignore */
  }
  try {
    ctx.child.kill();
  } catch {
    /* ignore */
  }
  await sleep(400);
}

function baseSettings(overrides = {}) {
  return Object.assign(
    {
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
    overrides
  );
}

function baseTask(id, title, overrides = {}) {
  return Object.assign(
    {
      id,
      title,
      done: false,
      order: Number(String(id).replace(/\D/g, '')) || 1,
      createdAt: new Date().toISOString(),
      doneAt: null,
      slot: null,
      remind: { count: 0, lastAt: null, snoozeUntil: null, attemptDate: null, voidedDate: null },
      carriedDays: 0,
      carriedReviewed: false,
    },
    overrides
  );
}

function log(title, value) {
  console.log(`\n### ${title}`);
  console.log(JSON.stringify(value, null, 2));
}

// ---------------------------------------------------------------- A1

async function runA1() {
  const dir = path.join(DATA_ROOT, 'a1');
  const today = dateStr(new Date());
  const yesterday = shift(today, -1);
  const before = shift(today, -2);
  seed(dir, {
    version: 1,
    lastArchivedDate: yesterday,
    lastTickAt: Date.now(),
    window: { x: null, y: null, w: 360, h: 520, alwaysOnTop: true, opacity: 1 },
    settings: baseSettings(),
    tasks: [
      baseTask('a1-1', '昨天没写完的周报'),
      baseTask('a1-2', '更早挂过来的对账单', {
        carriedDays: 1,
        carriedFrom: before,
        carriedReviewed: false,
      }),
    ],
    history: [
      {
        date: yesterday,
        total: 1,
        done: 1,
        items: [
          {
            title: '昨天已经完成的事',
            doneAt: new Date(Date.now() - 86400000).toISOString(),
            archived: false,
          },
        ],
      },
    ],
  });

  const ctx = await launch(dir);
  const banner = await ctx.cdp.eval(
    "(() => { const b = document.getElementById('carriedBanner'); return { hidden: b.hidden, text: document.getElementById('carriedText').textContent }; })()"
  );
  await ctx.cdp.eval("document.getElementById('btnCarried').click(); true");
  await sleep(300);
  const panel = await ctx.cdp.eval(
    "Array.from(document.querySelectorAll('#carriedSheet .carried-title')).map(n => n.textContent)"
  );
  await ctx.cdp.shot(path.join(EVIDENCE, 'a1-carried-panel.png'));

  // 两段式「全部归档」：第一次上膛，第二次执行
  await ctx.cdp.eval(
    "(() => { const b = document.querySelector('#carriedSheet .danger-btn'); b.click(); return b.textContent; })()"
  );
  await sleep(80);
  await ctx.cdp.eval("document.querySelector('#carriedSheet .danger-btn').click(); true");
  await sleep(700);

  const archivedData = readData(dir);
  await ctx.cdp.eval("document.getElementById('btnHistory').click(); true");
  await sleep(300);
  await ctx.cdp.shot(path.join(EVIDENCE, 'a1-history.png'));
  const historyRows = await ctx.cdp.eval(
    "Array.from(document.querySelectorAll('#historySheet .history-row')).map(r => r.textContent)"
  );
  await quit(ctx);

  log('A1 启动后横幅', banner);
  log('A1 整理页条目', panel);
  log('A1 归档后 history（含数据）', {
    today,
    yesterday,
    before,
    entries: archivedData.history.map((h) => ({
      date: h.date,
      done: h.done,
      total: h.total,
      items: h.items.map((i) => `${i.archived ? '[归档]' : '[完成]'} ${i.title}`),
    })),
    todayEntryCount: archivedData.history.filter((h) => h.date === today).length,
    tasksLeft: archivedData.tasks.length,
    rowsShown: historyRows,
  });
}

// ---------------------------------------------------------------- A3

async function runA3() {
  const dir = path.join(DATA_ROOT, 'a3');
  const today = dateStr(new Date());
  const yesterday = shift(today, -1);
  seed(dir, {
    version: 1,
    lastArchivedDate: yesterday,
    lastTickAt: Date.now(),
    window: { x: null, y: null, w: 360, h: 520, alwaysOnTop: true, opacity: 1 },
    settings: baseSettings(),
    tasks: [baseTask('a3-1', '拖了两天的报销单')],
    history: [],
  });

  const first = await launch(dir);
  const firstView = await first.cdp.eval(`(() => {
    const b = document.getElementById('carriedBanner');
    const badge = document.querySelector('#taskList .carry-badge');
    return { bannerHidden: b.hidden, bannerText: document.getElementById('carriedText').textContent, badge: badge ? badge.textContent : null, renderCount: window.__renderCount || 0 };
  })()`);
  await first.cdp.shot(path.join(EVIDENCE, 'a3-day1-banner.png'));
  const day1 = readData(dir);
  await quit(first);

  // 模拟"第二天"：把 lastArchivedDate 退回昨天，任务保持第一天顺延后的状态
  const day1Task = day1.tasks[0];
  const day2Seed = JSON.parse(JSON.stringify(day1));
  day2Seed.lastArchivedDate = yesterday;
  day2Seed.tasks[0].carriedDays = 1;
  day2Seed.tasks[0].carriedReviewed = false;
  delete day2Seed.tasks[0].voidedDate;
  seed(dir, day2Seed);

  const second = await launch(dir);
  const secondView = await second.cdp.eval(`(() => {
    const b = document.getElementById('carriedBanner');
    const badge = document.querySelector('#taskList .carry-badge');
    return { bannerHidden: b.hidden, bannerText: document.getElementById('carriedText').textContent, badge: badge ? badge.textContent : null };
  })()`);
  await second.cdp.shot(path.join(EVIDENCE, 'a3-day2-no-banner.png'));
  const day2 = readData(dir);
  await quit(second);

  log('A3 第一天（首次顺延）', {
    view: firstView,
    data: {
      carriedDays: day1Task.carriedDays,
      carriedReviewed: day1Task.carriedReviewed,
      carriedFrom: day1Task.carriedFrom,
    },
  });
  log('A3 第二天（同一批未处理）', {
    view: secondView,
    data: {
      carriedDays: day2.tasks[0].carriedDays,
      carriedReviewed: day2.tasks[0].carriedReviewed,
      carriedFrom: day2.tasks[0].carriedFrom,
    },
  });
}

// ---------------------------------------------------------------- A4

async function runA4() {
  const dir = path.join(DATA_ROOT, 'a4');
  seed(dir, {
    version: 1,
    lastArchivedDate: dateStr(new Date()),
    lastTickAt: Date.now(),
    window: { x: null, y: null, w: 360, h: 520, alwaysOnTop: true, opacity: 1 },
    settings: baseSettings(),
    tasks: Array.from({ length: 12 }, (_, i) =>
      baseTask(`a4-${i + 1}`, `列表不要跟着闪 ${i + 1}`)
    ),
    history: [],
  });

  const ctx = await launch(dir);
  await ctx.cdp.eval("document.getElementById('listWrap').scrollTop = 120; true");
  await sleep(150);
  await ctx.cdp.eval("window.Panels.settings.open(); true");
  await sleep(300);
  const before = await ctx.cdp.eval(`(() => {
    const r = document.querySelector('#settingsSheet input[type="range"]');
    return { renderCount: window.__renderCount || 0, value: r.value, label: r.parentElement.querySelector('.history-count').textContent, scrollTop: document.getElementById('listWrap').scrollTop };
  })()`);

  await ctx.cdp.eval(`(() => {
    const r = document.querySelector('#settingsSheet input[type="range"]');
    r.value = '70';
    r.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  })()`);
  await sleep(700);
  const after = await ctx.cdp.eval(`(() => {
    const r = document.querySelector('#settingsSheet input[type="range"]');
    return { renderCount: window.__renderCount || 0, value: r.value, label: r.parentElement.querySelector('.history-count').textContent, opacity: window.DS.getState().window.opacity, scrollTop: document.getElementById('listWrap').scrollTop };
  })()`);
  const persisted = readData(dir);
  await ctx.cdp.eval(
    "(() => { const b = document.querySelector('#settingsSheet .sheet-body'); b.scrollTop = b.scrollHeight; return true; })()"
  );
  await sleep(200);
  await ctx.cdp.shot(path.join(EVIDENCE, 'a4-settings-70.png'));

  // 关掉再打开
  await ctx.cdp.eval('window.Panels.close(); true');
  await sleep(150);
  await ctx.cdp.eval('window.Panels.openSettings(); true');
  await sleep(300);
  const reopened = await ctx.cdp.eval(`(() => {
    const r = document.querySelector('#settingsSheet input[type="range"]');
    return { value: r.value, label: r.parentElement.querySelector('.history-count').textContent };
  })()`);
  await quit(ctx);

  // 重启后仍为 70%
  const restarted = await launch(dir);
  await restarted.cdp.eval('window.Panels.openSettings(); true');
  await sleep(300);
  const afterRestart = await restarted.cdp.eval(`(() => {
    const r = document.querySelector('#settingsSheet input[type="range"]');
    return { value: r.value, label: r.parentElement.querySelector('.history-count').textContent, opacity: window.DS.getState().window.opacity, savedOpacity: (window.DS.getState().window || {}).opacity };
  })()`);
  await restarted.cdp.shot(path.join(EVIDENCE, 'a4-after-restart.png'));
  await quit(restarted);

  log('A4 拖动前', before);
  log('A4 拖到 70% 后', { ...after, dataJsonOpacity: persisted.window.opacity });
  log('A4 关掉再打开', reopened);
  log('A4 重启后', afterRestart);
}

// ---------------------------------------------------------------- A2（应用级）

async function countRemindTargets() {
  try {
    const list = await getJson(`http://127.0.0.1:${PORT}/json/list`);
    return list.filter((t) => /remind\.html/.test(t.url)).length;
  } catch {
    return 0;
  }
}

async function runA2() {
  const dir = path.join(DATA_ROOT, 'a2');
  const today = dateStr(new Date());
  const now = new Date();
  const twoMinAgo = new Date(now.getTime() - 2 * 60000);
  const tenMinLater = new Date(now.getTime() + 10 * 60000);
  const hhmm = (d) => `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  const seedData = {
    version: 1,
    lastArchivedDate: today,
    lastTickAt: Date.now(),
    window: { x: null, y: null, w: 360, h: 520, alwaysOnTop: true, opacity: 1 },
    settings: baseSettings({ dnd: { enabled: true, start: '00:00', end: '23:59' } }),
    tasks: [
      baseTask('a2-1', '免打扰里到点的任务', {
        slot: { start: hhmm(twoMinAgo), end: hhmm(tenMinLater) },
      }),
    ],
    history: [],
  };
  seed(dir, seedData);

  const ctx = await launch(dir);
  await sleep(1800); // 等 tick（启动 600ms 后每秒一次）
  const duringDnd = readData(dir);
  const remindDuring = await countRemindTargets();
  const uiDuring = await ctx.cdp.eval(
    "(() => ({ pauseHintHidden: document.getElementById('pauseHint').hidden, progress: document.getElementById('progressLabel').textContent }))()"
  );
  await quit(ctx);

  // 模拟"免打扰结束"：同一份数据、同一个本地日期，只是关掉 DND 后重启
  const afterSeed = readData(dir);
  afterSeed.settings.dnd.enabled = false;
  seed(dir, afterSeed);

  const ctx2 = await launch(dir);
  await sleep(1800);
  const afterDnd = readData(dir);
  const remindAfter = await countRemindTargets();
  await ctx2.cdp.shot(path.join(EVIDENCE, 'a2-after-dnd.png'));
  await quit(ctx2);

  log('A2 免打扰内到点', {
    voidedDate: duringDnd.tasks[0].remind.voidedDate,
    attemptDate: duringDnd.tasks[0].remind.attemptDate,
    count: duringDnd.tasks[0].remind.count,
    remindWindowTargets: remindDuring,
    ui: uiDuring,
    dnd: seedData.settings.dnd,
  });
  log('A2 免打扰结束后重启（不补弹）', {
    voidedDate: afterDnd.tasks[0].remind.voidedDate,
    attemptDate: afterDnd.tasks[0].remind.attemptDate,
    count: afterDnd.tasks[0].remind.count,
    remindWindowTargets: remindAfter,
    dnd: afterDnd.settings.dnd,
  });
}

// ---------------------------------------------------------------- 旧数据兼容

async function runOld() {
  const dir = path.join(DATA_ROOT, 'old');
  const today = dateStr(new Date());
  const yesterday = shift(today, -1);
  seed(dir, {
    version: 1,
    lastArchivedDate: today,
    lastTickAt: Date.now(),
    window: { x: null, y: null, w: 360, h: 520, alwaysOnTop: true, opacity: 0.8 },
    settings: baseSettings(),
    // 改造前的字段形状：没有 carriedFrom，remind 里没有 voidedDate
    tasks: [
      {
        id: 'old-1',
        title: '改造前就存在的任务',
        done: false,
        order: 1,
        createdAt: new Date().toISOString(),
        doneAt: null,
        slot: { start: '09:00', end: '10:00' },
        remind: { count: 1, lastAt: null, snoozeUntil: null, attemptDate: null },
        carriedDays: 2,
        carriedReviewed: true,
      },
    ],
    history: [
      {
        date: yesterday,
        total: 2,
        done: 1,
        items: [{ title: '老记录', doneAt: null, archived: true }],
      },
    ],
  });

  const ctx = await launch(dir);
  await sleep(1500);
  const after = readData(dir);
  const view = await ctx.cdp.eval(`(() => ({
    taskRows: document.querySelectorAll('#taskList .task').length,
    bannerHidden: document.getElementById('carriedBanner').hidden,
    historyRows: document.querySelectorAll('#historySheet .history-row').length
  }))()`);
  await quit(ctx);

  log('旧数据启动后', {
    version: after.version,
    taskCount: after.tasks.length,
    carriedFrom: after.tasks[0].carriedFrom,
    voidedDate: after.tasks[0].remind.voidedDate,
    history: after.history.map((h) => ({ date: h.date, done: h.done, total: h.total, items: h.items.length })),
    historyEntryCount: after.history.length,
    view,
  });
}

// ---------------------------------------------------------------- main

(async () => {
  const which = (process.argv[2] || 'a1').toLowerCase();
  fs.mkdirSync(DATA_ROOT, { recursive: true });
  if (which === 'a1') await runA1();
  else if (which === 'a3') await runA3();
  else if (which === 'a4') await runA4();
  else if (which === 'a2') await runA2();
  else if (which === 'old') await runOld();
  else throw new Error(`unknown scenario: ${which}`);
  process.exit(0);
})().catch((err) => {
  console.error('FAILED:', err);
  process.exit(1);
});
