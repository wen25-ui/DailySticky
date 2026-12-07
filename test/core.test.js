'use strict';

/**
 * Logic-level tests for the parts that do not need an Electron runtime:
 * persistence, scheduling decisions, and the midnight rollover.
 * Run with: node test/core.test.js
 */

const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
  Store,
  normalizeSlot,
  normalizeTask,
  normalizeHistory,
  historyToCsv,
  historyToMarkdown,
} = require('../src/main/store');
const { planTick, applyTickPlan, slotBounds, isInDnd, parseHM } = require('../src/main/scheduler');
const {
  applyRollover,
  shiftDate,
  archiveCarriedTasks,
  countUnreviewedCarried,
} = require('../src/main/rollover');

let passed = 0;
function test(name, fn) {
  try {
    fn();
    passed += 1;
    console.log(`  ok  ${name}`);
  } catch (err) {
    console.error(`FAIL  ${name}`);
    console.error(err);
    process.exitCode = 1;
  }
}

function makeTask(overrides = {}) {
  return Object.assign(
    {
      id: Math.random().toString(36).slice(2),
      title: 'task',
      done: false,
      order: 1,
      createdAt: new Date().toISOString(),
      doneAt: null,
      slot: null,
      remind: { count: 0, lastAt: null, snoozeUntil: null, attemptDate: null },
      carriedDays: 0,
      carriedReviewed: false,
    },
    overrides
  );
}

function makeData(tasks, settings = {}) {
  return {
    version: 1,
    // 与 at() 的固定日期保持一致，测试结果不能随真实运行日期漂移
    lastArchivedDate: '2026-12-04',
    lastTickAt: Date.now(),
    window: {},
    settings: Object.assign(
      {
        hotkey: 'Alt+Q',
        autoStart: true,
        dnd: { enabled: false, start: '22:00', end: '08:00' },
        repeatIntervalMin: 0,
        repeatLimit: 3,
        sound: true,
        dimOnBlur: true,
        pausedUntil: null,
      },
      settings
    ),
    tasks,
    history: [],
  };
}

const at = (h, m, day = 4) => new Date(2026, 11, day, h, m, 0, 0);

// ---------------------------------------------------------------- parsing

test('parseHM accepts valid and rejects invalid values', () => {
  assert.strictEqual(parseHM('09:30'), 570);
  assert.strictEqual(parseHM('23:59'), 1439);
  assert.strictEqual(parseHM('24:00'), null);
  assert.strictEqual(parseHM('9:5'), null);
  assert.strictEqual(parseHM('abc'), null);
  assert.strictEqual(parseHM(null), null);
});

// ---------------------------------------------------------------- bounds

test('slotBounds respects start/end within a day', () => {
  const b = slotBounds({ start: '09:00', end: '10:00' }, at(9, 30));
  assert.strictEqual(b.start.getHours(), 9);
  assert.strictEqual(b.end.getHours(), 10);
  assert.strictEqual(b.point, false);
});

test('slotBounds treats end <= start as a point reminder (no cross-day)', () => {
  const b = slotBounds({ start: '09:00', end: '08:30' }, at(9, 0));
  assert.strictEqual(b.point, true);
  assert.strictEqual(b.end.getTime() - b.start.getTime(), 10 * 60 * 1000);
});

test('normalizeSlot clears an end that is not after the start', () => {
  assert.deepStrictEqual(normalizeSlot({ start: '09:00', end: '08:30' }), {
    start: '09:00',
    end: null,
  });
  assert.deepStrictEqual(normalizeSlot({ start: '09:00', end: '10:00' }), {
    start: '09:00',
    end: '10:00',
  });
});

test('slotBounds gives point reminders a 10 minute window', () => {
  const b = slotBounds({ start: '14:00' }, at(14, 0));
  assert.strictEqual(b.point, true);
  assert.strictEqual(b.end.getTime() - b.start.getTime(), 10 * 60 * 1000);
});

// ---------------------------------------------------------------- dnd

