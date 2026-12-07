'use strict';

/*
 * panels.js — 面板外壳（mount/header/field）、每日记录页、整理昨天页。
 * openSettings 只是转发给 settings.js，调用方不用关心实现位置。
 */

(function () {
  const api = window.ds;
  let active = null;

  const sheetOf = {
    settings: 'settingsSheet',
    history: 'historySheet',
    carried: 'carriedSheet',
  };

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function header(title) {
    const head = el('div', 'sheet-head');
    const back = el('button', 'icon-btn');
    back.innerHTML = window.DS.svg('back');
    back.title = '返回';
    back.setAttribute('aria-label', '返回');
    back.addEventListener('click', close);
    const label = el('div', 'sheet-title', title);
    head.append(back, label);
    return head;
  }

  function field(label, sub, ...controls) {
    const row = el('div', 'field');
    if (controls.length > 2) row.classList.add('wrap');
    const text = el('div', 'field-label', label);
    if (sub) {
      const small = el('small', null, sub);
      text.appendChild(small);
    }
    row.appendChild(text);
    for (const control of controls) row.appendChild(control);
    return row;
  }

  function close() {
    if (window.Panels.settings && window.Panels.settings.teardown) {
      window.Panels.settings.teardown();
    }
    window.DS.closeSheets();
    active = null;
  }

  function mount(kind, title) {
    // 切到别的面板时先把设置面板的订阅/定时器退掉
    if (kind !== 'settings' && window.Panels.settings && window.Panels.settings.teardown) {
      window.Panels.settings.teardown();
    }
    active = kind;
    window.DS.openSheet(sheetOf[kind]);
    const sheet = document.getElementById(sheetOf[kind]);
    sheet.innerHTML = '';
    sheet.appendChild(header(title));
    const body = el('div', 'sheet-body');
    sheet.appendChild(body);
    return { sheet, body };
  }

  // ---------------------------------------------------------------- history

  function prettyDate(date) {
    const parts = String(date).split('-');
    if (parts.length !== 3) return date;
    const d = new Date(Number(parts[0]), Number(parts[1]) - 1, Number(parts[2]));
    const week = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'][d.getDay()];
    return `${Number(parts[1])}月${Number(parts[2])}日 ${week}`;
  }

  function openHistory() {
    const { body } = mount('history', '每日记录');
    const state = window.DS.getState();

    const actions = el('div', 'field');
    const csv = el('button', 'mini-btn', '导出 CSV');
    csv.addEventListener('click', () => api.exportHistory('csv'));
    const md = el('button', 'mini-btn', '导出 Markdown');
    md.addEventListener('click', () => api.exportHistory('md'));
    actions.append(el('div', 'field-label', '记录只存在本机'), csv, md);
    body.appendChild(actions);

    if (!state.history.length) {
      const empty = el('div', 'empty');
      empty.append(
        el('div', 'empty-title', '还没有记录'),
        el('div', 'empty-sub', '每天首次打开时会自动归档前一天')
      );
      body.appendChild(empty);
      return;
    }

    for (const entry of state.history) {
      const item = el('div', 'history-item');
      const row = el('button', 'history-row');
      const date = el('span', 'history-date', prettyDate(entry.date));
      const count = el('span', 'history-count', `${entry.done} / ${entry.total}`);
      const chev = el('span', 'chev', '▾');
      row.append(date, count, chev);
      item.appendChild(row);
      body.appendChild(item);

      const detail = el('div', 'history-items');
      detail.hidden = true;
      item.appendChild(detail);

      row.addEventListener('click', async () => {
        if (!detail.hidden) {
          detail.hidden = true;
          return;
        }
        const data = await api.historyDetail(entry.date);
        detail.innerHTML = '';
        if (!data || !data.items.length) {
          detail.appendChild(el('div', 'hint', '当天没有条目'));
        } else {
          for (const line of data.items) {
            const node = el('div', 'history-line' + (line.archived ? ' archived' : ''));
            const time = el(
              'span',
              't',
              line.doneAt ? new Date(line.doneAt).toTimeString().slice(0, 5) : '未完成'
            );
            const title = el('span', null, line.title);
            node.append(time, title);

            let noteBlock = null;
            if (line.note) {
              const noteBtn = el('button', 'history-note-btn');
              noteBtn.innerHTML = window.DS.svg('note');
              noteBtn.title = '查看备注';
              noteBtn.setAttribute('aria-label', '查看备注');
              noteBtn.setAttribute('aria-expanded', 'false');
              noteBtn.addEventListener('click', () => {
                if (!noteBlock) return;
                noteBlock.hidden = !noteBlock.hidden;
                noteBtn.setAttribute('aria-expanded', noteBlock.hidden ? 'false' : 'true');
              });
              node.appendChild(noteBtn);
            }

            detail.appendChild(node);

            if (line.note) {
              // 只读：历史是快照，不提供编辑
              noteBlock = el('div', 'history-note');
              noteBlock.textContent = line.note;
              noteBlock.hidden = true;
              detail.appendChild(noteBlock);
            }
          }
        }
        detail.hidden = false;
      });
    }
  }

  // ---------------------------------------------------------------- carried

  function openCarried() {
    const { body } = mount('carried', '整理昨天的任务');
    const state = window.DS.getState();
    const list = (state.tasks || []).filter((t) => !t.done && t.carriedDays > 0);

    if (!list.length) {
      const empty = el('div', 'empty');
      empty.append(
        el('div', 'empty-title', '没有需要整理的任务'),
        el('div', 'empty-sub', '昨天的任务都已完成或已处理')
      );
      body.appendChild(empty);
      return;
    }

    body.appendChild(
      el('div', 'hint', '顺延：继续留在今天；归档：记入昨天并移出列表；删除：直接丢弃')
    );

    for (const task of list) {
      const item = el('div', 'carried-item');
      item.appendChild(el('span', 'carried-title', task.title));
      const actions = el('div', 'carried-actions');

      const keep = el('button', 'mini-btn', '顺延');
      keep.addEventListener('click', () => api.resolveCarried(task.id, 'keep'));
      const archive = el('button', 'mini-btn', '归档');
      archive.addEventListener('click', () => api.resolveCarried(task.id, 'archive'));
      const remove = el('button', 'mini-btn', '删除');
      remove.addEventListener('click', () => api.resolveCarried(task.id, 'delete'));

      actions.append(keep, archive, remove);
      item.appendChild(actions);
      body.appendChild(item);
    }

    const all = el('button', 'danger-btn', '全部归档');
    all.style.marginTop = '14px';
    let armed = false;
    let armTimer = null;
    const disarm = () => {
      armed = false;
      clearTimeout(armTimer);
      all.textContent = '全部归档';
      all.classList.remove('armed');
      all.disabled = false;
    };
    // 两段式确认：第一次点只"上膛"，5 秒后自动还原，第二次才真正执行
    all.addEventListener('click', async () => {
      if (!armed) {
        armed = true;
        all.textContent = `确认归档 ${list.length} 项？`;
        all.classList.add('armed');
        armTimer = setTimeout(disarm, 5000);
        return;
      }
      disarm();
      all.disabled = true;
      const res = await api.archiveAllCarried();
      all.disabled = false;
      if (res && res.ok === false) {
        all.textContent = '归档失败，请重试';
        setTimeout(disarm, 2000);
      }
    });
    body.appendChild(all);
  }

  // ---------------------------------------------------------------- 转发

  function openSettings() {
    window.Panels.settings.open();
  }

  function refreshActive() {
    if (!active) return;
    if (active === 'history') openHistory();
    else if (active === 'carried') openCarried();
  }

  window.Panels = window.Panels || {};
  window.Panels.ui = { el, header, field, mount, close };
  window.Panels.openSettings = openSettings;
  window.Panels.openHistory = openHistory;
  window.Panels.openCarried = openCarried;
  window.Panels.refreshActive = refreshActive;
  window.Panels.close = close;
})();
