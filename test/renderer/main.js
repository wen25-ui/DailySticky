'use strict';

/*
 * 渲染层测试的 Electron 主进程入口：开一个 show:false 的窗口加载真实
 * index.html，注入 test/harness/preload.js 作为 window.ds 的桩，然后执行
 * test/renderer/cases.js 里的断言。
 *
 * 用法：electron test/renderer/main.js
 */

const path = require('node:path');
const fs = require('node:fs');
const { app, BrowserWindow } = require('electron');

app.disableHardwareAcceleration();

const ROOT = path.join(__dirname, '..', '..');
const CASES = path.join(__dirname, 'cases.js');
const HARNESS = path.join(__dirname, '..', 'harness', 'preload.js');
const PAGE = path.join(ROOT, 'src', 'renderer', 'index.html');

function finish(code) {
  app.exit(code);
}

app.whenReady().then(async () => {
  const win = new BrowserWindow({
    show: false,
    width: 380,
    height: 560,
    webPreferences: {
      preload: HARNESS,
      contextIsolation: true,
      sandbox: false,
      nodeIntegration: false,
    },
  });

  win.webContents.on('console-message', (_event, level, message) => {
    if (level >= 2) console.log('[renderer]', message);
  });

  try {
    await win.loadFile(PAGE);
  } catch (err) {
    console.error('无法加载页面:', err.message);
    finish(1);
    return;
  }

  let result;
  try {
    const source = fs.readFileSync(CASES, 'utf8');
    result = await win.webContents.executeJavaScript(source, true);
  } catch (err) {
    console.error('渲染层用例执行失败:', err && err.message);
    finish(1);
    return;
  }

  const failed = (result && result.failed) || [];
  const passed = (result && result.passed) || 0;
  for (const item of failed) {
    console.log(`FAIL  ${item.name}${item.detail ? '  ' + JSON.stringify(item.detail) : ''}`);
  }
  console.log(`renderer: ${passed} passed, ${failed.length} failed`);
  finish(failed.length ? 1 : 0);
});

app.on('window-all-closed', () => {
  /* 由 finish() 控制退出 */
});
