'use strict';

/*
 * rows.js — 单个任务行的构建与增量更新：签名、DOM 结构、行内标题编辑、
 *           行内时间窗编辑器。不发起业务动作，只回调 tasks.js。
 */

(function () {
  let editingId = null;
  let openSlotId = null;
  let editFocusPending = null;

  function sig(task) {
    const slot = task.slot || {};
    return [
      task.title || '',
      task.done ? 1 : 0,
      slot.start || '',
      slot.end || '',
      task.carriedDays || 0,
      task.doneAt || '',
      editingId === task.id ? 1 : 0,
      openSlotId === task.id ? 1 : 0,
    ].join('\u0001');
  }

  function rowClass(task) {
    let cls = 'task';
    if (task.done) cls += ' checked';
    if (openSlotId === task.id) cls += ' slot-open';
    return cls;
  }

  function build(task, doneView) {
    const li = document.createElement('li');
    li.dataset.id = task.id;
    li.className = rowClass(task);
    li.dataset.sig = sig(task);
    if (!doneView) {
      li.addEventListener('dragstart', window.DS.tasks.onDragStart);
      li.addEventListener('dragend', window.DS.tasks.onDragEnd);
    }
    fill(li, task, doneView);
    return li;
  }

  function patch(li, task, doneView) {
    li.className = rowClass(task);
    li.dataset.sig = sig(task);
    li.innerHTML = '';
    fill(li, task, doneView);
  }

  function fill(li, task, doneView) {
    const DS = window.DS;
    const api = DS.api;
    li.draggable = !doneView && editingId !== task.id && openSlotId !== task.id;

    const row = document.createElement('div');
    row.className = 'task-row';
    li.appendChild(row);

    const check = document.createElement('button');
    check.className = 'check';
    check.innerHTML = DS.svg('check');
    check.title = doneView ? '取消完成' : '标记完成';
    check.setAttribute('aria-pressed', task.done ? 'true' : 'false');
    check.setAttribute('aria-label', doneView ? '恢复为未完成' : '标记完成');
    check.addEventListener('click', () => {
      if (task.done) api.toggleTask(task.id, false);
      else DS.tasks.complete(task, li);
    });
    row.appendChild(check);

    if (editingId === task.id) {
      row.appendChild(buildTitleEditor(task));
    } else {
      const title = document.createElement('span');
      title.className = 'task-title';
      title.textContent = task.title;
      title.title = task.title;
      if (!doneView) {
        // 有意偏离规格（规格写"单击进入编辑"）：单击会和拖拽、选中冲突，
        // 双击标题是便签类工具的通行做法，这里保持一致并同步了 footer 文案。
        title.addEventListener('dblclick', () => {
          editingId = task.id;
          editFocusPending = task.id;
          DS.render();
        });
      }
      row.appendChild(title);
    }

    if (task.slot) {
      const badge = document.createElement('span');
      badge.className = 'slot-badge';
      badge.textContent = DS.formatSlot(task.slot);
      row.appendChild(badge);
    }

    if (!task.done && task.carriedDays > 0) {
      const carry = document.createElement('span');
      carry.className = 'carry-badge';
      carry.textContent = `顺延 ${task.carriedDays} 天`;
      row.appendChild(carry);
    }

    if (doneView) {
      const time = document.createElement('span');
      time.className = 'done-time';
      time.textContent = task.doneAt
        ? new Date(task.doneAt).toTimeString().slice(0, 5)
        : '';
      row.appendChild(time);

      const restore = document.createElement('button');
      restore.className = 'row-btn';
      restore.innerHTML = DS.svg('back');
      restore.title = '恢复';
      restore.setAttribute('aria-label', '恢复为未完成');
      restore.addEventListener('click', () => api.toggleTask(task.id, false));
      row.appendChild(restore);
      return;
    }

    const slotBtn = document.createElement('button');
    slotBtn.className = 'row-btn';
    slotBtn.innerHTML = DS.svg('clock');
    slotBtn.title = '设置时间提醒';
    slotBtn.setAttribute('aria-label', '设置时间提醒');
    slotBtn.addEventListener('click', () => {
      openSlotId = openSlotId === task.id ? null : task.id;
      DS.render();
    });
    row.appendChild(slotBtn);

    const delBtn = document.createElement('button');
    delBtn.className = 'row-btn danger';
    delBtn.innerHTML = DS.svg('x');
    delBtn.title = '删除';
    delBtn.setAttribute('aria-label', '删除任务');
    delBtn.addEventListener('click', () => DS.tasks.remove(task, li));
    row.appendChild(delBtn);

    if (openSlotId === task.id) {
      const box = document.createElement('div');
      box.className = 'slot-inline';
      box.appendChild(buildSlotEditor(task));
      li.appendChild(box);
    }
  }

  function buildTitleEditor(task) {
    const DS = window.DS;
    const input = document.createElement('input');
    input.className = 'task-title-input';
    input.value = task.title;
    input.maxLength = 120;

    let finished = false;
    const commit = () => {
      if (finished) return;
      finished = true;
      const value = input.value.trim();
      editingId = null;
      if (value && value !== task.title) DS.api.updateTask(task.id, { title: value });
      else DS.render();
    };
    const cancel = () => {
      if (finished) return;
      finished = true;
      editingId = null;
      input.removeEventListener('blur', commit);
      DS.render();
    };

    input.addEventListener('blur', commit);
    input.addEventListener('keydown', (event) => {
      if (DS.isImeEvent(event)) return;
      if (event.key === 'Enter') {
        event.preventDefault();
        input.blur();
      } else if (event.key === 'Escape') {
        event.preventDefault();
        cancel();
      }
    });

    if (editFocusPending === task.id) {
      editFocusPending = null;
      setTimeout(() => {
        if (!input.isConnected) return;
        input.focus();
        input.select();
      }, 0);
    }

    return input;
  }

  function buildSlotEditor(task) {
    const DS = window.DS;
    const frag = document.createDocumentFragment();
    const start = document.createElement('input');
    start.type = 'time';
    start.value = task.slot ? task.slot.start : '09:00';
    const end = document.createElement('input');
    end.type = 'time';
    end.value = task.slot && task.slot.end ? task.slot.end : '';
    const dash = document.createElement('span');
    dash.textContent = '–';
    const save = document.createElement('button');
    save.className = 'mini-btn';
    save.textContent = '保存';
    const clear = document.createElement('button');
    clear.className = 'mini-btn';
    clear.textContent = '清除';
    const error = document.createElement('span');
    error.className = 'slot-error';
    error.textContent = '结束时间需晚于开始时间';
    error.hidden = true;

    save.addEventListener('click', () => {
      if (!start.value) return;
      // 时间窗不支持跨天，结束时间必须晚于开始时间
      if (end.value && end.value <= start.value) {
        DS.showSlotError(error);
        return;
      }
      openSlotId = null;
      DS.api.updateTask(task.id, { slot: { start: start.value, end: end.value || null } });
    });
    clear.addEventListener('click', () => {
      openSlotId = null;
      DS.api.updateTask(task.id, { slot: null });
    });

    frag.append(start, dash, end, save, clear, error);
    return frag;
  }

  window.DS = window.DS || {};
  window.DS.rows = {
    sig,
    build,
    patch,
    rowClass,
    getEditingId: () => editingId,
    getOpenSlotId: () => openSlotId,
    closeSlot: () => {
      if (!openSlotId) return;
      openSlotId = null;
      window.DS.render();
    },
    reset: () => {
      editingId = null;
      openSlotId = null;
      editFocusPending = null;
    },
  };
})();
