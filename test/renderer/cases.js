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

  // ---------------------------------------------------------------- 7. P5 任务备注
  {
    window.DS.tasks.hideUndo();
    await sleep(50);
    const noteRow = (id) => document.querySelector(`#taskList .task[data-id="${id}"]`);

    // 有备注的行：按钮常显，点开出现 textarea 并聚焦
    const row1 = noteRow(1);
    const btn1 = row1 ? row1.querySelector('.note-btn') : null;
    check('P5：有备注的行带 has-note', Boolean(row1 && row1.classList.contains('has-note')), {
      hasNote: row1 ? row1.classList.contains('has-note') : null,
    });
    check(
      'P5：有备注时按钮非 hover 也常显（opacity .55）',
      Boolean(btn1) && getComputedStyle(btn1).opacity === '0.55',
      { opacity: btn1 ? getComputedStyle(btn1).opacity : null }
    );
    if (btn1) btn1.click();
    await waitFor(() => document.querySelector('#taskList .note-inline textarea'));
    await sleep(80);
    let area = document.querySelector('#taskList .note-inline textarea');
    check(
      'P5：点开出现 textarea，值等于备注',
      Boolean(area) && area.value === '带上去年的数据\n找组长要模板',
      { value: area ? area.value : null }
    );
    check('P5：打开后 textarea 自动聚焦', document.activeElement === area, {
      active: document.activeElement ? document.activeElement.tagName : null,
    });

    // 展开时不渲染备注按钮
    check(
      'P5：展开时该行不渲染备注按钮',
      Boolean(noteRow(1)) && !noteRow(1).querySelector('.note-btn'),
      { hasButton: Boolean(noteRow(1) && noteRow(1).querySelector('.note-btn')) }
    );
    check('P5：展开备注时该行禁止拖拽', Boolean(noteRow(1)) && noteRow(1).draggable === false, {
      draggable: noteRow(1) ? noteRow(1).draggable : null,
    });

    // 广播不冲掉展开中的输入
    const beforePush = area ? area.value : '';
    window.__test.pushState();
    await sleep(120);
    const still = document.querySelector('#taskList .note-inline textarea');
    check(
      'P5：广播后 textarea 仍在且内容不丢',
      Boolean(still) && still === area && still.value === beforePush,
      { same: still === area, value: still ? still.value : null }
    );

    // 跨天 rollover 会改 carriedDays 导致该行重建；草稿与焦点必须保住
    if (area) {
      const carried = (window.__test.state().tasks.find((t) => t.id === '1') || {})
        .carriedDays || 0;
      window.__test.patchTask('1', { carriedDays: carried + 1 });
      window.__test.pushState();
      await sleep(150);
      const rebuilt = document.querySelector('#taskList .note-inline textarea');
      check(
        'P5：行因跨天字段重建时草稿不丢',
        Boolean(rebuilt) && rebuilt.value === beforePush,
        { value: rebuilt ? rebuilt.value : null }
      );
      area = rebuilt;
      await sleep(80);
      check('P5：重建后焦点回到 textarea', document.activeElement === area, {
        active: document.activeElement ? document.activeElement.tagName : null,
      });
    }

    // blur 保存：只发一次 updateTask，note 正确；收起后按钮回来
    if (area) {
      window.__test.reset();
      area.value = '改过的备注';
      area.dispatchEvent(new Event('input', { bubbles: true }));
      // 测试窗口是 show:false，HTMLElement.blur() 不一定派发 blur 事件，直接派发等价事件
      area.dispatchEvent(new FocusEvent('blur'));
      await sleep(150);
      const saveCalls = callsOf('updateTask');
      check(
        'P5：blur 保存一次且只传 note',
        saveCalls.length === 1 &&
          saveCalls[0].args[1] &&
          saveCalls[0].args[1].note === '改过的备注',
        { calls: saveCalls.length, patch: saveCalls[0] ? saveCalls[0].args[1] : null }
      );
      check(
        'P5：保存收起后备注按钮重新出现',
        Boolean(noteRow(1) && noteRow(1).querySelector('.note-btn')),
        { hasButton: Boolean(noteRow(1) && noteRow(1).querySelector('.note-btn')) }
      );
    }

    // Esc 放弃修改：不写盘、收起
    const row2 = noteRow(2);
    if (row2) row2.querySelector('.note-btn').click();
    await waitFor(() => document.querySelector('#taskList .note-inline textarea'));
    await sleep(80);
    const area2 = document.querySelector('#taskList .note-inline textarea');
    if (area2) {
      window.__test.reset();
      area2.value = '不该保存的内容';
      area2.dispatchEvent(new Event('input', { bubbles: true }));
      area2.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
      );
      await sleep(120);
      check(
        'P5：Esc 放弃修改且不写盘',
        callsOf('updateTask').length === 0 &&
          !document.querySelector('#taskList .note-inline'),
        { calls: callsOf('updateTask').length }
      );
      check(
        'P5：Esc 收起后按钮重新出现',
        Boolean(noteRow(2) && noteRow(2).querySelector('.note-btn')),
        { hasButton: Boolean(noteRow(2) && noteRow(2).querySelector('.note-btn')) }
      );
    }

    // 记录页：只给带备注的条目按钮，点开是纯文本
    window.Panels.openHistory();
    await sleep(150);
    const historyRow = document.querySelector('#historySheet .history-row');
    if (historyRow) {
      historyRow.click();
      await waitFor(() => document.querySelectorAll('#historySheet .history-line').length > 0);
      const noteBtns = document.querySelectorAll('#historySheet .history-note-btn');
      check('P5：记录页只有带备注的条目出现按钮', noteBtns.length === 1, {
        count: noteBtns.length,
      });
      if (noteBtns.length === 1) {
        noteBtns[0].click();
        await sleep(60);
        const block = document.querySelector('#historySheet .history-note');
        check(
          'P5：记录页备注可展开且文本正确',
          Boolean(block) &&
            !block.hidden &&
            block.textContent === '历史备注第一行\n历史备注第二行',
          { text: block ? block.textContent : null, hidden: block ? block.hidden : null }
        );
      } else {
        check('P5：记录页备注可展开且文本正确', false);
      }
    } else {
      check('P5：记录页能展开日期', false);
    }
    window.Panels.close();

    // 原本没有备注的任务写入备注 → 收起后按钮转常显（守 sig 的 note 项）
    const row2b = noteRow(2);
    if (row2b) row2b.querySelector('.note-btn').click();
    await waitFor(() => document.querySelector('#taskList .note-inline textarea'));
    await sleep(80);
    const area3 = document.querySelector('#taskList .note-inline textarea');
    if (area3) {
      window.__test.reset();
      area3.value = '新加的备注';
      area3.dispatchEvent(new Event('input', { bubbles: true }));
      area3.dispatchEvent(new FocusEvent('blur'));
      await sleep(150);
      const rowAfter = noteRow(2);
      const btnAfter = rowAfter ? rowAfter.querySelector('.note-btn') : null;
      check(
        'P5：保存后备注按钮转为常显',
        Boolean(rowAfter && rowAfter.classList.contains('has-note')) &&
          Boolean(btnAfter) &&
          getComputedStyle(btnAfter).opacity === '0.55',
        {
          hasNote: rowAfter ? rowAfter.classList.contains('has-note') : null,
          opacity: btnAfter ? getComputedStyle(btnAfter).opacity : null,
        }
      );
    } else {
      check('P5：保存后备注按钮转为常显', false);
    }
  }

  const failed = results.filter((r) => !r.ok);
  return { passed: results.length - failed.length, failed };
})();
