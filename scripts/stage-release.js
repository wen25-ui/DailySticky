#!/usr/bin/env node
'use strict';

/*
 * 把 dist/ 里当前版本的两个产物归档到 release/v<version>/：
 *   - 复制安装版、绿色版、使用说明、CHANGELOG
 *   - 生成 SHA256SUMS.txt / RELEASE.md / release/LATEST.txt
 *
 * 只做归档与校验，不负责 bump 版本和打包；发布流程见 docs/发布与回退.md。
 */

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');

const ROOT = path.join(__dirname, '..');
const PKG_FILE = path.join(ROOT, 'package.json');
const pkg = JSON.parse(fs.readFileSync(PKG_FILE, 'utf8'));
const version = pkg.version;
const tag = `v${version}`;
const setupName = `DailySticky.Setup.${version}.exe`;
const portableName = `DailySticky.${version}.portable.exe`;

const distDir = path.join(ROOT, 'dist');
const releaseRoot = path.join(ROOT, 'release');
const outDir = path.join(releaseRoot, tag);

function fail(message) {
  console.error(`[stage-release] ${message}`);
  process.exit(1);
}

function mustExist(file, hint) {
  if (!fs.existsSync(file)) fail(`缺少 ${path.relative(ROOT, file)}${hint ? `（${hint}）` : ''}`);
}

function sha256(file) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const stream = fs.createReadStream(file);
    stream.on('error', reject);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('end', () => resolve(hash.digest('hex')));
  });
}

function gitCommit() {
  try {
    return execFileSync('git', ['rev-parse', '--short', 'HEAD'], {
      cwd: ROOT,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch {
    return 'unknown';
  }
}

function mb(bytes) {
  return `${(bytes / 1024 / 1024).toFixed(2)} MB`;
}

async function main() {
  const setup = path.join(distDir, setupName);
  const portable = path.join(distDir, portableName);
  const manual = path.join(ROOT, '使用说明.txt');
  const changelog = path.join(ROOT, 'CHANGELOG.md');

  mustExist(setup, `先运行 pnpm run dist，产出 ${setupName}`);
  mustExist(portable, `先运行 pnpm run dist，产出 ${portableName}`);
  mustExist(manual, '仓库根目录缺少 使用说明.txt');
  mustExist(changelog, '仓库根目录缺少 CHANGELOG.md');

  fs.mkdirSync(outDir, { recursive: true });

  const copies = [
    [setup, setupName],
    [portable, portableName],
    [manual, '使用说明.txt'],
    [changelog, 'CHANGELOG.md'],
  ];
  for (const [from, name] of copies) {
    fs.copyFileSync(from, path.join(outDir, name));
  }

  const hashes = [];
  for (const [, name] of copies) {
    hashes.push({ name, hash: await sha256(path.join(outDir, name)) });
  }
  const sums = hashes.map((item) => `${item.hash}  ${item.name}`).join('\n') + '\n';
  // 带 BOM，Windows PowerShell 5.1 的 Get-Content 才会按 UTF-8 读取中文文件名
  fs.writeFileSync(path.join(outDir, 'SHA256SUMS.txt'), '\ufeff' + sums, 'utf8');

  const commit = gitCommit();
  const today = new Date().toISOString().slice(0, 10);
  const releaseNote = [
    `# DailySticky ${tag}`,
    '',
    `- 版本：${version}`,
    `- 归档日期：${today}`,
    `- Git：${commit}`,
    `- 安装版：${setupName}（${mb(fs.statSync(setup).size)}）`,
    `- 绿色版：${portableName}（${mb(fs.statSync(portable).size)}）`,
    '',
    '## 校验',
    '',
    '```powershell',
    `Get-FileHash .\\${setupName} -Algorithm SHA256`,
    '```',
    '',
    '与同目录 `SHA256SUMS.txt` 比对；文件不一致时不要分发。',
    '',
    '## 升级与回退',
    '',
    '安装/覆盖安装前先退出托盘里的 DailySticky；数据在 `%APPDATA%\\DailySticky\\`，不会被安装程序删除。',
    '回退步骤见仓库 `docs/发布与回退.md`。',
    '',
    '## 变更',
    '',
    '见同目录 `CHANGELOG.md`。',
    '',
  ].join('\n');
  fs.writeFileSync(path.join(outDir, 'RELEASE.md'), releaseNote, 'utf8');

  fs.mkdirSync(releaseRoot, { recursive: true });
  fs.writeFileSync(path.join(releaseRoot, 'LATEST.txt'), `${tag}\n`, 'utf8');

  console.log(`[stage-release] ${tag} -> ${path.relative(ROOT, outDir)}`);
  for (const item of hashes) console.log(`  ${item.name}  ${item.hash}`);
  console.log(`[stage-release] 校验文件：${path.relative(ROOT, path.join(outDir, 'SHA256SUMS.txt'))}`);
}

main().catch((error) => {
  console.error('[stage-release] 失败：', error && error.message ? error.message : error);
  process.exit(1);
});
