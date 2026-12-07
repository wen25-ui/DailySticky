'use strict';

/*
 * 渲染层测试用的 window.ds 桩：形状与真实 preload 一致，
 * 所有方法只记录调用并返回 { ok: true }，另外暴露 __test 供用例驱动。
 */

const { contextBridge } = require('electron');

const calls = [];

function makeTask(id, overrides) {
  return Object.assign(
    {
      id,
      title: `任务 ${id}`,
      done: false,
      order: Number(String(id).replace(/\D/g, '')) || 1,
      createdAt: '2026-12-04T00:00:00.000Z',
      doneAt: null,
      slot: null,
      remind: { count: 0, lastAt: null, snoozeUntil: null, attemptDate: null },
      carriedDays: 0,
      carriedReviewed: false,
    },
    overrides || {}
  );
}

const tasks = [];
for (let i = 1; i <= 12; i += 1) tasks.push(makeTask(i));
tasks.push(makeTask(13, { title: '已完成的', done: true, doneAt: '2026-12-04T01:00:00.000Z' }));
tasks.push(makeTask(14, { title: '带时间窗的', slot: { start: '09:00', end: '10:00' } }));

const state = {
  rev: 1,
  today: '2026-12-04',
  tasks,
  settings: {
    hotkey: 'Ctrl+Alt+Q',
    autoStart: true,
    dnd: { enabled: true, start: '22:00', end: '08:00' },
    repeatIntervalMin: 0,
    repeatLimit: 3,
    sound: true,
    dimOnBlur: true,
    pausedUntil: null,
    shortcutAsked: true,
  },
  history: [],
  window: { x: null, y: null, w: 360, h: 520, alwaysOnTop: true, opacity: 1 },
  carriedCount: 0,
  version: 'test',
  hotkeyOk: true,
  dataDir: 'C:\\test',
  recoveryNotice: null,
  shortcutPrompt: false,
};

const clone = (value) => JSON.parse(JSON.stringify(value));
let stateListener = null;
let openListener = null;
let remindListener = null;
const opacityListeners = [];

function record(name, args) {
  calls.push({ name, args: Array.isArray(args) ? args : [] });
  return Promise.resolve({ ok: true });
}

contextBridge.exposeInMainWorld('ds', {
  getState: () => Promise.resolve(clone(state)),
  addTask: (title, slot) => record('addTask', [title, slot]),
  updateTask: (id, patch) => record('updateTask', [id, patch]),
  toggleTask: (id, done) => record('toggleTask', [id, done]),
  deleteTask: (id) => record('deleteTask', [id]),
  restoreTask: (task) => record('restoreTask', [task]),
  reorderTasks: (ids) => record('reorderTasks', [ids]),
  updateSettings: (patch) => record('updateSettings', [patch]),
  resolveCarried: (id, action) => record('resolveCarried', [id, action]),
  archiveAllCarried: () => record('archiveAllCarried', []),
  historyDetail: (date) => record('historyDetail', [date]),
  exportHistory: (format) => record('exportHistory', [format]),
  windowAction: (name, value) => record('windowAction', [name, value]),
  appAction: (name) => record('appAction', [name]),
  remindAction: (action) => record('remindAction', [action]),
  onState: (cb) => {
    stateListener = cb;
  },
  onWindowOpacity: (cb) => {
    opacityListeners.push(cb);
    return () => {
      const index = opacityListeners.indexOf(cb);
      if (index >= 0) opacityListeners.splice(index, 1);
    };
  },
  onRemind: (cb) => {
    remindListener = cb;
  },
  onOpen: (cb) => {
    openListener = cb;
  },
});

contextBridge.exposeInMainWorld('__test', {
  calls: () => clone(calls),
  reset: () => {
    calls.length = 0;
  },
  state: () => clone(state),
  pushState: (payload) => {
    if (stateListener) stateListener(payload || clone(state));
  },
  pushOpen: (section) => {
    if (openListener) openListener(section);
  },
  pushRemind: (payload) => {
    if (remindListener) remindListener(payload);
  },
  pushWindowOpacity: (value) => {
    for (const cb of [...opacityListeners]) cb({ opacity: value });
  },
});