test('isInDnd handles overnight ranges', () => {
  const dnd = { enabled: true, start: '22:00', end: '08:00' };
  assert.strictEqual(isInDnd({ dnd }, at(23, 0)), true);
  assert.strictEqual(isInDnd({ dnd }, at(7, 0)), true);
  assert.strictEqual(isInDnd({ dnd }, at(12, 0)), false);
  assert.strictEqual(isInDnd({ dnd: { ...dnd, enabled: false } }, at(23, 0)), false);
});

test('isInDnd handles same-day ranges', () => {
  const dnd = { enabled: true, start: '12:00', end: '13:30' };
  assert.strictEqual(isInDnd({ dnd }, at(12, 30)), true);
  assert.strictEqual(isInDnd({ dnd }, at(13, 30)), false);
});

// ---------------------------------------------------------------- planning

test('fires once when the window opens', () => {
  const task = makeTask({ slot: { start: '09:00', end: '10:00' } });
  const plan = planTick(makeData([task]), at(9, 0));
  assert.strictEqual(plan.due.length, 1);
  assert.strictEqual(plan.due[0].kind, 'fire');
});

test('does not fire before the window opens', () => {
  const task = makeTask({ slot: { start: '09:00', end: '10:00' } });
  const plan = planTick(makeData([task]), at(8, 59));
  assert.strictEqual(plan.due.length, 0);
});

test('does not fire twice when repeats are disabled', () => {
  const task = makeTask({
    slot: { start: '09:00', end: '10:00' },
    remind: { count: 1, lastAt: at(9, 0).toISOString(), snoozeUntil: null, attemptDate: null },
  });
  const plan = planTick(makeData([task]), at(9, 20));
  assert.strictEqual(plan.due.length, 0);
});

test('repeats after the configured interval', () => {
  const task = makeTask({
    slot: { start: '09:00', end: '10:00' },
    remind: { count: 1, lastAt: at(9, 0).toISOString(), snoozeUntil: null, attemptDate: null },
  });
  const settings = { repeatIntervalMin: 15, repeatLimit: 3 };
  assert.strictEqual(planTick(makeData([task], settings), at(9, 10)).due.length, 0);
  assert.strictEqual(planTick(makeData([task], settings), at(9, 16)).due.length, 1);
});

test('stops at the repeat limit', () => {
  const task = makeTask({
    slot: { start: '09:00', end: '10:00' },
    remind: { count: 3, lastAt: at(9, 0).toISOString(), snoozeUntil: null, attemptDate: null },
  });
  const plan = planTick(makeData([task], { repeatIntervalMin: 5, repeatLimit: 3 }), at(9, 30));
  assert.strictEqual(plan.due.length, 0);
});

test('snooze postpones and then fires', () => {
  const task = makeTask({
    slot: { start: '09:00', end: '10:00' },
    remind: {
      count: 1,
      lastAt: at(9, 0).toISOString(),
      snoozeUntil: at(9, 10).toISOString(),
      attemptDate: null,
    },
  });
  assert.strictEqual(planTick(makeData([task]), at(9, 5)).due.length, 0);
  assert.strictEqual(planTick(makeData([task]), at(9, 10)).due.length, 1);
});

test('dnd suppresses instead of firing', () => {
  const task = makeTask({ slot: { start: '23:00', end: '23:30' } });
  const plan = planTick(
    makeData([task], { dnd: { enabled: true, start: '22:00', end: '08:00' } }),
    at(23, 5)
  );
  assert.strictEqual(plan.due.length, 1);
  assert.strictEqual(plan.due[0].kind, 'suppress');
});

test('global pause suppresses', () => {
  const task = makeTask({ slot: { start: '12:00', end: '13:00' } });
  const plan = planTick(
    makeData([task], { pausedUntil: at(14, 0).toISOString() }),
    at(12, 30)
  );
  assert.strictEqual(plan.due[0].kind, 'suppress');
});

