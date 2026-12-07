'use strict';

/* 零依赖语法检查：对 src/ test/ scripts/ 下所有 .js 跑一遍 node --check */

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const ROOT = path.join(__dirname, '..');
const ROOTS = ['src', 'test', 'scripts'];
const SKIP = new Set(['node_modules', 'dist', 'release', 'backup']);

function walk(dir, out) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (SKIP.has(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out);
    else if (entry.isFile() && entry.name.endsWith('.js')) out.push(full);
  }
}

const files = [];
for (const root of ROOTS) {
  const dir = path.join(ROOT, root);
  if (fs.existsSync(dir)) walk(dir, files);
}

let failed = 0;
for (const file of files) {
  const result = spawnSync(process.execPath, ['--check', file], { stdio: 'inherit' });
  if (result.status !== 0) {
    failed += 1;
    console.error('syntax error:', path.relative(ROOT, file));
  }
}

if (failed > 0) {
  console.error(`check: ${failed} file(s) failed`);
  process.exit(1);
}
console.log(`check: ${files.length} files ok`);
