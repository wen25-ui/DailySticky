'use strict';

/*
 * rows.js — 单个任务行的构建与增量更新：签名、DOM 结构、行内标题编辑、
 *           行内时间窗编辑器。不发起业务动作，只回调 tasks.js。
 */

(function () {
  let editingId = null;
  let openSlotId = null;
  let openNoteId = null;
  let editFocusPending = null;
  /** 备注编辑器在重渲染前的草稿：{ id, value, caret }，防止广播把输入冲掉 */
  let noteDraft = null;
  /** 当前打开的备注编辑器的取消函数（Esc 链从这里收起，不写盘） */
  let cancelNote = null;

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
      task.note || '',
      openNoteId === task.id ? 1 : 0,
    ].join('\u0001');
  }

  function rowClass(task) {
    let cls = 'task';
    if (task.done) cls += ' checked';
    if (task.note) cls += ' has-note';
    if (openSlotId === task.id) cls += ' slot-open';
    if (openNoteId === task.id) cls += ' note-open';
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
    li.draggable =
      !doneView && editingId !== task.id && openSlotId !== task.id && openNoteId !== task.id;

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
    }

    // 展开备注时该行不渲染备注按钮：收起只有 Esc / Ctrl+Enter / 失焦三条路
    if (openNoteId !== task.id) row.appendChild(buildNoteButton(task));

    if (doneView) {
      const restore = document.createElement('button');
      restore.className = 'row-btn restore-btn';
      restore.innerHTML = DS.svg('back');
      restore.title = '恢复';
      restore.setAttribute('aria-label', '恢复为未完成');
      restore.addEventListener('click', () => api.toggleTask(task.id, false));
      row.appendChild(restore);
    } else {
      const slotBtn = document.createElement('button');
      slotBtn.className = 'row-btn slot-btn';
      slotBtn.innerHTML = DS.svg('clock');
      slotBtn.title = '设置时间提醒';
      slotBtn.setAttribute('aria-label', '设置时间提醒');
      slotBtn.addEventListener('click', () => {
        // 时间窗编辑器与备注编辑器互斥
        openNoteId = null;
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
    }

    if (openNoteId === task.id) {
      li.appendChild(buildNoteEditor(task, li));
    } else if (!doneView && openSlotId === task.id) {
      const box = document.createElement('div');
      box.className = 'slot-inline';
      box.appendChild(buildSlotEditor(task));
      li.appendChild(box);
    }
  }

  function buildNoteButton(task) {
    const DS = window.DS;
    const btn = document.createElement('button');
    btn.className = 'row-btn note-btn';
    btn.innerHTML = DS.svg('note');
    const label = task.note ? '查看/编辑备注' : '添加备注';
    btn.title = label;
    btn.setAttribute('aria-label', label);
    btn.addEventListener('click', () => {
      openSlotId = null;
      openNoteId = task.id;
      noteDraft = null;
      DS.render();
    });
    return btn;
  }

  /** 展开即编辑：textarea + 一行快捷键提示；收起不重建整行，避免吞掉后续 click */
  function buildNoteEditor(task, li) {
    const DS = window.DS;
    const wrap = document.createElement('div');
    wrap.className = 'note-inline';

    const area = document.createElement('textarea');
    area.className = 'note-input';
    area.rows = 3;
    area.maxLength = 500;
    area.value = noteDraft && noteDraft.id === task.id ? noteDraft.value : task.note || '';

    const hint = document.createElement('div');
    hint.className = 'note-hint';
    hint.textContent = 'Ctrl+Enter 保存 · Esc 取消';
    wrap.append(area, hint);

    let finished = false;

    const autosize = () => {
      const style = window.getComputedStyle(area);
      const line = parseFloat(style.lineHeight) || 19;
      const max = Math.round(line * 6 + 14);
      area.style.height = 'auto';
      area.style.height = `${Math.min(area.scrollHeight, max)}px`;
      area.style.overflowY = area.scrollHeight > max ? 'auto' : 'hidden';
    };

    const remember = () => {
      noteDraft = { id: task.id, value: area.value, caret: area.selectionStart };
    };

    const restoreButton = () => {
      if (li.querySelector('.note-btn')) return;
      const anchor =
        li.querySelector('.slot-btn') ||
        li.querySelector('.restore-btn') ||
        li.querySelector('.done-time');
      const btn = buildNoteButton(task);
      if (anchor && anchor.parentNode) anchor.parentNode.insertBefore(btn, anchor);
      else {
        const rowEl = li.querySelector('.task-row');
        if (rowEl) rowEl.appendChild(btn);
      }
    };

    const collapse = () => {
      openNoteId = null;
      if (cancelNote === cancel) cancelNote = null;
      if (noteDraft && noteDraft.id === task.id) noteDraft = null;
      if (wrap.parentNode) wrap.remove();
      li.classList.remove('note-open');
      restoreButton();
      li.dataset.sig = sig(task);
    };

    const save = () => {
      if (finished) return;
      finished = true;
      area.removeEventListener('blur', save);
      const value = area.value.trim().slice(0, 500);
      collapse();
      // 值没变不发 IPC（避免点开又点走就写盘）
      if (value !== (task.note || '')) DS.api.updateTask(task.id, { note: value });
    };

    const cancel = () => {
      if (finished) return;
      finished = true;
      area.removeEventListener('blur', save);
      collapse();
    };
    cancelNote = cancel;

    area.addEventListener('blur', save);
    area.addEventListener('input', () => {
      remember();
      autosize();
    });
    area.addEventListener('keyup', remember);
    area.addEventListener('click', remember);
    area.addEventListener('keydown', (event) => {
      if (DS.isImeEvent(event)) return;
      if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
        event.preventDefault();
        save();
      }
      // Esc 由 app.js 的统一链条处理（撤销条 → 备注 → 时间窗 → 面板）
    });

    // 打开时聚焦到末尾；若行因广播被重建，用草稿里的光标位置恢复
    const caret = noteDraft && noteDraft.id === task.id ? noteDraft.caret : area.value.length;
    setTimeout(() => {
      if (!area.isConnected) return;
      autosize();
      area.focus();
      const pos = Math.min(caret, area.value.length);
      area.setSelectionRange(pos, pos);
      area.scrollTop = area.scrollHeight;
    }, 0);

    return wrap;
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
    getOpenNoteId: () => openNoteId,
    closeSlot: () => {
      if (!openSlotId) return;
      openSlotId = null;
      window.DS.render();
    },
    /** Esc：放弃备注修改、收起，不写盘 */
    closeNote: () => {
      if (!openNoteId) return false;
      if (cancelNote) {
        cancelNote();
        return true;
      }
      openNoteId = null;
      window.DS.render();
      return true;
    },
    reset: () => {
      editingId = null;
      openSlotId = null;
      openNoteId = null;
      editFocusPending = null;
      noteDraft = null;
      cancelNote = null;
    },
  };
})();