test('a 23:00–01:00 slot is a point reminder and never fires after midnight', () => {
  const task = makeTask({ slot: { start: '23:00', end: '01:00' } });
  const inside = planTick(makeData([task]), at(23, 5, 4));
  assert.strictEqual(inside.due.length, 1);
  const afterMidnight = planTick(makeData([task]), at(0, 30, 5));
  assert.strictEqual(afterMidnight.due.length, 0);
});

test('reports a missed window that was never attempted', () => {
  const task = makeTask({ slot: { start: '09:00', end: '10:00' } });
  const plan = planTick(makeData([task]), at(11, 0));
  assert.strictEqual(plan.missed.length, 1);
});

test('does not re-report a missed window on the same day', () => {
  const task = makeTask({
    slot: { start: '09:00', end: '10:00' },
    remind: { count: 0, lastAt: null, snoozeUntil: null, attemptDate: '2026-12-04' },
  });
  const plan = planTick(makeData([task]), at(11, 0));
  assert.strictEqual(plan.missed.length, 0);
});

test('completed tasks are ignored', () => {
  const task = makeTask({ done: true, slot: { start: '09:00', end: '10:00' } });
  const plan = planTick(makeData([task]), at(9, 5));
  assert.strictEqual(plan.due.length, 0);
  assert.strictEqual(plan.missed.length, 0);
});

// ---------------------------------------------------------------- A2 免打扰作废

function dndSettings(overrides = {}) {
  return Object.assign(
    { dnd: { enabled: true, start: '22:00', end: '08:00' } },
    overrides
  );
}

test('A2: 免打扰内到点作废本次提醒（void === true）', () => {
  const task = makeTask({ slot: { start: '07:00', end: '09:00' } });
  const data = makeData([task], dndSettings());
  const plan = planTick(data, at(7, 10));
  assert.strictEqual(plan.due.length, 1);
  assert.strictEqual(plan.due[0].kind, 'suppress');
  assert.strictEqual(plan.due[0].reason, 'dnd');
  assert.strictEqual(plan.due[0].void, true);

  const applied = applyTickPlan(data, plan, at(7, 10));
  assert.strictEqual(applied.changed, true);
  assert.deepStrictEqual(applied.fire, []);
  assert.strictEqual(task.remind.voidedDate, '2026-12-04');
  assert.strictEqual(task.remind.attemptDate, '2026-12-04');
});

test('A2: 免打扰结束后不补弹', () => {
  const task = makeTask({ slot: { start: '07:00', end: '09:00' } });
  const data = makeData([task], dndSettings());
  applyTickPlan(data, planTick(data, at(7, 10)), at(7, 10));

  const plan = planTick(data, at(8, 30));
  assert.deepStrictEqual(plan.due, []);
  assert.deepStrictEqual(plan.missed, []);
  // 作废后同一天再 tick 也不产出 suppress（不再每秒触发）
  assert.deepStrictEqual(planTick(data, at(7, 11)).due, []);
});

test('A2: 已作废的提醒不进入"错过"汇总', () => {
  const task = makeTask({ slot: { start: '07:00', end: '09:00' } });
  const data = makeData([task], dndSettings());
  applyTickPlan(data, planTick(data, at(7, 10)), at(7, 10));

  const plan = planTick(data, at(9, 30));
  assert.deepStrictEqual(plan.missed, []);
  assert.deepStrictEqual(applyTickPlan(data, plan, at(9, 30)).missed, []);
});

