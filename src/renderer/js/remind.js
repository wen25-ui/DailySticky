'use strict';

(function () {
  const api = window.ds;
  const $ = (id) => document.getElementById(id);
  const els = {
    dot: $('dot'),
    label: $('label'),
    time: $('time'),
    title: $('title'),
    sub: $('sub'),
    actions: $('actions'),
    keyHint: $('keyHint'),
  };

  let mode = 'task';

  function button(label, className, onClick) {
    const node = document.createElement('button');
    if (className) node.className = className;
    node.textContent = label;
    node.addEventListener('click', onClick);
    return node;
  }

  function nowText() {
    return new Date().toTimeString().slice(0, 5);
  }

  function renderTask(payload) {
    mode = 'task';
    els.dot.className = 'toast-dot';
    els.label.textContent = '任务提醒';
    els.time.textContent = nowText();
    els.title.textContent = payload.title || '';
    els.sub.textContent = payload.slot ? `时间窗 ${payload.slot}` : '';
    els.keyHint.textContent = 'Enter 完成 · S 稍后 · Esc 关闭';
    els.actions.innerHTML = '';
    els.actions.append(
      button('完成', 'primary', () => api.remindAction('done')),
      button('稍后 5 分钟', '', () => api.remindAction('snooze')),
      button('关闭', 'ghost', () => api.remindAction('close'))
    );
  }

  function renderMissed(payload) {
    mode = 'missed';
    els.dot.className = 'toast-dot warn';
    els.label.textContent = '错过的提醒';
    els.time.textContent = '';
    els.title.textContent = `你错过了 ${payload.count} 项提醒`;
    els.sub.textContent = (payload.items || [])
      .map((item) => item.title)
      .slice(0, 3)
      .join(' · ');
    els.keyHint.textContent = 'Enter 打开便签 · Esc 知道了';
    els.actions.innerHTML = '';
    els.actions.append(
      button('打开便签', 'primary', () => api.remindAction('openMain')),
      button('知道了', 'ghost', () => api.remindAction('missedAck'))
    );
  }

  api.onRemind((payload) => {
    if (payload && payload.mode === 'missed') renderMissed(payload);
    else if (payload) renderTask(payload);
  });

  // click anywhere on the card brings the note forward
  document.addEventListener('dblclick', () => api.remindAction('openMain'));

  // 提醒窗用 showInactive() 弹出，不抢焦点；用户点一下窗口后键盘才生效。
  // 三个键都 preventDefault()，避免"按钮已聚焦 + Enter"触发两次。
  document.addEventListener('keydown', (event) => {
    if (event.isComposing) return;
    const key = event.key;
    if (key === 'Escape') {
      event.preventDefault();
      api.remindAction(mode === 'task' ? 'close' : 'missedAck');
      return;
    }
    if (key === 'Enter' || key === ' ' || key === 'Spacebar') {
      event.preventDefault();
      api.remindAction(mode === 'task' ? 'done' : 'openMain');
      return;
    }
    if ((key === 's' || key === 'S') && mode === 'task') {
      event.preventDefault();
      api.remindAction('snooze');
    }
  });
})();
