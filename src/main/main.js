'use strict';

const path = require('node:path');
const fs = require('node:fs');
const {
  app,
  Tray,
  Menu,
  globalShortcut,
  ipcMain,
  shell,
  dialog,
  powerMonitor,
  nativeImage,
} = require('electron');

const { Store, todayStr, nowIso, migrate } = require('./store');
const { planTick } = require('./scheduler');
const { applyRollover } = require('./rollover');
const { createMainWindow, createRemindWindow, placeRemindWindow, ASSETS } = require('./window');

app.setName('DailySticky');
app.setAppUserModelId('com.dailysticky.app');

// 开发版（electron .）使用独立 profile：
// 1) 不和已安装的正式版争单实例锁，两边可以同时运行；
// 2) 不读写用户真实数据，调试怎么折腾都不影响日常任务。
const IS_DEV = !app.isPackaged;
const APP_DATA_ROOT = path.join(app.getPath('appData'), 'DailySticky');
const PROFILE_ROOT = IS_DEV ? path.join(APP_DATA_ROOT, 'dev') : APP_DATA_ROOT;

// Keep Chromium caches (Cache/, Local Storage/, ...) out of the folder where
// the user's data.json lives, so the data directory stays readable.
app.setPath('userData', path.join(PROFILE_ROOT, 'runtime'));

let mainWin = null;
let remindWin = null;
let tray = null;
let store = null;
let data = null;
let quitting = false;
let hotkeyOk = false;
let tickTimer = null;
let boundsTimer = null;
let remindBusy = false;
let currentRemindId = null;
let remindHideTimer = null;
const reminderQueue = [];
const missedIds = new Set();
let recoveryNotice = null;
let stateRev = 0;

const SNOOZE_MS = 5 * 60 * 1000;
const REMIND_AUTO_HIDE_MS = 90 * 1000;

// ---------------------------------------------------------------- data dir

function resolveDataDir() {
  if (process.env.DS_DATA_DIR) return process.env.DS_DATA_DIR;
  // 开发版固定写到独立目录，避免和安装版共用 data.json
  if (IS_DEV) return path.join(PROFILE_ROOT, 'data');
  const exeDir = process.env.PORTABLE_EXECUTABLE_DIR || path.dirname(process.execPath);
  const hasFlag = fs.existsSync(path.join(exeDir, 'portable.flag'));
  const hasLocalData = fs.existsSync(path.join(exeDir, 'data'));
  if (hasFlag || hasLocalData) return path.join(exeDir, 'data');
  return APP_DATA_ROOT;
}

function save(broadcast = true) {
  try {
    store.save();
    stateRev += 1;
  } catch (err) {
    console.error('[save]', err);
  }
  if (broadcast) broadcastState();
}

function publicState() {
  const tasks = [...data.tasks].sort((a, b) => a.order - b.order);
  return {
    rev: stateRev,
    today: todayStr(),
    tasks,
    settings: data.settings,
    history: data.history.map((h) => ({ date: h.date, total: h.total, done: h.done })),
    window: data.window,
    carriedCount: tasks.filter((t) => !t.done && t.carriedDays > 0 && !t.carriedReviewed)
      .length,
    version: app.getVersion(),
    hotkeyOk,
    dataDir: store ? store.dir : '',
    recoveryNotice,
    shortcutPrompt: shouldOfferShortcut(),
  };
}

function broadcastState() {
  // 只发主窗口：提醒窗从不订阅 state:changed
  if (mainWin && !mainWin.isDestroyed()) {
    mainWin.webContents.send('state:changed', publicState());
  }
}

// ---------------------------------------------------------------- scheduler

function findTask(id) {
  return data.tasks.find((t) => t.id === id) || null;
}

/** 窗口不透明度：0.6 – 1，来自 data.window.opacity */
function opacityValue() {
  const raw = data && data.window ? data.window.opacity : 1;
  const value = Number(raw);
  if (!Number.isFinite(value)) return 1;
  return Math.min(1, Math.max(0.6, value));
}

let opacitySaveTimer = null;

