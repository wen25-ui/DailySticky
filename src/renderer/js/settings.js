'use strict';

/*
 * settings.js — 设置面板的全部内容（从 panels.js 整段搬出）。
 * 只通过 window.Panels.ui 取外壳工具，通过 window.DS.api 发指令。
 */

(function () {
  const api = window.ds;

  function el(tag, className, text) {
    return window.Panels.ui.el(tag, className, text);
  }

  let teardownCurrent = null;
  const panel = { open, onOpacity: null, teardown: null };

  function open() {
    // 面板可能因状态广播被重建：先退订上一次的监听与定时器，避免累积
    if (teardownCurrent) teardownCurrent();

    const ui = window.Panels.ui;
    const { sheet, body } = ui.mount('settings', '设置');
    const state = window.DS.getState();
    const s = state.settings;

    let disposed = false;
    let flashTimer = null;
    let opacityInput = null;
    let pctNode = null;

    /** 事件只同步数值：不重建面板、不回写 IPC */
    const applyOpacity = (value) => {
      if (disposed || !opacityInput || !pctNode || sheet.hidden) return;
      if (typeof value !== 'number' || !Number.isFinite(value)) return;
      const pct = Math.round(Math.min(1, Math.max(0.6, value)) * 100);
      opacityInput.value = String(pct);
      pctNode.textContent = `${pct}%`;
    };

    const unsubscribe = api.onWindowOpacity((payload) => {
      applyOpacity(payload && payload.opacity);
    });

    const teardown = () => {
      if (disposed) return;
      disposed = true;
      if (typeof unsubscribe === 'function') unsubscribe();
      clearTimeout(flashTimer);
      flashTimer = null;
      if (teardownCurrent === teardown) teardownCurrent = null;
      if (panel.onOpacity === applyOpacity) panel.onOpacity = null;
      if (panel.teardown === teardown) panel.teardown = null;
    };

    teardownCurrent = teardown;
    panel.onOpacity = applyOpacity;
    panel.teardown = teardown;

    const status = el('div', 'hint');
    status.hidden = true;
    body.appendChild(status);

    function flash(message, isError) {
      status.hidden = !message;
      status.textContent = message || '';
      status.className = isError ? 'hint warn' : 'hint';
      clearTimeout(flashTimer);
      if (message) {
        flashTimer = setTimeout(() => {
          if (status.textContent === message) status.hidden = true;
        }, 4000);
      }
    }

    function save(patch) {
      api.updateSettings(patch).then((res) => {
        if (res && res.ok === false) flash(res.error, true);
      });
    }

    // ---- 提醒
    body.appendChild(el('div', 'group-title', '提醒'));

    const hotkeyInput = el('input');
    hotkeyInput.type = 'text';
    hotkeyInput.value = s.hotkey;
    hotkeyInput.spellcheck = false;
    hotkeyInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') hotkeyInput.blur();
    });
    hotkeyInput.addEventListener('blur', () => {
      const value = hotkeyInput.value.trim();
      if (value && value !== s.hotkey) save({ hotkey: value });
    });
    body.appendChild(ui.field('全局热键', '例如 Alt+Q、Ctrl+Shift+D', hotkeyInput));

    const dndToggle = el('input');
    dndToggle.type = 'checkbox';
    dndToggle.checked = s.dnd.enabled;
    const dndStart = el('input');
    dndStart.type = 'time';
    dndStart.value = s.dnd.start;
    const dndEnd = el('input');
    dndEnd.type = 'time';
    dndEnd.value = s.dnd.end;
    const syncDnd = () =>
      save({
        dnd: { enabled: dndToggle.checked, start: dndStart.value, end: dndEnd.value },
      });
    dndToggle.addEventListener('change', syncDnd);
    dndStart.addEventListener('change', syncDnd);
    dndEnd.addEventListener('change', syncDnd);
    body.appendChild(
      ui.field('免打扰时段', '该时段内到点不弹窗', dndToggle, dndStart, dndEnd)
    );

    const repeat = el('select');
    [
      [0, '不重复'],
      [5, '每 5 分钟'],
      [10, '每 10 分钟'],
      [15, '每 15 分钟'],
      [30, '每 30 分钟'],
    ].forEach(([value, label]) => {
      const option = el('option', null, label);
      option.value = String(value);
      repeat.appendChild(option);
    });
    repeat.value = String(s.repeatIntervalMin || 0);
    repeat.addEventListener('change', () =>
      save({ repeatIntervalMin: Number(repeat.value) })
    );
    body.appendChild(ui.field('时间窗内重复提醒', '任务未完成时再次提醒', repeat));

    const limit = el('input');
    limit.type = 'number';
    limit.min = '1';
    limit.max = '10';
    limit.value = String(s.repeatLimit || 3);
    limit.addEventListener('change', () =>
      save({ repeatLimit: Math.min(10, Math.max(1, Number(limit.value) || 3)) })
    );
    body.appendChild(ui.field('重复次数上限', null, limit));

    const sound = el('input');
    sound.type = 'checkbox';
    sound.checked = s.sound !== false;
    sound.addEventListener('change', () => save({ sound: sound.checked }));
    body.appendChild(ui.field('提示音', null, sound));

    // ---- 窗口
    body.appendChild(el('div', 'group-title', '窗口'));

    const autoStart = el('input');
    autoStart.type = 'checkbox';
    autoStart.checked = Boolean(s.autoStart);
    autoStart.addEventListener('change', () => save({ autoStart: autoStart.checked }));
    body.appendChild(ui.field('开机自启', '登录后自动在托盘运行', autoStart));

    const dim = el('input');
    dim.type = 'checkbox';
    dim.checked = s.dimOnBlur !== false;
    dim.addEventListener('change', () => save({ dimOnBlur: dim.checked }));
    body.appendChild(ui.field('失焦时半透明', null, dim));

    const pin = el('input');
    pin.type = 'checkbox';
    pin.checked = Boolean(state.window.alwaysOnTop);
    pin.addEventListener('change', () => {
      const want = pin.checked;
      if (want !== state.window.alwaysOnTop) api.windowAction('pin');
    });
    body.appendChild(ui.field('窗口置顶', null, pin));

    const opacity = el('input');
    opacity.type = 'range';
    opacity.min = '60';
    opacity.max = '100';
    opacity.step = '5';
    opacity.style.width = '96px';
    const startPct = Math.round((state.window.opacity ?? 1) * 100);
    opacity.value = String(startPct);
    const pctLabel = el('span', 'history-count', `${startPct}%`);
    opacityInput = opacity;
    pctNode = pctLabel;
    opacity.addEventListener('input', () => {
      const pct = Number(opacity.value);
      pctLabel.textContent = `${pct}%`;
      api.windowAction('opacity', pct / 100);
    });
    body.appendChild(ui.field('不透明度', '拖动调整窗口透明程度', opacity, pctLabel));

    const shortcutBtn = el('button', 'mini-btn', '创建');
    shortcutBtn.addEventListener('click', () => {
      api.appAction('createShortcut').then((res) => {
        if (res && res.ok === false) flash(res.error, true);
        else flash('已在桌面创建快捷方式', false);
      });
    });
    body.appendChild(ui.field('桌面快捷方式', '从桌面直接打开', shortcutBtn));

    // ---- 数据
    body.appendChild(el('div', 'group-title', '数据'));

    const openDir = el('button', 'mini-btn', '打开');
    openDir.addEventListener('click', () => api.appAction('openDataDir'));
    const dirRow = ui.field('数据目录', state.dataDir, openDir);
    const dirSmall = dirRow.querySelector('small');
    if (dirSmall) dirSmall.style.wordBreak = 'break-all';
    body.appendChild(dirRow);

    const exportBtn = el('button', 'mini-btn', '导出');
    exportBtn.addEventListener('click', () => {
      api.appAction('exportJson').then((res) => {
        if (res && res.ok === false) flash(res.error, true);
      });
    });
    const importBtn = el('button', 'mini-btn', '导入');
    importBtn.addEventListener('click', () => {
      api.appAction('importJson').then((res) => {
        if (res && res.ok === false) flash(res.error, true);
        else flash('导入完成', false);
      });
    });
    body.appendChild(ui.field('备份与恢复', '导出 JSON 后可换机导入', exportBtn, importBtn));

    // ---- 暂停
    body.appendChild(el('div', 'group-title', '暂停提醒'));
    const pause30 = el('button', 'mini-btn', '30 分钟');
    pause30.addEventListener('click', () => api.appAction('pause30'));
    const pauseToday = el('button', 'mini-btn', '到今天结束');
    pauseToday.addEventListener('click', () => api.appAction('pauseToday'));
    const resume = el('button', 'mini-btn', '恢复');
    resume.addEventListener('click', () => api.appAction('resumeAlerts'));
    body.appendChild(ui.field('临时静音', '任务仍会正常计时', pause30, pauseToday, resume));

    body.appendChild(
      el('div', 'hint', `DailySticky ${state.version} · 数据仅保存在本机`)
    );
  }

  window.Panels = window.Panels || {};
  window.Panels.settings = panel;
})();
