'use strict';

const { todayStr } = require('./store');

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * 日期加减：YYYY-MM-DD 进、YYYY-MM-DD 出。
 * 只做本地日历运算（new Date(y, m-1, d) + getDate/setDate），不经过 UTC，
 * 避免在 00:00 附近因时区换算落到前一天/后一天。
 */
function shiftDate(dateStr, days) {
  const text = String(dateStr || '');
  if (!DATE_RE.test(text)) return null;
  const [y, m, d] = text.split('-').map(Number);
  const base = new Date(y, m - 1, d);
  base.setDate(base.getDate() + Number(days || 0));
  return todayStr(base);
}

/**
 * 把一批被顺延的任务归档到各自来源日期的 history 条目。
 * 来源日期 = task.carriedFrom（首次顺延时写入），缺失 / 非法 / 晚于今天时
 * 回退为"今天减 1 天"。一次批量归档跨多个来源日期时按日期分组写多条。
 * 纯数据操作（原地修改 data），不碰 Electron / fs。
 * 返回 { dates: [...], archived: n }。
 */
function archiveCarriedTasks(data, tasks, fallbackDate) {
  if (!data) return { dates: [], archived: 0 };
  if (!Array.isArray(data.history)) data.history = [];

  const yesterday = shiftDate(fallbackDate, -1);
  const groups = new Map();

  for (const task of Array.isArray(tasks) ? tasks : []) {
    if (!task) continue;
    let date = task.carriedFrom;
    // 脏数据（缺字段 / 格式不对 / 未来日期）一律落到"今天减 1 天"
    if (!DATE_RE.test(String(date || '')) || date > fallbackDate) date = yesterday;
    if (!groups.has(date)) groups.set(date, []);
    groups.get(date).push(task);
  }

  const dates = [];
  let archived = 0;
  for (const [date, list] of groups) {
    let entry = data.history.find((h) => h && h.date === date);
    if (!entry) {
      entry = { date, total: 0, done: 0, items: [] };
      data.history.push(entry);
    }
    for (const task of list) {
      entry.items.push({
        title: task.title,
        doneAt: null,
        archived: true,
        note: task.note || '',
      });
      archived += 1;
    }
    // total = 当天计划数（已完成 + 未完成归档）；done 只增不减，绝不清零
    const done = entry.items.filter((item) => !item.archived).length;
    const archivedCount = entry.items.filter((item) => item.archived).length;
    entry.done = Math.max(Number(entry.done) || 0, done);
    entry.total = Math.max(Number(entry.total) || 0, entry.done + archivedCount);
    dates.push(date);
  }

  data.history.sort((a, b) => (a.date < b.date ? 1 : -1));
  return { dates, archived };
}

/**
 * Moves finished tasks into history and pushes unfinished ones to today.
 * Non-blocking: unfinished tasks are carried over silently, the UI surfaces
 * a "tidy up yesterday" entry so the user can still decide manually.
 */
function applyRollover(data, now = new Date()) {
  const today = todayStr(now);
  if (data.lastArchivedDate === today) {
    return { changed: false, today };
  }

  const archiveDate = data.lastArchivedDate || today;
  const done = (data.tasks || []).filter((t) => t.done);
  const undone = (data.tasks || []).filter((t) => !t.done);

  if (done.length > 0) {
    let entry = (data.history || []).find((h) => h.date === archiveDate);
    if (!entry) {
      entry = { date: archiveDate, total: 0, done: 0, items: [] };
      data.history.push(entry);
    }
    for (const task of done) {
      entry.items.push({
        title: task.title,
        doneAt: task.doneAt || null,
        archived: false,
        note: task.note || '',
      });
    }
    entry.done = entry.items.filter((i) => !i.archived).length;
    entry.total = Math.max(entry.total || 0, entry.done + undone.length);
  }

  data.tasks = undone.map((task) => ({
    ...task,
    carriedDays: (task.carriedDays || 0) + 1,
    // 同一批只提示一次：首次顺延（0 → 1 天）为未复核，之后自动视为已复核
    carriedReviewed: (task.carriedDays || 0) > 0,
    carriedFrom: task.carriedFrom || archiveDate,
    remind: { count: 0, lastAt: null, snoozeUntil: null, attemptDate: null, voidedDate: null },
  }));

  data.history.sort((a, b) => (a.date < b.date ? 1 : -1));
  data.lastArchivedDate = today;

  return {
    changed: true,
    today,
    archiveDate,
    archived: done.length,
    carried: undone.length,
  };
}

/**
 * 仍在等待用户处理的顺延任务数（顶部横幅的唯一数据源）。
 * 只看"未完成 + 顺延过 + 未复核"，与整理页的 carriedDays > 0 过滤分开。
 */
function countUnreviewedCarried(tasks) {
  return (Array.isArray(tasks) ? tasks : []).filter(
    (task) => task && !task.done && (task.carriedDays || 0) > 0 && !task.carriedReviewed
  ).length;
}

module.exports = { shiftDate, archiveCarriedTasks, applyRollover, countUnreviewedCarried };
