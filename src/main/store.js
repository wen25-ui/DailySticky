'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');

const SETTINGS_DEFAULTS = {
  hotkey: 'Ctrl+Alt+Q',
  autoStart: true,
  dnd: { enabled: true, start: '22:00', end: '08:00' },
  repeatIntervalMin: 0,
  repeatLimit: 3,
  sound: true,
  dimOnBlur: true,
  pausedUntil: null,
  shortcutAsked: false,
};

const pad = (n) => String(n).padStart(2, '0');

function todayStr(d = new Date()) {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function nowIso() {
  return new Date().toISOString();
}

function defaultWindow() {
  return { x: null, y: null, w: 360, h: 520, alwaysOnTop: true, opacity: 1 };
}

function defaultData() {
  return {
    version: 1,
    lastArchivedDate: todayStr(),
    // 仅诊断用：记录最后一次心跳时间，不参与任何判定
    lastTickAt: Date.now(),
    window: defaultWindow(),
    settings: JSON.parse(JSON.stringify(SETTINGS_DEFAULTS)),
    tasks: [],
    history: [],
  };
}

function normalizeSlot(slot) {
  if (!slot || typeof slot !== 'object') return null;
  const parse = (value) => {
    if (typeof value !== 'string') return null;
    const m = /^(\d{1,2}):(\d{2})$/.exec(value.trim());
    if (!m) return null;
    const h = Number(m[1]);
    const mi = Number(m[2]);
    if (!Number.isInteger(h) || !Number.isInteger(mi)) return null;
    if (h > 23 || mi > 59) return null;
    return `${pad(h)}:${pad(mi)}`;
  };
  const start = parse(slot.start);
  if (!start) return null;
  // 时间窗不支持跨天：结束时间必须晚于开始时间，否则清洗成单点提醒
  let end = parse(slot.end);
  if (end && end <= start) end = null;
  return { start, end };
}

function normalizeTask(t) {
  if (!t || typeof t !== 'object') return null;
  const title = typeof t.title === 'string' ? t.title.trim() : '';
  if (!title) return null;
  const remind = t.remind && typeof t.remind === 'object' ? t.remind : {};
  return {
    id: String(t.id || randomUUID()),
    title,
    done: Boolean(t.done),
    order: Number.isFinite(t.order) ? t.order : Date.now(),
    createdAt: t.createdAt || nowIso(),
    doneAt: t.done ? t.doneAt || nowIso() : null,
    slot: normalizeSlot(t.slot),
    // 纯文本备注：空备注统一为 ''，上限 500 个 UTF-16 code unit（保留换行）
    note: typeof t.note === 'string' ? t.note.slice(0, 500) : '',
    remind: {
      count: Number.isFinite(remind.count) ? remind.count : 0,
      lastAt: remind.lastAt || null,
      snoozeUntil: remind.snoozeUntil || null,
      attemptDate: remind.attemptDate || null,
      voidedDate: remind.voidedDate || null,
    },
    carriedDays: Number.isFinite(t.carriedDays) ? t.carriedDays : 0,
    carriedReviewed: Boolean(t.carriedReviewed),
    // 任务原本所属的那一天（首次顺延时写入），归档时用它定位历史条目
    carriedFrom: /^\d{4}-\d{2}-\d{2}$/.test(String(t.carriedFrom || '')) ? t.carriedFrom : null,
  };
}

function normalizeHistory(h) {
  if (!h || typeof h !== 'object' || typeof h.date !== 'string') return null;
  const items = Array.isArray(h.items)
    ? h.items
        .filter((i) => i && typeof i.title === 'string')
        .map((i) => ({
          title: i.title,
          doneAt: i.doneAt || null,
          archived: Boolean(i.archived),
          note: typeof i.note === 'string' ? i.note.slice(0, 500) : '',
        }))
    : [];
  const done = items.filter((i) => !i.archived).length;
  return {
    date: h.date,
    total: Number.isFinite(h.total) ? h.total : items.length,
    done,
    items,
  };
}

function migrate(raw) {
  const base = defaultData();
  if (!raw || typeof raw !== 'object') return base;
  const out = Object.assign(base, raw);
  out.version = 1;
  out.window = Object.assign(defaultWindow(), raw.window || {});
  if (!Number.isFinite(out.window.w) || out.window.w < 240) out.window.w = 360;
  if (!Number.isFinite(out.window.h) || out.window.h < 320) out.window.h = 520;
  if (!Number.isFinite(out.window.opacity)) out.window.opacity = 1;
  out.window.opacity = Math.min(1, Math.max(0.6, out.window.opacity));
  const s = raw.settings || {};
  out.settings = Object.assign(JSON.parse(JSON.stringify(SETTINGS_DEFAULTS)), s);
  out.settings.dnd = Object.assign(
    { enabled: true, start: '22:00', end: '08:00' },
    s.dnd || {}
  );
  out.tasks = (Array.isArray(raw.tasks) ? raw.tasks : []).map(normalizeTask).filter(Boolean);
  out.history = (Array.isArray(raw.history) ? raw.history : [])
    .map(normalizeHistory)
    .filter(Boolean)
    .sort((a, b) => (a.date < b.date ? 1 : -1));
  if (typeof out.lastArchivedDate !== 'string') out.lastArchivedDate = todayStr();
  if (!Number.isFinite(out.lastTickAt)) out.lastTickAt = Date.now();
  return out;
}

class Store {
  constructor(dir) {
    this.dir = dir;
    this.file = path.join(dir, 'data.json');
    this.prevFile = path.join(dir, 'data.prev.json');
    this.backupDir = path.join(dir, 'backups');
    this.data = null;
  }

  readJson(file) {
    const text = fs.readFileSync(file, 'utf8');
    if (!text.trim()) throw new Error('empty');
    return JSON.parse(text);
  }

  listBackups() {
    try {
      return fs
        .readdirSync(this.backupDir)
        .filter((f) => /^data-\d{4}-\d{2}-\d{2}\.json$/.test(f))
        .sort()
        .reverse()
        .map((f) => path.join(this.backupDir, f));
    } catch {
      return [];
    }
  }

  load() {
    fs.mkdirSync(this.dir, { recursive: true });
    fs.mkdirSync(this.backupDir, { recursive: true });

    let existed = false;
    const candidates = [this.file, this.prevFile, ...this.listBackups()];
    for (const file of candidates) {
      if (!fs.existsSync(file)) continue;
      existed = true;
      try {
        this.data = migrate(this.readJson(file));
        return { ok: true, recoveredFrom: file === this.file ? null : path.basename(file) };
      } catch {
        /* try next candidate */
      }
    }
    this.data = defaultData();
    return { ok: true, recoveredFrom: existed ? 'none(JSON 损坏，已重置)' : null, fresh: true };
  }

  save() {
    if (!this.data) return;
    const json = JSON.stringify(this.data, null, 2);
    const tmp = `${this.file}.tmp`;

    try {
      if (fs.existsSync(this.file)) {
        fs.copyFileSync(this.file, this.prevFile);
      }
    } catch {
      /* non fatal */
    }

    fs.mkdirSync(this.dir, { recursive: true });
    fs.writeFileSync(tmp, json, 'utf8');

    try {
      fs.renameSync(tmp, this.file);
    } catch {
      // OneDrive / antivirus may hold a lock for a moment.
      try {
        fs.rmSync(this.file, { force: true });
        fs.renameSync(tmp, this.file);
      } catch {
        fs.writeFileSync(this.file, json, 'utf8');
      }
    }

    this.dailyBackup(json);
  }

  dailyBackup(json) {
    try {
      fs.mkdirSync(this.backupDir, { recursive: true });
      const target = path.join(this.backupDir, `data-${todayStr()}.json`);
      if (!fs.existsSync(target)) {
        fs.writeFileSync(target, json, 'utf8');
      }
      this.pruneBackups(7);
    } catch {
      /* non fatal */
    }
  }

  pruneBackups(keep) {
    const files = this.listBackups();
    for (const f of files.slice(keep)) {
      try {
        fs.rmSync(f, { force: true });
      } catch {
        /* ignore */
      }
    }
  }
}

/**
 * 每日记录 → CSV。列恒定 `日期,任务,状态,完成时间,备注`；备注换行压成 " / "，
 * 空备注留空。抽成纯函数是为了让格式可单测，导出 handler 只负责选路径。
 */
function historyToCsv(history) {
  const rows = [['日期', '任务', '状态', '完成时间', '备注']];
  for (const h of Array.isArray(history) ? history : []) {
    for (const item of h.items || []) {
      rows.push([
        h.date,
        item.title,
        item.archived ? '未完成归档' : '已完成',
        item.doneAt ? new Date(item.doneAt).toLocaleString('zh-CN') : '',
        String(item.note || '').replace(/\r?\n/g, ' / '),
      ]);
    }
  }
  return rows
    .map((row) => row.map((c) => `"${String(c).replace(/"/g, '""')}"`).join(','))
    .join('\r\n');
}

/** 每日记录 → Markdown。条目带备注时，逐行追加缩进引用。 */
function historyToMarkdown(history) {
  const lines = ['# DailySticky 每日记录', ''];
  for (const h of Array.isArray(history) ? history : []) {
    lines.push(`## ${h.date}  （完成 ${h.done} / 计划 ${h.total}）`, '');
    for (const item of h.items || []) {
      const time = item.doneAt
        ? new Date(item.doneAt).toTimeString().slice(0, 5)
        : '未完成归档';
      lines.push(`- [${item.archived ? ' ' : 'x'}] ${item.title}  _${time}_`);
      if (item.note) {
        for (const row of String(item.note).split(/\r?\n/)) {
          lines.push(`  > ${row}`);
        }
      }
    }
    lines.push('');
  }
  return lines.join('\r\n');
}

module.exports = {
  Store,
  todayStr,
  nowIso,
  defaultData,
  normalizeSlot,
  normalizeTask,
  normalizeHistory,
  historyToCsv,
  historyToMarkdown,
  migrate,
  SETTINGS_DEFAULTS,
};
