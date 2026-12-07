'use strict';
const http = require('node:http');
const path = require('node:path');
const { spawn } = require('node:child_process');

// 仓库根 = 最近一个含 package.json 的祖先目录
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
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function getJson(url) {
  return new Promise((resolve, reject) => {
    http.get(url, (res) => {
      let b = '';
      res.on('data', (c) => (b += c));
      res.on('end', () => {
        try {
          resolve(JSON.parse(b));
        } catch (e) {
          reject(e);
        }
      });
    }).on('error', reject);
  });
}

(async () => {
  const env = { ...process.env, DS_DATA_DIR: path.join(__dirname, 'data') };
  delete env.ELECTRON_RUN_AS_NODE;
  const child = spawn(ELECTRON, ['.', '--inspect=9229'], { cwd: ROOT, env, stdio: 'ignore' });
  let target = null;
  for (let i = 0; i < 40 && !target; i += 1) {
    await sleep(250);
    try {
      const list = await getJson('http://127.0.0.1:9229/json/list');
      target = list.find((t) => t.webSocketDebuggerUrl);
    } catch {}
  }
  if (!target) {
    console.log('no inspector target');
    child.kill();
    return;
  }
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((r) => (ws.onopen = r));
  let id = 0;
  const pending = new Map();
  ws.onmessage = (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.id && pending.has(msg.id)) {
      const { resolve } = pending.get(msg.id);
      pending.delete(msg.id);
      resolve(msg.result);
    }
  };
  const send = (method, params) =>
    new Promise((resolve) => {
      const i = ++id;
      pending.set(i, { resolve });
      ws.send(JSON.stringify({ id: i, method, params }));
    });
  const run = async (expr) => {
    const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true });
    return r.exceptionDetails ? { error: r.exceptionDetails.text } : r.result.value;
  };
  console.log(await run(`({ hasRequire: typeof require, hasMain: Boolean(process.mainModule), hasModule: typeof module, hasGlobalRequire: typeof global.require, mainPath: process.mainModule && process.mainModule.filename, argv: process.argv.slice(0,2) })`));
  console.log(await run(`(() => { try { const e = process.mainModule.require('electron'); return { ok: true, dialog: typeof e.dialog }; } catch (err) { return { ok: false, msg: err.message }; } })()`));
  console.log(
    await run(`(() => {
      try {
        const b = process._linkedBinding('electron_browser_dialog');
        return { keys: Object.keys(b), showSaveDialog: typeof b.showSaveDialog, writable: Object.getOwnPropertyDescriptor(b, 'showSaveDialog') };
      } catch (err) {
        return { err: err.message };
      }
    })()`)
  );
  ws.close();
  child.kill();
})();