test('A2: 暂停只静音不作废，恢复后窗口内仍弹', () => {
  const task = makeTask({ slot: { start: '12:00', end: '13:00' } });
  const data = makeData([task], { pausedUntil: at(12, 40).toISOString() });
  const plan = planTick(data, at(12, 30));
  assert.strictEqual(plan.due.length, 1);
  assert.strictEqual(plan.due[0].kind, 'suppress');
  assert.strictEqual(plan.due[0].reason, 'paused');
  assert.strictEqual(plan.due[0].void, false);

  const suppressed = applyTickPlan(data, plan, at(12, 30));
  assert.strictEqual(suppressed.changed, false);
  assert.strictEqual(task.remind.attemptDate, null);
  assert.strictEqual(task.remind.voidedDate, undefined);

  data.settings.pausedUntil = null;
  const resumed = planTick(data, at(12, 41));
  assert.strictEqual(resumed.due.length, 1);
  assert.strictEqual(resumed.due[0].kind, 'fire');
  const applied = applyTickPlan(data, resumed, at(12, 41));
  assert.deepStrictEqual(applied.fire, [task.id]);
  assert.strictEqual(task.remind.count, 1);
});

test('A2: 暂停期间窗口已结束的提醒进入"错过"汇总', () => {
  const task = makeTask({ slot: { start: '12:00', end: '13:00' } });
  const data = makeData([task], { pausedUntil: at(14, 0).toISOString() });
  const plan = planTick(data, at(13, 30));
  assert.deepStrictEqual(plan.due, []);
  assert.strictEqual(plan.missed.length, 1);

  const applied = applyTickPlan(data, plan, at(13, 30));
  assert.deepStrictEqual(applied.missed, [task.id]);
  assert.strictEqual(task.remind.attemptDate, '2026-12-04');
});

test('A2: 作废逻辑不影响重复提醒次数上限', () => {
  const task = makeTask({ slot: { start: '14:00', end: '15:00' } });
  const data = makeData([task], dndSettings({ repeatIntervalMin: 5, repeatLimit: 3 }));
  let fires = 0;
  for (const now of [at(14, 0), at(14, 6), at(14, 12), at(14, 20)]) {
    fires += applyTickPlan(data, planTick(data, now), now).fire.length;
  }
  assert.strictEqual(fires, 3);
  assert.strictEqual(task.remind.count, 3);
});

test('A2: 旧数据 remind 缺 voidedDate 时 normalize 补 null', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ds-voided-'));
  fs.writeFileSync(
    path.join(dir, 'data.json'),
    JSON.stringify({ tasks: [{ title: 'old', remind: { count: 1, lastAt: null } }] }),
    'utf8'
  );
  const store = new Store(dir);
  store.load();
  assert.strictEqual(store.data.tasks[0].remind.voidedDate, null);
  fs.rmSync(dir, { recursive: true, force: true });
});

// ---------------------------------------------------------------- rollover

test('rollover archives finished work and carries the rest', () => {
  const data = makeData([
    makeTask({ title: 'done-a', done: true, doneAt: at(9, 0, 3).toISOString() }),
    makeTask({ title: 'done-b', done: true, doneAt: at(10, 0, 3).toISOString() }),
    makeTask({ title: 'open-a' }),
  ]);
  data.lastArchivedDate = '2026-12-03';

  const result = applyRollover(data, at(0, 5, 4));
  assert.strictEqual(result.changed, true);
  assert.strictEqual(result.archived, 2);
  assert.strictEqual(result.carried, 1);
  assert.strictEqual(data.tasks.length, 1);
  assert.strictEqual(data.tasks[0].title, 'open-a');
  assert.strictEqual(data.tasks[0].carriedDays, 1);
  assert.strictEqual(data.history.length, 1);
  assert.strictEqual(data.history[0].date, '2026-12-03');
  assert.strictEqual(data.history[0].done, 2);
  assert.strictEqual(data.history[0].total, 3);
  assert.strictEqual(data.lastArchivedDate, '2026-12-04');
});

test('rollover resets reminder state on carried tasks', () => {
  const data = makeData([
    makeTask({
      title: 'open',
      remind: { count: 2, lastAt: at(9, 0, 3).toISOString(), snoozeUntil: null, attemptDate: '2026-12-03' },
    }),
  ]);
  data.lastArchivedDate = '2026-12-03';
  applyRollover(data, at(0, 5, 4));
  assert.strictEqual(data.tasks[0].remind.count, 0);
  assert.strictEqual(data.tasks[0].remind.lastAt, null);
});