function applyWindowOpacity(value, persist) {
  const next = Math.min(1, Math.max(0.6, Number(value) || 1));
  data.window.opacity = next;
  if (mainWin && !mainWin.isDestroyed()) mainWin.setOpacity(next);
  if (persist) {
    // 滑杆拖动时的高频调用合并成一次写盘
    clearTimeout(opacitySaveTimer);
    opacitySaveTimer = setTimeout(() => {
      try {
        store.save();
      } catch (err) {
        console.error('[opacity]', err);
      }
    }, 250);
  }
  return next;
}

/** 设置项浅比较：嵌套对象（dnd）走一次 JSON 对比 */
function settingsEqual(a, b) {
  const keys = new Set([...Object.keys(a || {}), ...Object.keys(b || {})]);
  for (const key of keys) {
    const av = a ? a[key] : undefined;
    const bv = b ? b[key] : undefined;
    if (av === bv) continue;
    if (av && bv && typeof av === 'object' && typeof bv === 'object') {
      if (JSON.stringify(av) === JSON.stringify(bv)) continue;
    }
    return false;
  }
  return true;
}

function markDone(id, done = true) {
  const task = findTask(id);
  if (!task) return;
  task.done = done;
  task.doneAt = done ? nowIso() : null;
  if (done) {
    task.carriedReviewed = true;
    task.remind.snoozeUntil = null;
  }
}

function tick() {
  if (!data) return;
  const now = new Date();
  try {
    const rolled = applyRollover(data, now);
    let changed = rolled.changed;

    const plan = planTick(data, now);

    for (const item of plan.due) {
      const task = item.task;
      if (!task.remind) task.remind = {};
      // 只有真正写入新值才算变更：暂停/免打扰期间 planTick 会每秒产出 suppress，
      // 无条件置 changed 会导致每秒写盘 + 每秒广播。
      if (task.remind.attemptDate !== plan.today) {
        task.remind.attemptDate = plan.today;
        changed = true;
      }
      if (item.kind === 'fire') {
        task.remind.count = (task.remind.count || 0) + 1;
        task.remind.lastAt = now.toISOString();
        task.remind.snoozeUntil = null;
        reminderQueue.push(task.id);
        changed = true;
      }
    }

    for (const item of plan.missed) {
      if (!item.task.remind) item.task.remind = {};
      if (item.task.remind.attemptDate !== plan.today) {
        item.task.remind.attemptDate = plan.today;
        changed = true;
      }
      missedIds.add(item.task.id);
    }

    data.lastTickAt = now.getTime();

    if (missedIds.size > 0) {
      showMissedSummary();
    } else if (reminderQueue.length > 0) {
      pumpReminders();
    }

    // 一次 tick 最多一次落盘；save() 同时推进 rev 并广播，
    // 否则跨天归档 / 提醒状态变化会被渲染层按"rev 未变"丢掉（午夜后界面不刷新）。
    if (changed) {
      save();
    }
  } catch (err) {
    console.error('[tick]', err);
  }
}

// ---------------------------------------------------------------- reminders

function playSound() {
  if (data && data.settings && data.settings.sound === false) return;
  try {
    shell.beep();
  } catch {
    /* ignore */
  }
}

function sendToRemind(payload) {
  if (!remindWin || remindWin.isDestroyed()) {
    remindWin = createRemindWindow();
    attachDebugLog(remindWin, 'remind');
  }
  const wc = remindWin.webContents;
  if (wc.isLoading()) {
    wc.once('did-finish-load', () => {
      if (!remindWin.isDestroyed()) wc.send('remind:show', payload);
    });
  } else {
    wc.send('remind:show', payload);
  }
}

function visibleRemind(payload) {
  sendToRemind(payload);
  placeRemindWindow(remindWin);
  remindWin.showInactive();
  playSound();
  clearTimeout(remindHideTimer);
  remindHideTimer = setTimeout(() => finishReminder('close'), REMIND_AUTO_HIDE_MS);
}

function pumpReminders() {
  if (remindBusy) return;
  const id = reminderQueue.shift();
  if (!id) return;
  const task = findTask(id);
  if (!task || task.done || !task.slot) {
    pumpReminders();
    return;
  }
  remindBusy = true;
  currentRemindId = id;
  const slotText = task.slot.end
    ? `${task.slot.start} – ${task.slot.end}`
    : `${task.slot.start}`;
  if (process.env.DS_DEBUG) console.log('[remind] fire', task.title);
  visibleRemind({
    mode: 'task',
    id,
    title: task.title,
    slot: slotText,
    timestamp: Date.now(),
  });
}

