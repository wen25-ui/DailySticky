'use strict';
/* bootstrap：取状态、绑事件、启动定时器。不构建任何 DOM。 */
(function () {
  const api = window.ds;
  const DS = window.DS;
  const els = DS.getEls();
  const on = (node, type, fn) => node.addEventListener(type, fn);
  on(els.taskInput, 'keydown', (event) => {
    if (DS.isImeEvent(event) || event.key !== 'Enter') return;
    event.preventDefault();
    DS.tasks.add();
  });
  on(els.btnAdd, 'click', () => DS.tasks.add());
  on(els.btnSlotToggle, 'click', () => DS.tasks.toggleSlotDraft());
  on(els.btnSlotClear, 'click', () => DS.tasks.clearSlotDraft());
  on(els.btnPin, 'click', () => api.windowAction('pin'));
  on(els.btnHistory, 'click', () => window.Panels.openHistory());
  on(els.btnSettings, 'click', () => window.Panels.openSettings());
  on(els.btnHide, 'click', () => api.windowAction('hide'));
  on(els.btnCarried, 'click', () => window.Panels.openCarried());
  on(els.btnUndo, 'click', () => DS.tasks.applyUndo());
  on(els.doneHead, 'click', () => DS.toggleDone());
  on(els.btnSkipShortcut, 'click', () => api.updateSettings({ shortcutAsked: true }));
  on(els.listWrap, 'dragover', DS.tasks.onDragOver);
  on(els.listWrap, 'drop', (event) => event.preventDefault());
  on(els.btnMakeShortcut, 'click', async () => {
    const res = await api.appAction('createShortcut');
    await api.updateSettings({ shortcutAsked: true });
    if (res && res.ok === false) els.footerHint.textContent = `创建快捷方式失败：${res.error}`;
  });
  document.addEventListener('keydown', (event) => {
    if (DS.isImeEvent(event)) return;
    if (event.key === 'Escape') {
      if (!els.undoBar.hidden) return DS.tasks.hideUndo();
      if (DS.rows.getOpenNoteId()) return DS.rows.closeNote();
      if (DS.rows.getOpenSlotId()) return DS.rows.closeSlot();
      return DS.closeSheets();
    }
    const undoKey = (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'z';
    if (undoKey && !els.undoBar.hidden) { event.preventDefault(); DS.tasks.applyUndo(); }
  });
  const apply = (payload) => {
    if (payload && typeof payload.rev === 'number') {
      if (payload.rev === DS.getRev()) return;
      DS.setRev(payload.rev);
    }
    DS.setState(payload);
    DS.render();
    window.Panels.refreshActive();
  };
  api.onState(apply);
  // 不透明度走独立轻量通道：只同步数值，不重建列表/面板
  api.onWindowOpacity((payload) => {
    DS.setWindowOpacity(payload && payload.opacity);
    if (window.Panels.settings && window.Panels.settings.onOpacity) {
      window.Panels.settings.onOpacity(payload && payload.opacity);
    }
  });
  api.getState().then((payload) => {
    apply(payload);
    if (payload.recoveryNotice) els.footerHint.textContent = payload.recoveryNotice;
  });
  api.onOpen((section) => {
    const open = { settings: () => window.Panels.openSettings(), history: () => window.Panels.openHistory(), carried: () => window.Panels.openCarried() }[section];
    if (open) open();
  });
  setInterval(() => { if (DS.getState()) els.pauseHint.hidden = !DS.isPaused(); }, 20000);
})();
