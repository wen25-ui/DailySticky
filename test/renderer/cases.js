'use strict';

/*
 * 在真实 Electron 渲染进程里跑 DOM 断言，零依赖（不用 jsdom / playwright）。
 * 入口由 test/renderer/main.js 加载，返回值 { passed, failed }。
 */

(async () => {
  const results = [];
  const check = (name, ok, detail) => {
    results.push({ name, ok: Boolean(ok), detail: detail === undefined ? null : detail });
  };
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const callsOf = (name) => window.__test.calls().filter((c) => c.name === name);
  const $ = (sel) => document.querySelector(sel);

  async function waitFor(predicate, timeout = 4000) {
    const started = Date.now();
    while (Date.now() - started < timeout) {
      if (predicate()) return true;
      await sleep(30);
    }
    return false;
  }

  const ready = await waitFor(() => window.DS && window.DS.getState() !== null);
  if (!ready) {
    return { passed: 0, failed: [{ name: '渲染层启动', detail: 'window.DS 未就绪' }] };
  }
  await waitFor(() => document.querySelectorAll('#taskList .task').length > 0);

  // ---------------------------------------------------------------- 1. IME
  {
    window.__test.reset();
    const input = document.getElementById('taskInput');
    input.focus();
    input.value = '海盗线上bug回归';
    input.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
    const kd = new KeyboardEvent('keydown', {
      key: 'Enter',
      code: 'Enter',
      bubbles: true,
      cancelable: true,
    });
    Object.defineProperty(kd, 'keyCode', { value: 229 });
    Object.defineProperty(kd, 'isComposing', { value: true });
    input.dispatchEvent(kd);
    const duringComposition = callsOf('addTask').length;
    input.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }));
    await sleep(220);
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    await sleep(60);
    check('IME：组词中回车不新增任务', duringComposition === 0, { duringComposition });
    check('IME：组词结束后回车新增一次', callsOf('addTask').length === 1, {
      count: callsOf('addTask').length,
    });
    input.value = '';
  }

  // ---------------------------------------------------------------- 2. keyed 渲染
  {
    const rows = [...document.querySelectorAll('#taskList .task')];
    const second = rows[1];
    const wrap = document.getElementById('listWrap');
    wrap.scrollTop = 120;
    const scrollBefore = wrap.scrollTop;
    window.__test.pushState();
    await sleep(120);
    const stillThere = document.querySelector(`#taskList .task[data-id="${second.dataset.id}"]`);
    check('keyed：同一任务复用同一个 DOM 节点', stillThere === second, {
      same: stillThere === second,
    });
    check('keyed：状态广播后滚动位置不变', document.getElementById('listWrap').scrollTop === scrollBefore, {
      before: scrollBefore,
      after: document.getElementById('listWrap').scrollTop,
    });
    wrap.scrollTop = 0;
  }

  // ---------------------------------------------------------------- 3. 编辑保持
  {
    const row = document.querySelector('#taskList .task');
    row.querySelector('.task-title').dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
    const opened = await waitFor(() => document.querySelector('#taskList .task-title-input'));
    const input = document.querySelector('#taskList .task-title-input');
    if (opened && input) {
      input.value = '测试中';
      input.setSelectionRange(2, 2);
      window.__test.pushState();
      await sleep(120);
      const again = document.querySelector('#taskList .task-title-input');
      check('编辑态：广播后输入框仍存在', Boolean(again), { exists: Boolean(again) });
      check('编辑态：广播后输入内容不丢', again && again.value === '测试中', {
        value: again ? again.value : null,
      });
      if (again) again.blur();
      await sleep(150);
    } else {
      check('编辑态：能进入编辑', false);
    }
  }

  // ---------------------------------------------------------------- 4. 时间窗校验
  {
    const row = document.querySelector('#taskList .task');
    row.querySelector('.row-btn[title="设置时间提醒"]').click();
    const opened = await waitFor(() => document.querySelector('#taskList .slot-inline'));
    window.__test.reset();
    if (opened) {
      const box = document.querySelector('#taskList .slot-inline');
      const times = box.querySelectorAll('input[type="time"]');
      times[0].value = '09:00';
      times[1].value = '08:30';
      box.querySelector('.mini-btn').click();
      await sleep(80);
      const errorNode = document.querySelector('#taskList .slot-error');
      check('时间窗：结束早于开始时不发保存请求', callsOf('updateTask').length === 0, {
        calls: callsOf('updateTask').length,
      });
      check(
        '时间窗：页面出现"结束时间"提示',
        Boolean(errorNode) && !errorNode.hidden && errorNode.textContent.includes('结束时间'),
        { text: errorNode ? errorNode.textContent : null }
      );
      times[1].value = '10:30';
      box.querySelector('.mini-btn').click();
      await sleep(80);
      check('时间窗：合法区间会保存', callsOf('updateTask').length === 1, {
        calls: callsOf('updateTask').length,
      });
    } else {
      check('时间窗：能打开行内编辑器', false);
    }
  }

  // ---------------------------------------------------------------- 5. 数据先行
  {
    window.__test.reset();
    const row = document.querySelector('#taskList .task');
    row.querySelector('.check').click();
    const immediate = callsOf('toggleTask');
    check('数据先行：勾选后立即调用 toggleTask（早于动画结束）', immediate.length === 1, {
      count: immediate.length,
    });
    await sleep(500);
    check('数据先行：动画结束后状态一致', callsOf('toggleTask').length === 1, {
      count: callsOf('toggleTask').length,
    });
  }

  // ---------------------------------------------------------------- 6. A4 不透明度同步
  {
    window.Panels.openSettings();
    await sleep(80);
    const slider = document.querySelector('#settingsSheet input[type="range"]');
    const sliderLabel = slider && slider.parentElement.querySelector('.history-count');
    check('A4：设置面板打开且有不透明度滑杆', Boolean(slider && sliderLabel), {
      hasSlider: Boolean(slider),
    });

    if (slider && sliderLabel) {
      const before = window.__renderCount || 0;
      window.__test.pushWindowOpacity(0.7);
      await sleep(80);
      check('A4：事件把数值写进状态', window.DS.getState().window.opacity === 0.7, {
        opacity: window.DS.getState().window.opacity,
      });
      check('A4：滑杆与标签同步到 70%', slider.value === '70' && sliderLabel.textContent === '70%', {
        value: slider.value,
        label: sliderLabel.textContent,
      });
      check('A4：同步过程不触发 render()', (window.__renderCount || 0) === before, {
        before,
        after: window.__renderCount || 0,
      });
    }

    window.Panels.close();
    window.Panels.openSettings();
    await sleep(80);
    const reopened = document.querySelector('#settingsSheet input[type="range"]');
    check('A4：关掉再打开滑杆仍是 70', Boolean(reopened) && reopened.value === '70', {
      value: reopened ? reopened.value : null,
    });

    window.Panels.close();
    let threw = false;
    try {
      window.__test.pushWindowOpacity(0.8);
    } catch (err) {
      threw = true;
    }
    await sleep(50);
    check(
      'A4：面板关闭后事件不报错且状态仍更新',
      !threw && window.DS.getState().window.opacity === 0.8,
      { threw, opacity: window.DS.getState().window.opacity }
    );
  }

  const failed = results.filter((r) => !r.ok);
  return { passed: results.length - failed.length, failed };
})();
