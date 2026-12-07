# P3 · 阶段 A 正确性收尾记录（已完成）

> 阶段：P3 / 阶段 A　｜　完成日期：2026-12-07　｜　版本：1.0.1（源码）
> 输入规格：[P3优化提示词-正确性收尾.md](../../开发提示词/归档/P3优化提示词-正确性收尾.md)
> 归档来源：原 `开发进度与需求.md` §1 / §5.1–5.4 / §6 阶段 A 与决策记录（2026-12-07 整理迁移，正文未改）

## 1. 阶段总览

| 阶段 | 文档 | 范围 | 状态 |
| --- | --- | --- | --- |
| 原始需求 | `便签任务APP-开发提示词.md` | 窗口、任务、提醒、跨天、设置、持久化、单实例、打包 | ✅ 1.0.0 已落地 |
| P0 | `P0修复-优化提示词.md` | IME 误提交、keyed 渲染、数据先行、时间窗校验 | ✅ 完成，有自动化用例保护 |
| P1 | `P1优化提示词-手感与一致性.md` | 阴影裁切、拖拽反馈、批量归档、双击定案、右键、提醒窗键盘、无障碍、字号 | ✅ 完成，个别项未复测截图 |
| P2 | `P2优化提示词-架构与工程.md` | 拆分 app.js、渲染层测试、心跳去噪、死代码清理、透明度 | ✅ 完成；`rev` 两处回归已在接管时修复 |
| P3 | `P3优化提示词-正确性收尾.md` | A1 归档日期、A2 免打扰补弹、A3 顺延横幅、A4 不透明度同步 | ✅ 2026-12-07 完成，有单测 + 自检 + 应用级手测 |
| 接管修复 | `接管报告.md` | 测试日期漂移、pnpm 11 安装、乱码注释、rev、开发 profile、构建镜像 | ✅ 完成 |

各阶段规格原文见 `开发提示词/归档/`。

## 2. 修复记录

### 2.1 整理页“归档”记到错误的日期（正确性）· 已修复 2026-12-07（原 §5.1）

**原问题**：`carried:resolve` 的 archive 分支与 `carried:archiveAll` 用 `data.lastArchivedDate` 当归档日期；跨天 rollover 后它已经是今天，昨天未完成的任务被写进今天的记录（出现“今天 0/N”）。
**修复方式**：`rollover.js` 新增纯函数 `shiftDate()`（只做本地日历运算）与 `archiveCarriedTasks()`；任务首次被顺延时写 `carriedFrom`（此后不覆盖），两个归档入口都按 `carriedFrom` 分组写入对应日期的 history；缺字段/非法/未来日期回退“今天减 1 天”；`total = Math.max(原 total, done + 归档条数)`，不再用 `items.length` 覆盖，`done` 不清零；`normalizeTask` 补 `carriedFrom: null`。
**验证**：`test/core.test.js` 新增 6 条 A1 用例；自检把归档日期退回“今天”后 4 条变红、恢复后全绿；应用级手测（临时数据目录）归档后落在 12-06 / 12-05 两条记录，12-07 无空条目（`证据/P3/a1-history.png`）。

### 2.2 免打扰结束可能补弹（语义）· 已修复 2026-12-07（原 §5.2）

**原问题**：窗口内每秒产出 `suppress` 但不消费当天的提醒资格，DND 结束后 `count === 0` 仍会 `fire`；且抑制项每秒写 `attemptDate`，导致“暂停期间错过的提醒”也进不了错过汇总。
**修复方式**：`remind` 新增 `voidedDate`。`planTick` 对 `voidedDate === today` 直接跳过；抑制项携带 `void` 意图；新增 `applyTickPlan()` 把 `tick()` 的写回循环从 `main.js` 迁入 `scheduler.js`。语义：**DND = 作废**（写 `voidedDate` + `attemptDate`，不弹也不进错过汇总）；**暂停 = 静音**（不写任何字段，恢复后窗口内仍弹、窗口已过进错过汇总）。`task:add` / `task:update` 改 slot / rollover / `normalizeTask` 四处构造 remind 时都带 `voidedDate: null`；同日重启由 normalize 保留该值（DND 结束仍不补弹），导入 JSON 时清空（视作重新开始）。
**验证**：core 新增 7 条 A2 用例（DND 作废、结束不补弹、不进汇总、暂停恢复、暂停错过、重复上限、旧数据 normalize）；自检注释掉作废判断后 1 条变红、恢复后全绿；应用级手测：DND 内 tick 写入 `voidedDate` 且无提醒窗，关掉 DND 重启仍不补弹（`count = 0`、无提醒窗）。

