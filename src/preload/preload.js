'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('ds', {
  getState: () => ipcRenderer.invoke('state:get'),
  addTask: (title, slot) => ipcRenderer.invoke('task:add', { title, slot }),
  updateTask: (id, patch) => ipcRenderer.invoke('task:update', { id, patch }),
  toggleTask: (id, done) => ipcRenderer.invoke('task:toggle', { id, done }),
  deleteTask: (id) => ipcRenderer.invoke('task:delete', id),
  restoreTask: (task) => ipcRenderer.invoke('task:restore', { task }),
  reorderTasks: (ids) => ipcRenderer.invoke('task:reorder', ids),
  updateSettings: (patch) => ipcRenderer.invoke('settings:update', patch),
  resolveCarried: (id, action) => ipcRenderer.invoke('carried:resolve', { id, action }),
  archiveAllCarried: () => ipcRenderer.invoke('carried:archiveAll'),
  historyDetail: (date) => ipcRenderer.invoke('history:detail', date),
  exportHistory: (format) => ipcRenderer.invoke('history:export', format),
  windowAction: (name, value) => ipcRenderer.invoke('window:action', { name, value }),
  appAction: (name) => ipcRenderer.invoke('app:action', name),
  remindAction: (action) => ipcRenderer.invoke('remind:action', { action }),
  onState: (cb) => ipcRenderer.on('state:changed', (_event, payload) => cb(payload)),
  onWindowOpacity: (cb) => {
    const handler = (_event, payload) => cb(payload);
    ipcRenderer.on('window:opacity', handler);
    // 返回退订函数：面板重建/关闭时必须摘掉监听，避免累积
    return () => ipcRenderer.removeListener('window:opacity', handler);
  },
  onRemind: (cb) => ipcRenderer.on('remind:show', (_event, payload) => cb(payload)),
  onOpen: (cb) => ipcRenderer.on('ui:open', (_event, section) => cb(section)),
});