test('rollover is a no-op within the same day', () => {
  const data = makeData([makeTask({ title: 'x' })]);
  const result = applyRollover(data, at(12, 0, 4));
  assert.strictEqual(result.changed, false);
});

// ---------------------------------------------------------------- A1 归档日期

test('A1: shiftDate 只做本地日历运算', () => {
  assert.strictEqual(shiftDate('2026-12-04', -1), '2026-12-03');
  assert.strictEqual(shiftDate('2026-03-01', -1), '2026-02-28');
  assert.strictEqual(shiftDate('2026-01-01', -1), '2025-12-31');
  assert.strictEqual(shiftDate('bad-value', -1), null);
});

test('A1: 归档按 carriedFrom 写回来源日期，且不清零已有完成数', () => {
  const data = makeData([makeTask({ title: 'open' })]);
  data.lastArchivedDate = '2026-12-03';
  data.history.push({
    date: '2026-12-03',
    total: 1,
    done: 1,
    items: [{ title: 'done', doneAt: at(9, 0, 3).toISOString(), archived: false }],
  });

  applyRollover(data, at(0, 5, 4));
  assert.strictEqual(data.tasks[0].carriedFrom, '2026-12-03');

  const result = archiveCarriedTasks(data, data.tasks, '2026-12-04');
  assert.deepStrictEqual(result, { dates: ['2026-12-03'], archived: 1 });

  const entry = data.history.find((h) => h.date === '2026-12-03');
  assert.strictEqual(entry.done, 1);
  assert.strictEqual(entry.total, 2);
  assert.strictEqual(entry.items.filter((i) => i.archived).length, 1);
  // 不在"今天"新建 done === 0 的空记录
  assert.strictEqual(data.history.filter((h) => h.date === '2026-12-04').length, 0);
});

test('A1: 批量归档跨来源日期时分组生成多条记录', () => {
  const data = makeData([]);
  const tasks = [
    makeTask({ title: 'a', carriedDays: 2, carriedFrom: '2026-12-02' }),
    makeTask({ title: 'b', carriedDays: 1, carriedFrom: '2026-12-03' }),
  ];
  const result = archiveCarriedTasks(data, tasks, '2026-12-04');
  assert.deepStrictEqual(result, { dates: ['2026-12-02', '2026-12-03'], archived: 2 });
  assert.strictEqual(data.history.length, 2);
  // history 始终按日期倒序
  assert.deepStrictEqual(
    data.history.map((h) => h.date),
    ['2026-12-03', '2026-12-02']
  );
  assert.strictEqual(data.history[0].total, 1);
});

test('A1: 旧任务没有 carriedFrom 时归档到"今天减 1 天"', () => {
  const data = makeData([]);
  const result = archiveCarriedTasks(data, [makeTask({ title: 'old' })], '2026-12-04');
  assert.deepStrictEqual(result, { dates: ['2026-12-03'], archived: 1 });
  assert.strictEqual(data.history[0].date, '2026-12-03');
});

test('A1: carriedFrom 晚于今天时按脏数据清洗到昨天', () => {
  const data = makeData([]);
  const result = archiveCarriedTasks(
    data,
    [makeTask({ title: 'future', carriedFrom: '2026-12-09' })],
    '2026-12-04'
  );
  assert.deepStrictEqual(result, { dates: ['2026-12-03'], archived: 1 });
});

test('A1: 旧 data.json 缺 carriedFrom 时 normalize 为 null', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ds-carriedfrom-'));
  fs.writeFileSync(
    path.join(dir, 'data.json'),
    JSON.stringify({ tasks: [{ title: 'old' }] }),
    'utf8'
  );
  const store = new Store(dir);
  store.load();
  assert.strictEqual(store.data.tasks[0].carriedFrom, null);
  fs.rmSync(dir, { recursive: true, force: true });
});

// ---------------------------------------------------------------- A3 顺延提示

