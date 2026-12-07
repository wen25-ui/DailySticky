'use strict';

/*
 * core.js — 状态持有、render() 调度、keyed 增量更新(syncRows)、面板外壳开关、
 *           IME 守卫、全局 window.DS 契约。不直接构建行，也不处理业务动作。
 */

(function () {
  const api = window.ds;

  const SVG = {
    pin: '<path d="M12 17v5"/><path d="M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 1 1 0 0 1 0-2H8a1 1 0 0 1 0 2 1 1 0 0 1 1 1z"/>',
    list: '<path d="M8 6h13M8 12h13M8 18h13"/><path d="M3 6h.01M3 12h.01M3 18h.01"/>',
    sliders:
      '<path d="M4 21v-7M4 10V3M12 21v-9M12 8V3M20 21v-5M20 12V3"/><path d="M1 14h6M9 8h6M17 16h6"/>',
    minus: '<path d="M5 12h14"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
    check: '<path d="M20 6L9 17l-5-5"/>',
    clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
    x: '<path d="M18 6L6 18M6 6l12 12"/>',
    back: '<path d="M15 18l-6-6 6-6"/>',
    note: '<path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5"/><path d="M9 13h6M9 17h4"/>',
  };

  function svg(name, cls) {
    const body = SVG[name] || '';
    return (
      `<svg class="${cls || ''}" viewBox="0 0 24 24" fill="none" stroke="currentColor" ` +
      `stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${body}</svg>`
    );
  }

  const $ = (id) => document.getElementById(id);
  const els = {
    dayLabel: $('dayLabel'),
    progressLabel: $('progressLabel'),
    btnPin: $('btnPin'),
    btnHistory: $('btnHistory'),
    btnSettings: $('btnSettings'),
    btnHide: $('btnHide'),
    carriedBanner: $('carriedBanner'),
    carriedText: $('carriedText'),
    btnCarried: $('btnCarried'),
    shortcutBanner: $('shortcutBanner'),
    btnMakeShortcut: $('btnMakeShortcut'),
    btnSkipShortcut: $('btnSkipShortcut'),
    taskInput: $('taskInput'),
    btnSlotToggle: $('btnSlotToggle'),
    btnAdd: $('btnAdd'),
    slotEditor: $('slotEditor'),
    newSlotStart: $('newSlotStart'),
    newSlotEnd: $('newSlotEnd'),
    newSlotError: $('newSlotError'),
    btnSlotClear: $('btnSlotClear'),
    listWrap: $('listWrap'),
    taskList: $('taskList'),
    emptyHint: $('emptyHint'),
    doneBlock: $('doneBlock'),
    doneHead: $('doneHead'),
    doneLabel: $('doneLabel'),
    doneIcon: $('doneIcon'),
    doneList: $('doneList'),
    undoBar: $('undoBar'),
    undoText: $('undoText'),
    btnUndo: $('btnUndo'),
    undoHint: $('undoHint'),
    toastLine: $('toastLine'),
    footerHint: $('footerHint'),
    pauseHint: $('pauseHint'),
  };

  let state = null;
  let lastRev = -1;

  els.btnHistory.setAttribute('aria-label', '每日记录');
  els.btnSettings.setAttribute('aria-label', '设置');
  els.btnHide.setAttribute('aria-label', '收起到托盘');

  /** 正在播放移除动画的任务 id：这段时间内 render 既不 patch 也不 remove 它们的节点 */
  const animating = new Set();

  const WEEK = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];

  // ------------------------------------------------------------ IME guard

  let imeComposing = false;
  let imeEndedAt = 0;

  function imeJustEnded() {
    return imeEndedAt > 0 && Date.now() - imeEndedAt < 150;
  }

  // 输入法正在组词时的回车/取消，不应被当作应用操作
  function isImeEvent(event) {
    if (!event) return false;
    return (
      imeComposing || event.isComposing === true || event.keyCode === 229 || imeJustEnded()
    );
  }

  document.addEventListener('compositionstart', () => {
    imeComposing = true;
    imeEndedAt = 0;
  });
  document.addEventListener('compositionend', () => {
    imeComposing = false;
    imeEndedAt = Date.now();
  });

  // ------------------------------------------------------------ helpers

  function formatDay(d) {
    return `${d.getMonth() + 1}月${d.getDate()}日 ${WEEK[d.getDay()]}`;
  }

  function formatSlot(slot) {
    if (!slot || !slot.start) return '';
    return slot.end ? `${slot.start}–${slot.end}` : slot.start;
  }

  function isPaused() {
    if (!state || !state.settings.pausedUntil) return false;
    return new Date(state.settings.pausedUntil).getTime() > Date.now();
  }

  let toastTimer = null;

  /** 轻提示：一句话反馈，不打断操作、不弹窗 */
  function showToast(text, ms = 1800) {
    els.toastLine.textContent = text;
    els.toastLine.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      els.toastLine.hidden = true;
    }, ms);
  }

  function showSlotError(node) {
    if (!node) return;
    node.hidden = false;
    clearTimeout(node.__errorTimer);
    node.__errorTimer = setTimeout(() => {
      node.hidden = true;
    }, 2000);
  }

  // ------------------------------------------------------------ rendering

  /**
   * Keyed 增量更新：同一个任务始终复用同一个 <li>。
   * - 签名未变：完全不动该节点（编辑态、拖拽中的节点因此不会被重建）
   * - 签名变了：只重建该节点内部
   * - 动画中的节点：既不 patch 也不 remove
   * - 拖拽中：只允许 patch，禁止重排/删除
   */
  function syncRows(container, tasks, doneView) {
    const rows = window.DS.rows;
    const wanted = tasks.filter((task) => !animating.has(task.id));
    const byId = new Map();
    for (const child of Array.from(container.children)) {
      const id = child.dataset && child.dataset.id;
      if (id) byId.set(id, child);
    }

    if (window.DS.drag.isActive()) {
      for (const task of wanted) {
        const li = byId.get(task.id);
        if (li && li.dataset.sig !== rows.sig(task)) rows.patch(li, task, doneView);
      }
      return;
    }

    let prev = null;
    for (const task of wanted) {
      let li = byId.get(task.id);
      if (li) {
        byId.delete(task.id);
        if (li.dataset.sig !== rows.sig(task)) rows.patch(li, task, doneView);
      } else {
        li = rows.build(task, doneView);
      }

      const next = prev ? prev.nextElementSibling : container.firstElementChild;
      if (li !== next) container.insertBefore(li, next || null);
      prev = li;
    }

    for (const li of byId.values()) {
      if (animating.has(li.dataset.id)) continue;
      li.remove();
    }
  }

  function renderCarriedBanner() {
    const count = state.carriedCount || 0;
    if (count > 0) {
      els.carriedBanner.hidden = false;
      els.carriedText.textContent = `昨天还有 ${count} 项未完成`;
    } else {
      els.carriedBanner.hidden = true;
    }
  }

  function render() {
    if (!state) return;
    window.__renderCount = (window.__renderCount || 0) + 1;

    const wrap = els.listWrap;
    const scrollTop = wrap ? wrap.scrollTop : 0;

    els.dayLabel.textContent = formatDay(new Date());

    const all = state.tasks || [];
    const pending = all.filter((t) => !t.done).sort((a, b) => a.order - b.order);
    const done = all.filter((t) => t.done);
    els.progressLabel.textContent = `${done.length} / ${all.length}`;

    els.btnPin.innerHTML = svg('pin');
    els.btnPin.classList.toggle('off', !state.window.alwaysOnTop);
    els.btnPin.title = state.window.alwaysOnTop ? '取消置顶' : '置顶窗口';
    els.btnPin.setAttribute('aria-label', els.btnPin.title);
    els.btnHistory.innerHTML = svg('list');
    els.btnSettings.innerHTML = svg('sliders');
    els.btnHide.innerHTML = svg('minus');
    els.btnSlotToggle.innerHTML = svg('clock');
    els.btnAdd.innerHTML = svg('plus');
    els.doneIcon.innerHTML = svg('check');

    els.pauseHint.hidden = !isPaused();
    els.pauseHint.textContent = '提醒已暂停';
    els.footerHint.textContent = state.hotkeyOk
      ? '双击标题改文字 · 悬停出现操作按钮'
      : '热键未生效 · 双击标题改文字';

    renderCarriedBanner();
    els.emptyHint.hidden = pending.length > 0;
    syncRows(els.taskList, pending, false);
    els.doneBlock.hidden = done.length === 0;
    els.doneLabel.textContent = `今日已完成 ${done.length}`;
    syncRows(els.doneList, done, true);
    els.shortcutBanner.hidden = !state.shortcutPrompt;

    if (wrap) {
      const max = Math.max(0, wrap.scrollHeight - wrap.clientHeight);
      wrap.scrollTop = Math.min(scrollTop, max);
    }
  }

  // ------------------------------------------------------------ sheets

  function closeSheets() {
    ['settingsSheet', 'historySheet', 'carriedSheet'].forEach((id) => {
      const el = $(id);
      if (el) el.hidden = true;
    });
  }

  function openSheet(id) {
    closeSheets();
    const el = $(id);
    if (!el) return;
    el.hidden = false;
  }

  /** 展开/收起"今日已完成" */
  function toggleDone() {
    const open = els.doneList.hidden;
    els.doneList.hidden = !open;
    els.doneHead.classList.toggle('open', open);
  }

  // ------------------------------------------------------------ contract

  window.DS = {
    api,
    svg,
    getState: () => state,
    setState: (next) => {
      state = next;
    },
    /** 不透明度事件通道：只改数值，绝不 render() */
    setWindowOpacity: (value) => {
      const next = typeof value === 'number' ? value : NaN;
      if (!state || !state.window || !Number.isFinite(next)) return;
      state.window.opacity = Math.min(1, Math.max(0.6, next));
    },
    getEls: () => els,
    getRev: () => lastRev,
    setRev: (rev) => {
      lastRev = rev;
    },
    render,
    openSheet,
    closeSheets,
    toggleDone,
    formatSlot,
    formatDay,
    isPaused,
    showToast,
    showSlotError,
    isImeEvent,
    animating,
  };

  window.Panels = window.Panels || {};
})();