function showMissedSummary() {
  if (remindBusy || missedIds.size === 0) return;
  remindBusy = true;
  currentRemindId = null;
  if (process.env.DS_DEBUG) console.log('[remind] missed', missedIds.size);
  const items = [...missedIds]
    .map((id) => findTask(id))
    .filter(Boolean)
    .slice(0, 5)
    .map((t) => ({ id: t.id, title: t.title }));
  const count = missedIds.size;
  // one-shot notice: clearing here prevents re-showing it on every tick
  missedIds.clear();
  visibleRemind({ mode: 'missed', count, items, timestamp: Date.now() });
}

function finishReminder(action) {
  clearTimeout(remindHideTimer);
  remindBusy = false;
  const id = currentRemindId;
  currentRemindId = null;

  if (action === 'missedAck') {
    missedIds.clear();
  } else if (action === 'done' && id) {
    markDone(id, true);
    reminderQueue.splice(reminderQueue.indexOf(id) >>> 0, 1);
    save();
  } else if (action === 'snooze' && id) {
    const task = findTask(id);
    if (task) {
      task.remind.snoozeUntil = new Date(Date.now() + SNOOZE_MS).toISOString();
      task.remind.count = Math.max(0, (task.remind.count || 1) - 1);
      task.remind.attemptDate = todayStr();
      save();
    }
  }

  if (remindWin && !remindWin.isDestroyed()) remindWin.hide();

  if (missedIds.size > 0) {
    setTimeout(() => showMissedSummary(), 400);
  } else if (reminderQueue.length > 0) {
    setTimeout(() => pumpReminders(), 300);
  }
}

// ---------------------------------------------------------------- windows

function toggleMainWindow() {
  if (!mainWin || mainWin.isDestroyed()) {
    mainWin = createMainWindow(data.window);
    wireMainWindow(mainWin);
    mainWin.setOpacity(opacityValue());
    mainWin.once('ready-to-show', () => mainWin.show());
    return;
  }
  if (mainWin.isVisible() && !mainWin.isMinimized()) {
    mainWin.hide();
  } else {
    mainWin.show();
    mainWin.focus();
  }
}

function rememberBounds() {
  if (!mainWin || mainWin.isDestroyed()) return;
  clearTimeout(boundsTimer);
  boundsTimer = setTimeout(() => {
    if (!mainWin || mainWin.isDestroyed()) return;
    const b = mainWin.getBounds();
    data.window.x = b.x;
    data.window.y = b.y;
    data.window.w = b.width;
    data.window.h = b.height;
    data.window.alwaysOnTop = mainWin.isAlwaysOnTop();
    try {
      store.save();
    } catch {
      /* ignore */
    }
  }, 600);
}

function wireMainWindow(win) {
  win.on('move', rememberBounds);
  win.on('resize', rememberBounds);
  win.on('close', (event) => {
    if (!quitting) {
      event.preventDefault();
      win.hide();
    }
  });
  win.on('blur', () => {
    if (data.settings.dimOnBlur) win.setOpacity(Math.max(0.4, opacityValue() * 0.93));
  });
  win.on('focus', () => win.setOpacity(opacityValue()));
  win.webContents.on('context-menu', (_event, params) => {
    showContextMenu(win, params);
  });
  attachDebugLog(win, 'main');
}

/** 原生右键菜单：可编辑区给剪切/复制/粘贴/全选，有选中文本时给复制，否则不弹 */
function showContextMenu(win, params) {
  let template = [];
  if (params.isEditable) {
    template = [
      { role: 'cut', label: '剪切' },
      { role: 'copy', label: '复制' },
      { role: 'paste', label: '粘贴' },
      { type: 'separator' },
      { role: 'selectAll', label: '全选' },
    ];
  } else if (params.selectionText && params.selectionText.trim()) {
    template = [{ role: 'copy', label: '复制' }];
  }
  if (template.length === 0) return;
  Menu.buildFromTemplate(template).popup({ window: win });
}