### 2.3 顺延横幅每天重复（语义）· 已修复 2026-12-07（原 §5.3）

**原问题**：rollover 每天把所有未完成任务的 `carriedReviewed` 无条件置 `false`，横幅天天出现；`keep` 又把 `carriedDays` 清零，导致“顺延 N 天”角标消失、次日变成新批次再提示。
**修复方式**：`carriedReviewed` 改为按旧值推算 `(task.carriedDays || 0) > 0`（首次顺延为 `false`，之后自动 `true`）；`keep` 只置 `carriedReviewed = true`，保留 `carriedDays` 与 `carriedFrom`；新增 `countUnreviewedCarried()` 作为 `publicState.carriedCount` 的唯一来源。
**验证**：core 新增 5 条 A3 用例（首次提示、第二天不提示、第三天不提示、keep 后不提示、已完成不计入）；应用级手测连续两天：第一天横幅“昨天还有 1 项未完成”+“顺延 1 天”，第二天无横幅 +“顺延 2 天”、`carriedFrom` 不变（`证据/P3/a3-day1-banner.png`、`证据/P3/a3-day2-no-banner.png`）。

### 2.4 不透明度状态不同步（体验）· 已修复 2026-12-07（原 §5.4）

**原问题**：`applyWindowOpacity()` 只 `setOpacity` + 防抖写盘，不推进 `rev`、不广播；渲染层 `state.window.opacity` 停在打开时的快照，关掉设置再打开滑杆回到旧值。
**修复方式**：新增 `window:opacity` 轻量事件通道（50ms 节流，只同步数值，**不推进 `rev`、不触发 `render()`**）；preload 新增 `onWindowOpacity` 并返回退订函数；`core.js` 新增 `DS.setWindowOpacity()`；`app.js` 订阅后写入状态并转给 `Panels.settings.onOpacity`；设置面板改为 `{ open, onOpacity, teardown }`，`open()` 开头先 `teardown()`，`Panels.close()` 与切到其它面板时也 `teardown()`。
**验证**：renderer 新增 6 条断言（状态 0.7、滑杆 70、标签 70%、`__renderCount` 不增长、关/开仍 70、关闭后退订不报错）；应用级手测：拖动前后 `__renderCount` 均为 1、列表 `scrollTop` 不变、重开与重启后仍 70%、`data.json` 落盘 0.7（`证据/P3/a4-settings-70.png`、`证据/P3/a4-after-restart.png`）。

## 3. 阶段 A 清单

| ID | 需求 | 验收标准 | 状态 |
| --- | --- | --- | --- |
| A1 | 归档日期改为任务来源日期（`carriedFrom`，兼容旧数据） | 跨天后整理归档，任务出现在昨天的记录；今日不产生 0/N 条目；补单测 | ✅ |
| A2 | 明确并实现 DND 语义 | DND 内到点不弹；DND 结束不补弹（按定案）；补 `planTick` 用例 | ✅ |
| A3 | 明确顺延横幅重复出现的预期 | 与规格一致；补 rollover/publicState 断言 | ✅ |
| A4 | 不透明度状态同步 | 调到 70% 后关/开设置仍是 70%；失焦/回焦不跳变 | ✅ |

## 4. 决策记录（实现时补充的细节，与原文不冲突）

