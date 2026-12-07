# 更新日志

本项目遵循 [语义化版本](https://semver.org/lang/zh-CN/)：`主版本.次版本.修订号`。
发布流程与回退步骤见 [docs/发布与回退.md](docs/发布与回退.md)。

## [Unreleased]

### 新增

- 任务备注：折叠式纯文本备注（≤500 字符），行尾按钮展开即编辑，`Ctrl+Enter` / 失焦保存、`Esc` 取消；随任务顺延与归档，每日记录可只读展开，CSV / Markdown 导出带备注列与引用行。

## [1.0.1] - 2026-12-07

接管后的第一批修复与工程收尾。数据 schema 仍为 1，可直接覆盖安装 1.0.0，数据无需迁移。

### 修复

- **置顶按钮状态不刷新**：置顶 IPC 改用 `save()` 推进 `rev` 并广播，图标与文案立即同步。
- **跨天界面不刷新**：tick 内的 rollover / 提醒状态变更同样推进 `rev`，午夜归档后列表不再停在旧状态。
- **关闭“失焦时半透明”冲掉不透明度**：改为恢复到用户设置的基准不透明度，而不是硬编码 100%。
- **测试随真实日期漂移**：`makeData()` 固定为 `2026-12-04`，`core.test.js` 在任何日期运行都稳定。
- **CSS 注释乱码**：`base.css`、`sticky.css` 共 9 处 UTF-8 二次编码注释还原为中文。

### 变更

- 开发版（`electron .`）使用 `%APPDATA%\DailySticky\dev\` 独立 profile，可与安装版同时运行，且不会读写真实数据。
- `pnpm-workspace.yaml` 同时支持 pnpm 10 的 `onlyBuiltDependencies` 与 pnpm 11 的 `allowBuilds`。
- `electron-builder.yml` 增加 npmmirror 的 `electronDownload.mirror`，国内构建不再卡 GitHub。

### 工程

- 初始化 git 基线，统一 `.gitattributes` / `.editorconfig`（LF、UTF-8、2 空格）。
- 新增按版本归档的 `release/v<version>/`、`scripts/stage-release.js` 与发布/回退手册。
- 本版本起，每次发布保留安装版、绿色版、`使用说明.txt` 与 `SHA256SUMS.txt`。

## [1.0.0] - 2026-12-04

首个可分发版本。

### 新增

- 常驻桌面的置顶便签小窗：可拖动、可缩放、可收进托盘，`Ctrl+Alt+Q` 呼出。
- 任务新增、双击编辑、勾选淡出、5 秒撤销、拖拽排序。
- 任务级时间窗与到点提醒（完成 / 稍后 5 分钟 / 关闭），重复提醒、免打扰、临时暂停、错过合并。
- 跨天归档与顺延、每日记录、CSV / Markdown 导出。
- 设置页：热键、免打扰、重复、提示音、开机自启、透明度、数据备份与恢复。
- 本地 JSON 持久化、原子写入、损坏回退、每日备份，便携模式。
- NSIS 安装版与 portable 绿色版，无运行时依赖。
