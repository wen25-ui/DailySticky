'use strict';

/**
 * Dev helper: fills a data directory with sample tasks so screenshots and
 * manual testing look realistic. Usage: node scripts/seed-demo.js <dataDir>
 */

const path = require('node:path');
const { Store, todayStr } = require('../src/main/store');

const dir = process.argv[2];
if (!dir) {
  console.error('usage: node scripts/seed-demo.js <dataDir>');
  process.exit(1);
}

const store = new Store(dir);
store.load();

const now = new Date();
const iso = (h, m) => {
  const d = new Date(now);
  d.setHours(h, m, 0, 0);
  return d.toISOString();
};

const blankRemind = () => ({
  count: 0,
  lastAt: null,
  snoozeUntil: null,
  attemptDate: null,
});

store.data.lastArchivedDate = todayStr();
store.data.tasks = [
  {
    id: 'demo-1',
    title: '把本周周报发给组长',
    done: false,
    order: 1,
    createdAt: iso(9, 0),
    doneAt: null,
    slot: { start: '14:00', end: '15:00' },
    remind: blankRemind(),
    carriedDays: 0,
    carriedReviewed: false,
  },
  {
    id: 'demo-2',
    title: '回复客户邮件里的三个问题',
    done: false,
    order: 2,
    createdAt: iso(9, 5),
    doneAt: null,
    slot: { start: '16:30' },
    remind: blankRemind(),
    carriedDays: 0,
    carriedReviewed: false,
  },
  {
    id: 'demo-3',
    title: '预约周五上午的体检',
    done: false,
    order: 3,
    createdAt: iso(9, 10),
    doneAt: null,
    slot: null,
    remind: blankRemind(),
    carriedDays: 2,
    carriedReviewed: false,
  },
  {
    id: 'demo-4',
    title: '买咖啡豆',
    done: true,
    order: 4,
    createdAt: iso(8, 40),
    doneAt: iso(9, 12),
    slot: null,
    remind: blankRemind(),
    carriedDays: 0,
    carriedReviewed: true,
  },
  {
    id: 'demo-5',
    title: '整理上个月的报销单',
    done: true,
    order: 5,
    createdAt: iso(8, 45),
    doneAt: iso(10, 40),
    slot: null,
    remind: blankRemind(),
    carriedDays: 0,
    carriedReviewed: true,
  },
];

store.data.history = [
  {
    date: '2026-12-03',
    total: 6,
    done: 5,
    items: [
      { title: '对接测试环境', doneAt: iso(10, 20), archived: false },
      { title: '写接口文档', doneAt: iso(15, 5), archived: false },
      { title: '修登录页的样式问题', doneAt: iso(17, 30), archived: false },
      { title: '过一遍需求评审稿', doneAt: iso(11, 0), archived: false },
      { title: '给新同事配置账号', doneAt: iso(14, 10), archived: false },
      { title: '整理会议纪要', doneAt: null, archived: true },
    ],
  },
];

store.save();
console.log('seeded', path.resolve(dir));