test('A3: 第一次顺延出现横幅，carriedFrom 记为来源日期', () => {
  const data = makeData([makeTask({ title: 'open' })]);
  data.lastArchivedDate = '2026-12-03';
  applyRollover(data, at(0, 5, 4));
  const [task] = data.tasks;
  assert.strictEqual(task.carriedDays, 1);
  assert.strictEqual(task.carriedReviewed, false);
  assert.strictEqual(task.carriedFrom, '2026-12-03');
  assert.strictEqual(countUnreviewedCarried(data.tasks), 1);
});

test('A3: 第二天再次顺延不再提示，carriedDays 累加、carriedFrom 不变', () => {
  const data = makeData([makeTask({ title: 'open' })]);
  data.lastArchivedDate = '2026-12-03';
  applyRollover(data, at(0, 5, 4));
  applyRollover(data, at(0, 5, 5));
  const [task] = data.tasks;
  assert.strictEqual(task.carriedDays, 2);
  assert.strictEqual(task.carriedReviewed, true);
  assert.strictEqual(task.carriedFrom, '2026-12-03');
  assert.strictEqual(countUnreviewedCarried(data.tasks), 0);
});

test('A3: 第三天仍然不提示', () => {
  const data = makeData([makeTask({ title: 'open' })]);
  data.lastArchivedDate = '2026-12-03';
  applyRollover(data, at(0, 5, 4));
  applyRollover(data, at(0, 5, 5));
  applyRollover(data, at(0, 5, 6));
  assert.strictEqual(data.tasks[0].carriedDays, 3);
  assert.strictEqual(data.tasks[0].carriedReviewed, true);
  assert.strictEqual(countUnreviewedCarried(data.tasks), 0);
});

test('A3: 用户点过"顺延"后再跨天也不提示', () => {
  const data = makeData([
    makeTask({ title: 'open', carriedDays: 1, carriedReviewed: true, carriedFrom: '2026-12-03' }),
  ]);
  data.lastArchivedDate = '2026-12-03';
  applyRollover(data, at(0, 5, 4));
  assert.strictEqual(data.tasks[0].carriedDays, 2);
  assert.strictEqual(data.tasks[0].carriedReviewed, true);
  assert.strictEqual(countUnreviewedCarried(data.tasks), 0);
});

test('A3: 已完成的任务不计入横幅', () => {
  const data = makeData([makeTask({ title: 'done', done: true, carriedDays: 2 })]);
  assert.strictEqual(countUnreviewedCarried(data.tasks), 0);
});

// ---------------------------------------------------------------- P5 任务备注

test('P5: normalizeTask 补空备注、保留换行、超长截断', () => {
  assert.strictEqual(normalizeTask({ title: 'a' }).note, '');
  assert.strictEqual(normalizeTask({ title: 'b', note: '第一行\n第二行' }).note, '第一行\n第二行');
  assert.strictEqual(normalizeTask({ title: 'c', note: 'x'.repeat(600) }).note.length, 500);
  assert.strictEqual(normalizeTask({ title: 'd', note: 123 }).note, '');
});

test('P5: normalizeHistory 给旧条目补空备注、保留新条目备注', () => {
  const entry = normalizeHistory({
    date: '2026-12-03',
    items: [{ title: '旧的' }, { title: '新的', note: '带上去年的数据' }],
  });
  assert.strictEqual(entry.items[0].note, '');
  assert.strictEqual(entry.items[1].note, '带上去年的数据');
});

test('P5: 顺延后任务备注不丢', () => {
  const data = makeData([makeTask({ title: 'open', note: '带上去年的数据' })]);
  data.lastArchivedDate = '2026-12-03';
  applyRollover(data, at(0, 5, 4));
  assert.strictEqual(data.tasks[0].note, '带上去年的数据');
});

