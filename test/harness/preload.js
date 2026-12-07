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
      note: '',
      remind: { count: 0, lastAt: null, snoozeUntil: null, attemptDate: null },
      carriedDays: 0,
      carriedReviewed: false,
    },
    overrides || {}
  );
}

const tasks = [];
// id 用字符串，和主进程的 randomUUID 一致；数字 id 会让 keyed 渲染按值匹配失败
for (let i = 1; i <= 12; i += 1) tasks.push(makeTask(String(i)));
tasks[0].note = '带上去年的数据\n找组长要模板';
tasks.push(makeTask('13', { title: '已完成的', done: true, doneAt: '2026-12-04T01:00:00.000Z' }));
tasks.push(makeTask('14', { title: '带时间窗的', slot: { start: '09:00', end: '10:00' } }));

const historyDetails = {
  '2026-12-03': {
    date: '2026-12-03',
    total: 2,
    done: 1,
    items: [
      {
        title: '有备注的记录',
        doneAt: '2026-12-03T10:00:00.000Z',
        archived: false,
        note: '历史备注第一行\n历史备注第二行',
      },
      { title: '没备注的记录', doneAt: null, archived: true, note: '' },
    ],
  },
};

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
  history: [{ date: '2026-12-03', total: 2, done: 1 }],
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
  updateTask: (id, patch) => {
    const result = record('updateTask', [id, patch]);
    // 与主进程一样落进状态并广播：保存备注后行会自动重绘
    const task = tasks.find((t) => t.id === id);
    if (task) Object.assign(task, patch);
    state.rev += 1;
    if (stateListener) stateListener(clone(state));
    return result;
  },
  toggleTask: (id, done) => record('toggleTask', [id, done]),
  deleteTask: (id) => record('deleteTask', [id]),
  restoreTask: (task) => record('restoreTask', [task]),
  reorderTasks: (ids) => record('reorderTasks', [ids]),
  updateSettings: (patch) => record('updateSettings', [patch]),
  resolveCarried: (id, action) => record('resolveCarried', [id, action]),
  archiveAllCarried: () => record('archiveAllCarried', []),
  historyDetail: (date) => {
    record('historyDetail', [date]);
    return Promise.resolve(historyDetails[date] || null);
  },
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
  patchTask: (id, patch) => {
    // 只改桩内部状态，配合 pushState() 模拟 rollover 改字段
    const task = tasks.find((t) => t.id === id);
    if (task) Object.assign(task, patch);
  },
  pushState: (payload) => {
    // 模拟一次真实的状态广播：rev 变了才会走到 render()
    if (!payload) state.rev += 1;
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
