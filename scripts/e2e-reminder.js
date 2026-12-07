'use strict';

/**
 * End-to-end reminder check without touching the UI:
 * seeds one task whose slot starts a few seconds from now, runs the app in the
 * background, then inspects the persisted state.
 *
 * Usage: node scripts/e2e-reminder.js <dataDir> [secondsUntilStart]
 */

const fs = require('node:fs');
const path = require('node:path');
const { Store, todayStr } = require('../src/main/store');

const dir = process.argv[2];
const seconds = Number(process.argv[3] || 8);

if (!dir) {
  console.error('usage: node scripts/e2e-reminder.js <dataDir> [seconds]');
  process.exit(1);
}

fs.rmSync(dir, { recursive: true, force: true });
const store = new Store(dir);
store.load();

const start = new Date(Date.now() + seconds * 1000);
const end = new Date(start.getTime() + 10 * 60 * 1000);
const hhmm = (d) => `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;

store.data.lastArchivedDate = todayStr();
store.data.tasks = [
  {
    id: 'e2e-1',
    title: '提醒链路测试',
    done: false,
    order: 1,
    createdAt: new Date().toISOString(),
    doneAt: null,
    slot: { start: hhmm(start), end: hhmm(end) },
    remind: { count: 0, lastAt: null, snoozeUntil: null, attemptDate: null },
    carriedDays: 0,
    carriedReviewed: false,
  },
];
store.save();

console.log(`seeded reminder at ${hhmm(start)} – ${hhmm(end)}`);