test('P5: 归档写回备注（空备注写空字符串）', () => {
  const data = makeData([]);
  archiveCarriedTasks(
    data,
    [
      makeTask({ title: 'a', note: '归档备注', carriedFrom: '2026-12-03' }),
      makeTask({ title: 'b', carriedFrom: '2026-12-03' }),
    ],
    '2026-12-04'
  );
  const entry = data.history.find((h) => h.date === '2026-12-03');
  assert.strictEqual(entry.items[0].note, '归档备注');
  assert.strictEqual(entry.items[1].note, '');
});

test('P5: rollover 归档已完成任务时带上备注', () => {
  const data = makeData([
    makeTask({
      title: 'done',
      done: true,
      doneAt: at(9, 0, 3).toISOString(),
      note: '完成备注',
    }),
  ]);
  data.lastArchivedDate = '2026-12-03';
  applyRollover(data, at(0, 5, 4));
  assert.strictEqual(data.history[0].items[0].note, '完成备注');
});

test('P5: CSV 恒带备注列，多行备注压成 " / "', () => {
  const csv = historyToCsv([
    {
      date: '2026-12-03',
      total: 2,
      done: 1,
      items: [
        { title: '写周报', doneAt: null, archived: false, note: '第一行\n第二行' },
        { title: '没备注', doneAt: null, archived: true, note: '' },
      ],
    },
  ]);
  const lines = csv.split('\r\n');
  assert.strictEqual(lines[0], '"日期","任务","状态","完成时间","备注"');
  assert.strictEqual(lines[1], '"2026-12-03","写周报","已完成","","第一行 / 第二行"');
  assert.strictEqual(lines[2], '"2026-12-03","没备注","未完成归档","",""');
});

test('P5: Markdown 多行备注逐行加引用', () => {
  const md = historyToMarkdown([
    {
      date: '2026-12-03',
      total: 1,
      done: 1,
      items: [
        {
          title: '写周报',
          doneAt: '2026-12-03T02:20:00.000Z',
          archived: false,
          note: '带上去年的数据\n找组长要模板',
        },
      ],
    },
  ]);
  assert.ok(md.includes('- [x] 写周报  _'));
  assert.ok(md.includes('\r\n  > 带上去年的数据\r\n  > 找组长要模板\r\n'));
});

// ---------------------------------------------------------------- store

test('store round-trips tasks', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ds-store-'));
  const store = new Store(dir);
  store.load();
  store.data.tasks.push(makeTask({ title: '买咖啡豆' }));
  store.save();

  const again = new Store(dir);
  again.load();
  assert.strictEqual(again.data.tasks.length, 1);
  assert.strictEqual(again.data.tasks[0].title, '买咖啡豆');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('store falls back to the previous file when data.json is corrupt', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ds-recover-'));
  const store = new Store(dir);
  store.load();
  store.data.tasks.push(makeTask({ title: '第一版' }));
  store.save();
  store.data.tasks.push(makeTask({ title: '第二版' }));
  store.save();

  fs.writeFileSync(path.join(dir, 'data.json'), '{ this is not json', 'utf8');

  const again = new Store(dir);
  const result = again.load();
  assert.strictEqual(result.recoveredFrom, 'data.prev.json');
  assert.strictEqual(again.data.tasks.length, 1);
  assert.strictEqual(again.data.tasks[0].title, '第一版');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('store drops malformed tasks but keeps valid ones', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ds-migrate-'));
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(dir, 'data.json'),
    JSON.stringify({
      tasks: [{ title: 'good' }, { title: '   ' }, null, { title: 'also good', slot: { start: '25:00' } }],
      settings: { sound: false },
    }),
    'utf8'
  );
  const store = new Store(dir);
  store.load();
  assert.strictEqual(store.data.tasks.length, 2);
  assert.strictEqual(store.data.tasks[1].slot, null);
  assert.strictEqual(store.data.settings.sound, false);
  assert.strictEqual(store.data.settings.repeatLimit, 3);
  fs.rmSync(dir, { recursive: true, force: true });
});

console.log(`\n${passed} checks passed${process.exitCode ? ' (with failures)' : ''}`);