function attachDebugLog(win, tag) {
  if (!process.env.DS_DEBUG) return;
  win.webContents.on('console-message', (...args) => {
    const first = args[0];
    const message =
      first && typeof first === 'object' && 'message' in first ? first.message : args[2];
    const level = first && typeof first === 'object' && 'level' in first ? first.level : args[1];
    console.log(`[${tag}] ${level}: ${message}`);
  });
  win.webContents.on('did-fail-load', (_e, code, desc) => {
    console.log(`[${tag}] did-fail-load ${code} ${desc}`);
  });
  win.webContents.on('render-process-gone', (_e, details) => {
    console.log(`[${tag}] render-process-gone ${JSON.stringify(details)}`);
  });
  win.webContents.on('preload-error', (_e, file, error) => {
    console.log(`[${tag}] preload-error ${file} ${error}`);
  });
}

// ---------------------------------------------------------------- tray

function pauseAlerts(value) {
  data.settings.pausedUntil = value;
  save();
  buildTrayMenu();
}

function buildTrayMenu() {
  const paused =
    data.settings.pausedUntil && new Date(data.settings.pausedUntil).getTime() > Date.now();
  const menu = Menu.buildFromTemplate([
    {
      label: mainWin && mainWin.isVisible() ? '隐藏便签' : '显示便签',
      click: () => toggleMainWindow(),
    },
    { type: 'separator' },
    {
      label: paused ? '提醒已暂停 · 恢复' : '暂停提醒',
      submenu: [
        { label: '暂停 30 分钟', click: () => pauseAlerts(new Date(Date.now() + 30 * 60000).toISOString()) },
        {
          label: '暂停到今天结束',
          click: () => {
            const end = new Date();
            end.setHours(23, 59, 59, 0);
            pauseAlerts(end.toISOString());
          },
        },
        { type: 'separator' },
        { label: '恢复提醒', enabled: Boolean(paused), click: () => pauseAlerts(null) },
      ],
    },
    {
      label: '开机自启',
      type: 'checkbox',
      checked: Boolean(data.settings.autoStart),
      click: (item) => {
        data.settings.autoStart = item.checked;
        applyAutoStart(item.checked);
        save();
      },
    },
    { type: 'separator' },
    {
      label: '创建桌面快捷方式',
      enabled: !(
        process.env.PORTABLE_EXECUTABLE_FILE && fs.existsSync(desktopShortcutPath())
      ),
      click: () => {
        const result = createDesktopShortcut();
        buildTrayMenu();
        if (!result.ok) {
          dialog.showMessageBox({ type: 'error', message: '创建失败', detail: result.error });
        }
      },
    },
    { label: '打开数据目录', click: () => shell.openPath(store.dir) },
    { label: '设置', click: () => openMainWith('settings') },
    { type: 'separator' },
    { label: '退出 DailySticky', click: () => quitApp() },
  ]);
  if (tray) tray.setContextMenu(menu);
}

function openMainWith(section) {
  if (!mainWin || mainWin.isDestroyed()) return;
  mainWin.show();
  mainWin.focus();
  mainWin.webContents.send('ui:open', section);
}

function createTray() {
  const icon = nativeImage.createFromPath(path.join(ASSETS, 'tray.png'));
  tray = new Tray(icon);
  tray.setToolTip('DailySticky');
  tray.on('click', () => toggleMainWindow());
  tray.on('double-click', () => openMainWith(null));
  buildTrayMenu();
}

// ---------------------------------------------------------------- startup

function applyAutoStart(enabled) {
  // Never touch the registry from an unpackaged dev run.
  if (!app.isPackaged) return;
  try {
    const exe = process.env.PORTABLE_EXECUTABLE_FILE || process.execPath;
    app.setLoginItemSettings({
      openAtLogin: Boolean(enabled),
      path: exe,
      args: ['--hidden'],
    });
  } catch (err) {
    console.error('[autostart]', err);
  }
}

function desktopShortcutPath() {
  try {
    return path.join(app.getPath('desktop'), 'DailySticky.lnk');
  } catch {
    return '';
  }
}

