'use strict';

const { todayStr } = require('./store');

const MINUTE = 60 * 1000;
const POINT_WINDOW_MS = 10 * MINUTE;
const MISSED_GRACE_MS = 6 * 60 * MINUTE;

function parseHM(value) {
  if (typeof value !== 'string') return null;
  const m = /^(\d{1,2}):(\d{2})$/.exec(value.trim());
  if (!m) return null;
  const h = Number(m[1]);
  const mi = Number(m[2]);
  if (!Number.isInteger(h) || !Number.isInteger(mi)) return null;
  if (h < 0 || h > 23 || mi < 0 || mi > 59) return null;
  return h * 60 + mi;
}

function atMinute(base, minutes) {
  const d = new Date(base.getTime());
  d.setHours(Math.floor(minutes / 60), minutes % 60, 0, 0);
  return d;
}

/**
 * Absolute [start, end) bounds for a task slot on the day of `now`.
 * 本项目的时间窗不支持跨天：end <= start 视为无效区间，按单点提醒处理
 * （start + 10 分钟窗口），绝不做 +24h 回绕。
 */
function slotBounds(slot, now = new Date()) {
  if (!slot) return null;
  const s = parseHM(slot.start);
  if (s === null) return null;
  const start = atMinute(now, s);
  if (slot.end) {
    const e = parseHM(slot.end);
    if (e !== null && e > s) {
      return { start, end: atMinute(now, e), point: false };
    }
  }
  return { start, end: new Date(start.getTime() + POINT_WINDOW_MS), point: true };
}

function isInDnd(settings, now = new Date()) {
  const dnd = settings && settings.dnd;
  if (!dnd || !dnd.enabled) return false;
  const s = parseHM(dnd.start);
  const e = parseHM(dnd.end);
  if (s === null || e === null || s === e) return false;
  const cur = now.getHours() * 60 + now.getMinutes();
  if (s < e) return cur >= s && cur < e;
  return cur >= s || cur < e;
}

function isPaused(settings, now = new Date()) {
  const until = settings && settings.pausedUntil;
  if (!until) return false;
  const t = new Date(until).getTime();
  return Number.isFinite(t) && t > now.getTime();
}

function shouldFire(task, settings, now) {
  const r = task.remind || {};
  const snoozeAt = r.snoozeUntil ? new Date(r.snoozeUntil).getTime() : 0;
  if (snoozeAt && snoozeAt > now.getTime()) return false;
  const snoozed = snoozeAt > 0 && snoozeAt <= now.getTime();
  const count = r.count || 0;
  if (snoozed) return true;
  if (count === 0) return true;
  const interval = settings.repeatIntervalMin || 0;
  if (!interval) return false;
  if (count >= (settings.repeatLimit || 3)) return false;
  const last = r.lastAt ? new Date(r.lastAt).getTime() : 0;
  return now.getTime() - last >= interval * MINUTE;
}

/**
 * Pure planning step: decides what should happen this tick without mutating state.
 * Returns items the caller must apply (fire a reminder / mark as attempted).
 */
function planTick(data, now = new Date()) {
  const settings = data.settings || {};
  const today = todayStr(now);
  const paused = isPaused(settings, now);
  const dnd = isInDnd(settings, now);
  const due = [];
  const missed = [];

  for (const task of data.tasks || []) {
    if (task.done || !task.slot) continue;
    const bounds = slotBounds(task.slot, now);
    if (!bounds) continue;
    if (now.getTime() < bounds.start.getTime()) continue;

    const r = task.remind || {};

    // 免打扰作废：本次提醒当天不再参与任何提醒判定（不弹、也不进"错过"汇总）
    if (r.voidedDate === today) continue;

    if (now.getTime() >= bounds.end.getTime()) {
      const attempted = r.attemptDate === today;
      const age = now.getTime() - bounds.end.getTime();
      if (!attempted && !r.count && age <= MISSED_GRACE_MS) {
        missed.push({ task, bounds });
      }
      continue;
    }

    if (!shouldFire(task, settings, now)) continue;

    if (paused || dnd) {
      // 暂停 = 静音（不作废）；免打扰 = 作废（void），两者语义不同
      due.push({ task, kind: 'suppress', reason: paused ? 'paused' : 'dnd', void: !paused && dnd });
    } else {
      due.push({ task, kind: 'fire' });
    }
  }

  return { due, missed, today };
}

/**
 * 把 planTick 的结论写回 data（纯数据操作，不碰 Electron）。
 * 只写真正变化的字段，保持"空转不写盘"的性质。
 * 返回 { changed, fire: [taskId], missed: [taskId] }。
 */
function applyTickPlan(data, plan, now) {
  const fire = [];
  const missed = [];
  let changed = false;

  for (const item of plan.due || []) {
    const task = item.task;
    if (!task.remind) task.remind = {};
    if (item.kind === 'fire') {
      task.remind.count = (task.remind.count || 0) + 1;
      task.remind.lastAt = now.toISOString();
      task.remind.snoozeUntil = null;
      task.remind.attemptDate = plan.today;
      fire.push(task.id);
      changed = true;
    } else if (item.kind === 'suppress' && item.void === true) {
      // 免打扰作废：记 voidedDate 让当天不再判定；attemptDate 保证不会被 missed 重新捡起
      if (task.remind.voidedDate !== plan.today) {
        task.remind.voidedDate = plan.today;
        changed = true;
      }
      if (task.remind.attemptDate !== plan.today) {
        task.remind.attemptDate = plan.today;
        changed = true;
      }
    }
    // 暂停静音：什么字段都不写 —— 不写盘、恢复后窗口内仍可 fire，
    // 窗口已过则由 missed 分支收进"错过"汇总
  }

  for (const item of plan.missed || []) {
    const task = item.task;
    if (!task.remind) task.remind = {};
    if (task.remind.attemptDate !== plan.today) {
      task.remind.attemptDate = plan.today;
      changed = true;
    }
    missed.push(task.id);
  }

  return { changed, fire, missed };
}

module.exports = {
  MINUTE,
  parseHM,
  slotBounds,
  isInDnd,
  isPaused,
  shouldFire,
  planTick,
  applyTickPlan,
  POINT_WINDOW_MS,
  MISSED_GRACE_MS,
};
