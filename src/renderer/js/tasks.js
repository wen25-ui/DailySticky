'use strict';

/*
 * tasks.js — 任务动作：新增、勾选（数据先行 + animating 动画托管）、删除、
 *            撤销条、拖拽排序（落点线 / 边缘滚动 / 与 keyed 渲染互斥）。
 */

(function () {
  const ANIM_HOLD_MS = 140;
  const ANIM_FADE_MS = 200;

  const undoState = {
    task: null,
    deleted: false,
    timer: null,
    interval: null,
  };

  let dragEl = null;
  let dropTarget = null;
  let dragStartOrder = '';
  let dragScrollDir = 0;
  let dragScrollRaf = null;

  function els() {
    return window.DS.getEls();
  }

  // ------------------------------------------------------------ 新增

  function readComposerSlot() {
    const ui = els();
    if (ui.slotEditor.hidden || !ui.newSlotStart.value) return { slot: null };
    const start = ui.newSlotStart.value;
    const end = ui.newSlotEnd.value || null;
    if (end && end <= start) {
      window.DS.showSlotError(ui.newSlotError);
      return { error: true };
    }
    return { slot: { start, end } };
  }

  function add() {
    const DS = window.DS;
    const ui = els();
    const title = ui.taskInput.value.trim();
    if (!title) {
      ui.taskInput.focus();
      return;
    }
    const { slot, error } = readComposerSlot();
    if (error) {
      ui.taskInput.focus();
      return;
    }
    DS.api.addTask(title, slot);
    ui.taskInput.value = '';
    ui.taskInput.focus();
  }

  /** 顶部"给新任务带一个时间窗"的草稿区 */
  function toggleSlotDraft() {
    const ui = els();
    const open = ui.slotEditor.hidden;
    ui.slotEditor.hidden = !open;
    ui.btnSlotToggle.classList.toggle('off', !open);
    if (open) ui.newSlotStart.focus();
  }

  function clearSlotDraft() {
    const ui = els();
    ui.slotEditor.hidden = true;
    ui.btnSlotToggle.classList.add('off');
    ui.newSlotStart.value = '09:00';
    ui.newSlotEnd.value = '09:30';
    ui.newSlotError.hidden = true;
  }

  // ------------------------------------------------------------ 勾选 / 删除

  /**
   * 数据先行：先落盘，再播动画。
   * 动画期间该 id 进入 animating，render 不会动它的节点。
   */
  function complete(task, li) {
    const DS = window.DS;
    if (task.done) return;
    li.classList.add('checked');
    DS.animating.add(task.id);

    const fail = (error) => {
      DS.animating.delete(task.id);
      li.classList.remove('checked', 'removing');
      els().footerHint.textContent = `操作失败：${error || '未知错误'}`;
      DS.render();
    };

    Promise.resolve(DS.api.toggleTask(task.id, true))
      .then((res) => {
        if (res && res.ok === false) fail(res.error);
      })
      .catch(() => {});

    setTimeout(() => {
      if (!DS.animating.has(task.id)) return;
      li.classList.add('removing');
      setTimeout(() => {
        if (!DS.animating.has(task.id)) return;
        DS.animating.delete(task.id);
        li.remove();
        DS.render();
        showUndo(task, false);
      }, ANIM_FADE_MS);
    }, ANIM_HOLD_MS);
  }

  function remove(task, li) {
    const DS = window.DS;
    DS.animating.add(task.id);
    li.classList.add('removing');

    const fail = (error) => {
      DS.animating.delete(task.id);
      li.classList.remove('removing');
      els().footerHint.textContent = `删除失败：${error || '未知错误'}`;
      DS.render();
    };

    Promise.resolve(DS.api.deleteTask(task.id))
      .then((res) => {
        if (res && res.ok === false) fail(res.error);
      })
      .catch(() => {});

    setTimeout(() => {
      if (!DS.animating.has(task.id)) return;
      DS.animating.delete(task.id);
      li.remove();
      DS.render();
      showUndo(task, true);
    }, ANIM_FADE_MS);
  }

  // ------------------------------------------------------------ 撤销条

  function shorten(text) {
    return text.length > 12 ? `${text.slice(0, 12)}…` : text;
  }

  function showUndo(task, deleted) {
    const ui = els();
    clearTimeout(undoState.timer);
    clearInterval(undoState.interval);
    undoState.task = task;
    undoState.deleted = Boolean(deleted);
    ui.undoBar.hidden = false;
    ui.undoText.textContent = deleted
      ? `已删除「${shorten(task.title)}」`
      : `已移除「${shorten(task.title)}」`;
    let left = 5;
    ui.undoHint.textContent = `${left} 秒`;
    undoState.interval = setInterval(() => {
      left -= 1;
      ui.undoHint.textContent = `${Math.max(left, 0)} 秒`;
    }, 1000);
    undoState.timer = setTimeout(hideUndo, 5000);
  }

  function hideUndo() {
    const ui = els();
    clearTimeout(undoState.timer);
    clearInterval(undoState.interval);
    undoState.task = null;
    ui.undoBar.hidden = true;
  }

  function hasUndo() {
    return Boolean(undoState.task);
  }

  function applyUndo() {
    if (!undoState.task) return;
    const { task, deleted } = undoState;
    hideUndo();
    if (deleted) window.DS.api.restoreTask(task);
    else window.DS.api.toggleTask(task.id, false);
  }

  // ------------------------------------------------------------ 拖拽排序

  function clearDropMarks() {
    if (dropTarget) {
      dropTarget.classList.remove('drop-above', 'drop-below');
      dropTarget = null;
    }
  }

  function setDropMark(node, cls) {
    if (!node) {
      clearDropMarks();
      return;
    }
    if (dropTarget === node && node.classList.contains(cls)) return;
    clearDropMarks();
    node.classList.add(cls);
    dropTarget = node;
  }

  function stopAutoScroll() {
    dragScrollDir = 0;
    if (dragScrollRaf) cancelAnimationFrame(dragScrollRaf);
    dragScrollRaf = null;
  }

  function setAutoScroll(dir) {
    if (dir === dragScrollDir && (dir === 0 || dragScrollRaf !== null)) return;
    stopAutoScroll();
    dragScrollDir = dir;
    if (dir === 0) return;
    const step = () => {
      if (!dragEl || dragScrollDir === 0) {
        dragScrollRaf = null;
        return;
      }
      els().listWrap.scrollTop += dragScrollDir * 8;
      dragScrollRaf = requestAnimationFrame(step);
    };
    dragScrollRaf = requestAnimationFrame(step);
  }

  function onDragStart(event) {
    const li = event.currentTarget;
    dragEl = li;
    dragStartOrder = [...els().taskList.children].map((el) => el.dataset.id).join(',');
    li.classList.add('dragging');
    event.dataTransfer.effectAllowed = 'move';
    try {
      event.dataTransfer.setData('text/plain', li.dataset.id);
    } catch (err) {
      /* ignore */
    }
  }

  function onDragEnd() {
    if (!dragEl) return;
    const ui = els();
    const ids = [...ui.taskList.children].map((el) => el.dataset.id);
    const changed = dragStartOrder !== '' && dragStartOrder !== ids.join(',');
    dragEl.classList.remove('dragging');
    dragEl = null;
    dragStartOrder = '';
    stopAutoScroll();
    clearDropMarks();
    if (ids.length > 1) window.DS.api.reorderTasks(ids);
    if (changed) window.DS.showToast('顺序已保存');
  }

  function onDragOver(event) {
    if (!dragEl) return;
    // 只要在拖拽就允许放下，没命中行也要 preventDefault（否则放不到末尾）
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';

    const ui = els();
    const rect = ui.listWrap.getBoundingClientRect();
    if (event.clientY < rect.top + 28) setAutoScroll(-1);
    else if (event.clientY > rect.bottom - 28) setAutoScroll(1);
    else setAutoScroll(0);

    const over = event.target.closest ? event.target.closest('.task') : null;
    if (over && over !== dragEl) {
      const r = over.getBoundingClientRect();
      const after = event.clientY > r.top + r.height / 2;
      if (after) over.after(dragEl);
      else over.before(dragEl);
      setDropMark(over, after ? 'drop-below' : 'drop-above');
      return;
    }
    if (!over) {
      // 末尾空白区：允许拖到最后一条之后
      const siblings = [...ui.taskList.children].filter((el) => el !== dragEl);
      const last = siblings[siblings.length - 1];
      if (ui.taskList.lastElementChild !== dragEl) ui.taskList.appendChild(dragEl);
      if (last) setDropMark(last, 'drop-below');
    }
  }

  window.DS = window.DS || {};
  window.DS.tasks = {
    add,
    toggleSlotDraft,
    clearSlotDraft,
    complete,
    remove,
    applyUndo,
    hideUndo,
    hasUndo,
    onDragStart,
    onDragEnd,
    onDragOver,
  };
  window.DS.drag = {
    isActive: () => dragEl !== null,
  };
})();
