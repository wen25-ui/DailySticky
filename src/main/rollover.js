'use strict';

const { todayStr } = require('./store');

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
      entry.items.push({ title: task.title, doneAt: task.doneAt || null, archived: false });
    }
    entry.done = entry.items.filter((i) => !i.archived).length;
    entry.total = Math.max(entry.total || 0, entry.done + undone.length);
  }

  data.tasks = undone.map((task) => ({
    ...task,
    carriedDays: (task.carriedDays || 0) + 1,
    carriedReviewed: false,
    remind: { count: 0, lastAt: null, snoozeUntil: null, attemptDate: null },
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

module.exports = { applyRollover };