- A1：`total` 收敛用条目内“全部归档条数”而非本批条数，保证重复归档同一日期时幂等；`done` 用 `max(原值, 实际未归档条数)`，只增不减。
- A2：作废判断放在 missed 分支之前（满足“当天不再参与任何提醒判定”，仍早于 `shouldFire`）。
- A2：`normalizeTask` 保留已有的 `voidedDate`，这样 DND 结束后同日重启应用也不会补弹；只把“导入 JSON”当作重新开始并清空它（满足“重新导入数据会清掉”）。
- A2：`preload.onWindowOpacity` 返回退订函数——原文给的订阅形状没有返回值，无法在 `teardown()` 时真正解除监听。
- A3：点“顺延”不再清零 `carriedDays`（保留角标，也是 A1 `carriedFrom` 的前提）；横幅消失后不再有整理页入口，属阶段 C 议题。
- A4：当前 `Panels.refreshActive()` 只重建记录/整理页，设置面板实际不会因 `rev` 重建；`open()` 开头仍先 `teardown()`，属防御式实现。

## 5. 证据清单

截图与驱动脚本（路径相对本文件）：

| 文件 | 证明的断言 |
| --- | --- |
| `证据/P3/a1-carried-panel.png` | A1：整理页列出昨天未完成的任务（承接面板内容正确） |
| `证据/P3/a1-history.png` | A1：归档后记录落在 12-06 / 12-05，12-07 不出现 0/N 空条目 |
| `证据/P3/a2-after-dnd.png` | A2：DND 内到点不弹并写入 `voidedDate`；关掉 DND 重启仍 `count = 0`、无提醒窗 |
| `证据/P3/a3-day1-banner.png` | A3：首次顺延时出现“昨天还有 1 项未完成”横幅、“顺延 1 天”角标 |
| `证据/P3/a3-day2-no-banner.png` | A3：第二天无横幅、“顺延 2 天”，`carriedFrom` 仍为 2026-12-06 |
| `证据/P3/a4-settings-70.png` | A4：拖到 70% 后设置页滑杆/标签为 70%，`__renderCount` 不增长 |
| `证据/P3/a4-after-restart.png` | A4：重启后不透明度仍 70%，`data.json` 落盘 0.7 |
| `证据/P3/verify.js` | CDP 驱动脚本（`a1`/`a2`/`a3`/`a4`/`old` 场景），可复现上述截图 |

手测与自检输出（`证据/P3/手测日志/`）：

| 文件 | 内容 |
| --- | --- |
| `a1-manual.txt` | A1 应用级手测：启动横幅、整理页条目、归档后 history |
| `a1-selfcheck-red.txt` | A1 自检：故意改坏后 4 条断言变红（`27 checks passed (with failures)`） |
| `a2-manual.txt` | A2 应用级手测：DND 内到点不弹、写入 `voidedDate`、`count = 0` |
| `a2-selfcheck-red.txt` | A2 自检：注释掉作废判断后 1 条断言变红（`42 checks passed (with failures)`） |
| `a3-manual.txt` | A3 连续两天手测：横幅、角标、`carriedDays` / `carriedFrom` |
| `a4-manual.txt` | A4 手测：拖动前/后 `renderCount`、滑杆 70%、`savedOpacity` |
| `old-data.txt` | 旧数据（缺 `carriedFrom` / `voidedDate`）启动后的 normalize 表现 |
| `final-test.txt` | P3 完成时全量测试：core 43 checks + renderer 17 passed |
| `dist.txt` | P3 后 `pnpm run dist` 成功产出 Setup / portable 1.0.1 |

## 6. 关联提交与回退

```
d84f7f9 docs: 补记 P3 后源码与已归档 1.0.1 产物的差异
08460d7 fix(A2): 导入数据时清掉当天的免打扰作废标记
a72dd44 docs: 标记 P3 阶段 A 完成，补决策记录与验证证据
874c5d6 fix(A4): 不透明度走 window:opacity 轻量事件通道，滑杆状态与窗口同步
acdf718 fix(A2): 免打扰作废当天提醒，tick 写回逻辑迁入 scheduler.applyTickPlan
db0687f fix(A3): 同一批顺延任务只提示一次，keep 保留 carriedDays/carriedFrom
6356c91 fix(A1): 归档计入任务来源日期 carriedFrom，批量归档按日期分组
```

范围：`git log --oneline 27d6284..HEAD`（`27d6284` 是 P3 开始前的发布归档说明提交）。回退 = revert 本阶段相关提交；数据 schema 未变（仍为 `version: 1`），旧数据可直接读取。