function createDesktopShortcut() {
  const target = process.env.PORTABLE_EXECUTABLE_FILE || process.execPath;
  const linkPath = desktopShortcutPath();
  if (!linkPath) return { ok: false, error: '无法定位桌面目录' };
  try {
    const created = shell.writeShortcutLink(linkPath, 'create', {
      target,
      cwd: path.dirname(target),
      icon: target,
      iconIndex: 0,
      description: 'DailySticky 每日任务便签',
      appUserModelId: 'com.dailysticky.app',
    });
    return created
      ? { ok: true, path: linkPath }
      : { ok: false, error: '创建桌面快捷方式失败' };
  } catch (err) {
    return { ok: false, error: err.message };
  }
}

/** Should the note offer to create a desktop shortcut right now? */
function shouldOfferShortcut() {
  if (!app.isPackaged) return false;
  if (!data || data.settings.shortcutAsked) return false;
  // Auto-start launches should stay silent.
  if (process.argv.includes('--hidden')) return false;
  // Installed builds get their shortcut from NSIS.
  if (!process.env.PORTABLE_EXECUTABLE_FILE) return false;
  const linkPath = desktopShortcutPath();
  if (!linkPath) return false;
  return !fs.existsSync(linkPath);
}

function registerHotkey(accel) {
  try {
    globalShortcut.unregisterAll();
    hotkeyOk = globalShortcut.register(accel, () => toggleMainWindow());
  } catch (err) {
    if (process.env.DS_DEBUG) console.log('[hotkey] error', err.message);
    hotkeyOk = false;
  }
  if (!hotkeyOk && process.env.DS_DEBUG) {
    console.log('[hotkey] could not register', accel);
  }
  return hotkeyOk;
}

const HOTKEY_FALLBACKS = ['Ctrl+Alt+Q', 'Alt+Shift+Q', 'Ctrl+Shift+F9', 'Ctrl+Alt+S'];

/** Tries the configured hotkey first, then a few sensible substitutes. */
function ensureHotkey() {
  if (registerHotkey(data.settings.hotkey)) return true;
  for (const accel of HOTKEY_FALLBACKS) {
    if (accel === data.settings.hotkey) continue;
    if (registerHotkey(accel)) {
      data.settings.hotkey = accel;
      save(false);
      return true;
    }
  }
  return false;
}

function quitApp() {
  quitting = true;
  save(false);
  globalShortcut.unregisterAll();
  app.quit();
}

// ---------------------------------------------------------------- ipc

function ok(extra = {}) {
  return Object.assign({ ok: true }, extra);
}

function fail(error) {
  return { ok: false, error: String(error && error.message ? error.message : error) };
}

