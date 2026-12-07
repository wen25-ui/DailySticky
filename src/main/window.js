'use strict';

const path = require('node:path');
const { BrowserWindow, screen } = require('electron');

const RENDERER = path.join(__dirname, '..', 'renderer');
const PRELOAD = path.join(__dirname, '..', 'preload', 'preload.js');
const ASSETS = path.join(__dirname, '..', '..', 'assets');

function isOnScreen(bounds) {
  return screen.getAllDisplays().some((display) => {
    const wa = display.workArea;
    const overlapX =
      Math.min(bounds.x + bounds.w, wa.x + wa.width) - Math.max(bounds.x, wa.x);
    const overlapY =
      Math.min(bounds.y + bounds.h, wa.y + wa.height) - Math.max(bounds.y, wa.y);
    return overlapX > 120 && overlapY > 80;
  });
}

function defaultPosition(w, h) {
  const wa = screen.getPrimaryDisplay().workArea;
  return {
    x: Math.round(wa.x + wa.width - w - 40),
    y: Math.round(wa.y + 72),
  };
}

function createMainWindow(saved = {}) {
  const w = Math.round(saved.w) || 368;
  const h = Math.round(saved.h) || 540;
  let { x, y } = saved;
  if (!Number.isFinite(x) || !Number.isFinite(y) || !isOnScreen({ x, y, w, h })) {
    ({ x, y } = defaultPosition(w, h));
  }

  const win = new BrowserWindow({
    width: w,
    height: h,
    x,
    y,
    minWidth: 300,
    minHeight: 380,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    resizable: true,
    maximizable: false,
    fullscreenable: false,
    hasShadow: false,
    skipTaskbar: false,
    alwaysOnTop: saved.alwaysOnTop !== false,
    show: false,
    title: 'DailySticky',
    icon: path.join(ASSETS, 'icon.ico'),
    webPreferences: {
      preload: PRELOAD,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
    },
  });

  win.setAlwaysOnTop(saved.alwaysOnTop !== false, 'floating');
  win.loadFile(path.join(RENDERER, 'index.html'));
  return win;
}

function createRemindWindow() {
  const win = new BrowserWindow({
    width: 380,
    height: 184,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    hasShadow: false,
    focusable: true,
    show: false,
    webPreferences: {
      preload: PRELOAD,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
    },
  });
  win.setAlwaysOnTop(true, 'screen-saver');
  win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  win.loadFile(path.join(RENDERER, 'remind.html'));
  return win;
}

function placeRemindWindow(win) {
  const cursor = screen.getCursorScreenPoint();
  const display = screen.getDisplayNearestPoint(cursor) || screen.getPrimaryDisplay();
  const wa = display.workArea;
  const { width, height } = win.getBounds();
  const x = Math.round(wa.x + wa.width - width - 24);
  const y = Math.round(wa.y + wa.height - height - 24);
  win.setPosition(x, y, false);
}

module.exports = { createMainWindow, createRemindWindow, placeRemindWindow, ASSETS };