function setupIpc() {
  ipcMain.handle('state:get', () => publicState());

  ipcMain.handle('task:add', (_e, payload = {}) => {
    const title = String(payload.title || '').trim();
    if (!title) return fail('empty title');
    const order = data.tasks.reduce((m, t) => Math.max(m, t.order || 0), 0) + 1;
    data.tasks.push({
      id: require('node:crypto').randomUUID(),
      title,
      done: false,
      order,
      createdAt: nowIso(),
      doneAt: null,
      slot: payload.slot || null,
      remind: { count: 0, lastAt: null, snoozeUntil: null, attemptDate: null },
      carriedDays: 0,
      carriedReviewed: false,
    });
    save();
    return ok();
  });

  ipcMain.handle('task:update', (_e, payload = {}) => {
    const task = findTask(payload.id);
    if (!task) return fail('task not found');
    const patch = payload.patch || {};
    if (typeof patch.title === 'string') {
      const title = patch.title.trim();
      if (!title) return fail('empty title');
      task.title = title;
    }
    if (Object.prototype.hasOwnProperty.call(patch, 'slot')) {
      task.slot = patch.slot;
      task.remind = { count: 0, lastAt: null, snoozeUntil: null, attemptDate: null };
    }
    save();
    return ok();
  });

  ipcMain.handle('task:toggle', (_e, payload = {}) => {
    const task = findTask(payload.id);
    if (!task) return fail('task not found');
    markDone(task.id, Boolean(payload.done));
    save();
    return ok();
  });

  ipcMain.handle('task:delete', (_e, id) => {
    const index = data.tasks.findIndex((t) => t.id === id);
    if (index < 0) return fail('task not found');
    const [removed] = data.tasks.splice(index, 1);
    save();
    return ok({ removed });
  });

  ipcMain.handle('task:restore', (_e, payload = {}) => {
    const task = payload.task;
    if (!task || !task.id) return fail('bad task');
    if (findTask(task.id)) return ok();
    data.tasks.push(task);
    save();
    return ok();
  });

  ipcMain.handle('task:reorder', (_e, ids) => {
    if (!Array.isArray(ids)) return fail('bad ids');
    ids.forEach((id, index) => {
      const task = findTask(id);
      if (task) task.order = index + 1;
    });
    save();
    return ok();
  });

  ipcMain.handle('settings:update', (_e, patch = {}) => {
    const prevHotkey = data.settings.hotkey;
    const next = Object.assign({}, data.settings, patch);
    if (patch.dnd) next.dnd = Object.assign({}, data.settings.dnd, patch.dnd);
    // 值没变化就不写盘、不广播，避免滑杆类控件产生写盘风暴
    if (settingsEqual(data.settings, next)) return ok({ unchanged: true });
    data.settings = next;

    if (next.hotkey !== prevHotkey) {
      if (!registerHotkey(next.hotkey)) {
        data.settings.hotkey = prevHotkey;
        registerHotkey(prevHotkey);
        save();
        return fail(`热键 ${next.hotkey} 已被占用，已恢复原设置`);
      }
    }
    if (Object.prototype.hasOwnProperty.call(patch, 'autoStart')) {
      applyAutoStart(next.autoStart);
    }
    if (Object.prototype.hasOwnProperty.call(patch, 'dimOnBlur') && mainWin) {
      // 关闭失焦变淡时回到用户设置的基准不透明度，而不是硬编码 1
      mainWin.setOpacity(opacityValue());
    }
    save();
    buildTrayMenu();
    return ok();
  });

  ipcMain.handle('carried:resolve', (_e, payload = {}) => {
    const task = findTask(payload.id);
    if (!task) return fail('task not found');
    const action = payload.action;
    if (action === 'keep') {
      task.carriedReviewed = true;
      task.carriedDays = 0;
    } else if (action === 'archive') {
      const date = data.lastArchivedDate || todayStr();
      let entry = data.history.find((h) => h.date === date);
      if (!entry) {
        entry = { date, total: 0, done: 0, items: [] };
        data.history.push(entry);
      }
      entry.items.push({ title: task.title, doneAt: null, archived: true });
      entry.total = entry.items.length;
      entry.done = entry.items.filter((i) => !i.archived).length;
      data.history.sort((a, b) => (a.date < b.date ? 1 : -1));
      data.tasks = data.tasks.filter((t) => t.id !== task.id);
    } else if (action === 'delete') {
      data.tasks = data.tasks.filter((t) => t.id !== task.id);
    } else {
      return fail('unknown action');
    }
    save();
    return ok();
  });

  ipcMain.handle('carried:archiveAll', () => {
    const carried = data.tasks.filter((t) => !t.done && t.carriedDays > 0);
    if (carried.length === 0) return ok({ archived: 0 });
    const date = data.lastArchivedDate || todayStr();
    let entry = data.history.find((h) => h.date === date);
    if (!entry) {
      entry = { date, total: 0, done: 0, items: [] };
      data.history.push(entry);
    }
    for (const task of carried) {
      entry.items.push({ title: task.title, doneAt: null, archived: true });
    }
    entry.total = entry.items.length;
    entry.done = entry.items.filter((item) => !item.archived).length;
    data.history.sort((a, b) => (a.date < b.date ? 1 : -1));
    const ids = new Set(carried.map((task) => task.id));
    data.tasks = data.tasks.filter((task) => !ids.has(task.id));
    save();
    return ok({ archived: carried.length });
  });

  ipcMain.handle('history:detail', (_e, date) => {
    const entry = data.history.find((h) => h.date === date);
    return entry || null;
  });

  ipcMain.handle('history:export', async (_e, format) => {
    const md = format === 'md';
    const stamp = todayStr();
    const result = await dialog.showSaveDialog(mainWin, {
      title: '导出每日记录',
      defaultPath: `DailySticky-记录-${stamp}.${md ? 'md' : 'csv'}`,
      filters: md
        ? [{ name: 'Markdown', extensions: ['md'] }]
        : [{ name: 'CSV', extensions: ['csv'] }],
    });
    if (result.canceled || !result.filePath) return ok({ canceled: true });

    let content;
    if (md) {
      const lines = ['# DailySticky 每日记录', ''];
      for (const h of data.history) {
        lines.push(`## ${h.date}  （完成 ${h.done} / 计划 ${h.total}）`, '');
        for (const item of h.items) {
          const time = item.doneAt
            ? new Date(item.doneAt).toTimeString().slice(0, 5)
            : '未完成归档';
          lines.push(`- [${item.archived ? ' ' : 'x'}] ${item.title}  _${time}_`);
        }
        lines.push('');
      }
      content = lines.join('\r\n');
    } else {
      const rows = [['日期', '任务', '状态', '完成时间']];
      for (const h of data.history) {
        for (const item of h.items) {
          rows.push([
            h.date,
            item.title,
            item.archived ? '未完成归档' : '已完成',
            item.doneAt ? new Date(item.doneAt).toLocaleString('zh-CN') : '',
          ]);
        }
      }
      content = rows
        .map((row) => row.map((c) => `"${String(c).replace(/"/g, '""')}"`).join(','))
        .join('\r\n');
    }
    fs.writeFileSync(result.filePath, '\ufeff' + content, 'utf8');
    return ok({ path: result.filePath });
  });

  ipcMain.handle('window:action', (_e, payload = {}) => {
    if (!mainWin || mainWin.isDestroyed()) return fail('no window');
    if (payload.name === 'hide') mainWin.hide();
    else if (payload.name === 'pin') {
      const next = mainWin.isAlwaysOnTop();
      mainWin.setAlwaysOnTop(!next, 'floating');
      data.window.alwaysOnTop = !next;
      // 走 save()：置顶状态也在 publicState 里，必须推进 rev 才会被渲染层接受
      save();
    } else if (payload.name === 'minimize') mainWin.minimize();
    else if (payload.name === 'opacity') {
      const applied = applyWindowOpacity(payload.value, true);
      return ok({ opacity: applied });
    }
    return ok();
  });

  ipcMain.handle('app:action', async (_e, name) => {
    if (name === 'quit') {
      quitApp();
      return ok();
    }
    if (name === 'openDataDir') {
      await shell.openPath(store.dir);
      return ok();
    }
    if (name === 'createShortcut') {
      return createDesktopShortcut();
    }
    if (name === 'pause30') {
      pauseAlerts(new Date(Date.now() + 30 * 60000).toISOString());
      return ok();
    }
    if (name === 'pauseToday') {
      const end = new Date();
      end.setHours(23, 59, 59, 0);
      pauseAlerts(end.toISOString());
      return ok();
    }
    if (name === 'resumeAlerts') {
      pauseAlerts(null);
      return ok();
    }
    if (name === 'exportJson') {
      const result = await dialog.showSaveDialog(mainWin, {
        title: '导出数据',
        defaultPath: `DailySticky-backup-${todayStr()}.json`,
        filters: [{ name: 'JSON', extensions: ['json'] }],
      });
      if (result.canceled || !result.filePath) return ok({ canceled: true });
      fs.writeFileSync(result.filePath, JSON.stringify(data, null, 2), 'utf8');
      return ok({ path: result.filePath });
    }
    if (name === 'importJson') {
      const result = await dialog.showOpenDialog(mainWin, {
        title: '导入数据',
        properties: ['openFile'],
        filters: [{ name: 'JSON', extensions: ['json'] }],
      });
      if (result.canceled || !result.filePaths.length) return ok({ canceled: true });
      try {
        const raw = JSON.parse(fs.readFileSync(result.filePaths[0], 'utf8'));
        const imported = migrate(raw);
        data.tasks = imported.tasks;
        data.settings = imported.settings;
        data.history = imported.history;
        data.lastArchivedDate = imported.lastArchivedDate;
        save();
        buildTrayMenu();
        ensureHotkey();
        return ok();
      } catch (err) {
        return fail(err);
      }
    }
    return fail('unknown action');
  });

  ipcMain.handle('remind:action', (_e, payload = {}) => {
    const action = payload.action;
    if (action === 'openMain') {
      finishReminder('close');
      openMainWith(null);
      return ok();
    }
    finishReminder(action);
    return ok();
  });
}

// ---------------------------------------------------------------- lifecycle

/** Dev helper: `--screenshot=out.png [--open=settings] [--shot-window=remind]` */
function setupCaptureHook() {
  const arg = process.argv.find((a) => a.startsWith('--screenshot='));
  if (!arg) return;
  const target = arg.split('=')[1];
  const shotRemind = process.argv.includes('--shot-window=remind');
  const openArg = process.argv.find((a) => a.startsWith('--open='));

  mainWin.webContents.once('did-finish-load', () => {
    if (openArg) {
      setTimeout(() => mainWin.webContents.send('ui:open', openArg.split('=')[1]), 800);
    }
    if (shotRemind) {
      setTimeout(() => {
        remindBusy = true;
        const demo = data.tasks.find((t) => t.slot) || { id: 'demo', title: '把本周周报发给组长' };
        sendToRemind({
          mode: 'task',
          id: demo.id,
          title: demo.title,
          slot: demo.slot ? `${demo.slot.start} – ${demo.slot.end}` : '14:00',
        });
        placeRemindWindow(remindWin);
        remindWin.showInactive();
      }, 700);
    }
    setTimeout(() => {
      const win = shotRemind && remindWin ? remindWin : mainWin;
      win.webContents
        .capturePage()
        .then((image) => {
          fs.writeFileSync(target, image.toPNG());
          console.log('[screenshot] wrote', target);
        })
        .catch((err) => console.error('[screenshot]', err))
        .finally(() => {
          quitting = true;
          app.quit();
        });
    }, 2000);
  });
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWin) {
      mainWin.show();
      mainWin.focus();
    }
  });

  app.whenReady().then(() => {
    store = new Store(resolveDataDir());
    const loaded = store.load();
    data = store.data;
    if (loaded.recoveredFrom) {
      recoveryNotice = `数据已从备份恢复（${loaded.recoveredFrom}）`;
    }

    const rolled = applyRollover(data, new Date());
    if (rolled.changed) save(false);

    setupIpc();
    mainWin = createMainWindow(data.window);
    wireMainWindow(mainWin);
    mainWin.setOpacity(opacityValue());
    mainWin.once('ready-to-show', () => {
      if (!process.argv.includes('--hidden')) mainWin.show();
    });

    setupCaptureHook();

    createTray();
    ensureHotkey();
    applyAutoStart(data.settings.autoStart);
    if (process.argv.includes('--make-shortcut')) {
      // Dev helper: create the shortcut, print the result and exit.
      setTimeout(() => {
        const result = createDesktopShortcut();
        console.log('[shortcut]', JSON.stringify(result));
        quitting = true;
        app.quit();
      }, 900);
    }

    tickTimer = setInterval(tick, 1000);
    setTimeout(tick, 600);

    if (process.env.DS_DEBUG) {
      // 诊断用：每 60 秒打印一次渲染次数，证明空转时没有每秒重渲染
      setInterval(async () => {
        if (!mainWin || mainWin.isDestroyed()) return;
        try {
          const count = await mainWin.webContents.executeJavaScript(
            'window.__renderCount || 0',
            true
          );
          console.log('[stats] renderCount =', count);
        } catch (err) {
          /* window not ready */
        }
      }, 60000);
    }

    powerMonitor.on('resume', () => setTimeout(tick, 1500));
    powerMonitor.on('unlock-screen', () => setTimeout(tick, 800));

    save(false);
  });

  app.on('window-all-closed', () => {
    // Tray app: keep running in background.
  });

  app.on('before-quit', () => {
    quitting = true;
    clearInterval(tickTimer);
    globalShortcut.unregisterAll();
    if (store) {
      try {
        store.save();
      } catch {
        /* ignore */
      }
    }
  });
}
