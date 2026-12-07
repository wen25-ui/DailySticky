# DailySticky

Windows 桌面便签式每日任务清单。常驻桌面、勾选即消、可给任务设时间窗并到点提醒。单机离线，数据只存在本机。

> 当前功能矩阵、验收对照与后续路线图见 [开发进度与需求.md](开发进度与需求.md)。

![主界面](docs/screenshot-main.png)

## 功能

- **置顶便签小窗**：可拖动、可改大小，收进托盘，`Ctrl+Alt+Q` 随时呼出
- **勾选即消**：勾选后划线淡出移入「今日已完成」，5 秒内可撤销（`Ctrl+Z`）
- **任务级时间窗**：给任务设置 `14:00–15:00`，到点右下角弹出提醒，可「完成 / 稍后 5 分钟 / 关闭」
- **提醒护栏**：免打扰时段、临时静音、重复次数上限、错过的提醒合并成一条
- **每日记录**：跨天自动归档已完成项，未完成项自动顺延并标注天数，也可手动「归档 / 顺延 / 删除」
- **任务备注**：行尾按钮展开写补充说明（≤500 字），随任务顺延与归档，记录页可查看，导出带备注列
- **桌面快捷方式**：安装版由安装程序创建；绿色版首次运行会在便签里询问一次，也可在托盘菜单或设置里随时创建
- **本地数据**：默认 `%APPDATA%\DailySticky\`，写入原子化，保留最近 7 天备份

## 快速开始

```bash
pnpm install          # 安装依赖（会自动下载 Electron 二进制）
pnpm run dev          # 开发模式启动
pnpm test             # 语法检查 + 主进程逻辑测试 + 渲染层 DOM 测试
pnpm run test:core    # 只跑主进程纯函数测试
pnpm run test:renderer# 只跑渲染层测试（会启动一个隐藏的 Electron 窗口）
pnpm run dist         # 打包出安装版 + 绿色版 exe
```

> 国内网络建议保留仓库里的 `.npmrc`（已配置 electron 与 electron-builder 的 npmmirror 镜像）。
> pnpm 10+ 默认拦截依赖的安装脚本，需要在 `pnpm-workspace.yaml` 中放行 `electron`；本仓库已配置
> （pnpm 10 用 `onlyBuiltDependencies`，pnpm 11+ 用 `allowBuilds`，两种写法都已保留）。
>
> `pnpm run dev` 使用独立开发 profile（`%APPDATA%\DailySticky\dev\`）：不会读写安装版的真实数据，
> 也不会被安装版的单实例锁挡住，两个版本可以同时运行。同时运行时只有一个能拿到 `Ctrl+Alt+Q`，
> 另一个会自动回退到备用热键（可在各自设置里改回）。
>
> 首次 `pnpm run dist` 会下载 Electron 与 NSIS（仓库已配 npmmirror 镜像，完整命令与环境变量见 `接管报告.md`）。
> Windows 未开启开发者模式时，electron-builder 解压 winCodeSign 会因 macOS 符号链接权限失败；
> 处理办法同样见 `接管报告.md`。

## 打包产物

`pnpm run dist` 后在 `dist/` 生成（文件名带当前 `package.json` 版本号，当前为 1.1.0）：

| 文件 | 说明 |
| --- | --- |
| `DailySticky.Setup.<version>.exe` | NSIS 安装版，可选安装目录，自动创建快捷方式 |
| `DailySticky.<version>.portable.exe` | 绿色版，双击即用，无需安装 |

两个产物都自带运行环境，接收方电脑不需要安装 Node、.NET 或任何运行时。

**对外交付**由 `pnpm run release:stage` 按版本归档到 `release/v<version>/`，与 `使用说明.txt`、校验文件一起发出：

```
release/
├─ v1.1.0/
│  ├─ DailySticky.Setup.1.1.0.exe       ← 发给别人的就是这一个
│  ├─ DailySticky.1.1.0.portable.exe
│  ├─ 使用说明.txt
│  ├─ CHANGELOG.md
│  ├─ RELEASE.md
│  └─ SHA256SUMS.txt
├─ v1.0.0/                               ← 1.0.0 存量安装备份（回退用）
├─ LATEST.txt
└─ README.md
```

版本号规则、发布步骤、源码/安装版/数据回退见 [docs/发布与回退.md](docs/发布与回退.md)，
每个版本改了什么见 [CHANGELOG.md](CHANGELOG.md)。

## 数据位置

| 场景 | 路径 |
| --- | --- |
| 默认（安装版 / 绿色版） | `%APPDATA%\DailySticky\data.json` |
| 开发版（`pnpm run dev`） | `%APPDATA%\DailySticky\dev\data.json` |
| 绿色版便携模式 | exe 同目录下存在 `portable.flag` 文件或 `data\` 文件夹时，数据写到 `data\` |

备份文件在 `backups\`，`data.prev.json` 是上一次写入的副本；`data.json` 损坏时会自动回退。
Chromium 的缓存（`Cache\`、`Local Storage\` 等）被隔离在 `runtime\` 子目录里（开发版为
`dev\runtime\`），扫描数据目录时可以看到但不必关心。想清空开发环境，删掉 `%APPDATA%\DailySticky\dev\` 即可。

## 目录结构

```
src/
├─ main/
│  ├─ main.js       应用生命周期、托盘、热键、IPC、提醒队列
│  ├─ window.js     主窗口与提醒窗的创建、位置恢复
│  ├─ store.js      数据读写、原子写入、备份恢复、字段清洗
│  ├─ scheduler.js  时间窗判定（纯函数，可单测）
│  └─ rollover.js   跨天归档与顺延（纯函数，可单测）
├─ preload/preload.js   contextBridge 白名单 API
└─ renderer/
   ├─ index.html / remind.html
   ├─ styles/  base.css · sticky.css · remind.css
   └─ js/      core.js · rows.js · tasks.js · settings.js · panels.js · app.js · remind.js

test/
├─ core.test.js        主进程纯函数测试（node 直接跑）
├─ renderer/main.js    用隐藏 Electron 窗口跑渲染层测试
├─ renderer/cases.js   在真实渲染进程里执行的 DOM 断言
└─ harness/preload.js  window.ds 的测试桩
```

渲染层用普通 `<script>` + 全局命名空间（`window.DS` / `window.Panels`），没有打包器。
`app.js` 只做 bootstrap（≤60 行，不创建任何 DOM），其余职责按文件拆分：

| 文件 | 职责 |
| --- | --- |
| `core.js` | 状态、`render()` 调度、keyed 逐行更新、面板开关、IME 守卫 |
| `rows.js` | 单行 DOM 构建与增量 patch、行内标题编辑、行内时间窗编辑器 |
| `tasks.js` | 新增、勾选/删除（数据先行）、撤销条、拖拽排序 |
| `settings.js` | 设置面板 |
| `panels.js` | 面板外壳、每日记录、整理昨天 |
| `app.js` | bootstrap：绑事件、订阅状态、定时器 |

## 开发辅助

| 命令 / 环境变量 | 作用 |
| --- | --- |
| `DS_DATA_DIR=<dir>` | 指定数据目录，避免污染真实数据 |
| `DS_DEBUG=1` | 把渲染进程控制台输出转发到主进程日志 |
| `--screenshot=out.png` | 渲染主窗口并截图后退出 |
| `--screenshot=out.png --open=settings` | 打开指定面板后截图（`settings`/`history`/`carried`） |
| `--screenshot=out.png --shot-window=remind` | 截取提醒窗 |
| `--make-shortcut` | 创建桌面快捷方式、打印结果并退出（验证用） |
| `node scripts/seed-demo.js <dir>` | 写入演示数据 |
| `node scripts/e2e-reminder.js <dir> 6` | 生成 6 秒后触发的提醒，用于端到端验证 |
| `python scripts/make_icon.py` | 重新生成 `assets/` 下的图标（需要 Python 3 + Pillow） |

> 在同时设置了 `ELECTRON_RUN_AS_NODE=1` 的终端里启动 Electron 会退化成 Node 进程，需要先 `Remove-Item Env:ELECTRON_RUN_AS_NODE`。

## 界面与交互约定

- **字号只有 5 档**：`--fs-micro / --fs-meta / --fs-body / --fs-title / --fs-toast`（见 `styles/base.css`），组件里不要再写死 `font-size: 13px` 这类值
- **时间窗不支持跨天**：结束时间必须晚于开始时间；UI 会拦截并提示，历史脏数据在加载时会被清洗成单点提醒
- **编辑标题是双击**：单击不会进入编辑、也不会选中，避免和拖拽冲突
- **提醒窗不抢焦点**：用 `showInactive()` 弹出，键盘只在点过窗口之后生效（Enter 完成 / S 稍后 / Esc 关闭）

## 已知限制

- 安装包未做代码签名：首次运行会触发 SmartScreen 提示，需点「更多信息 → 仍要运行」。彻底消除需要购买代码签名证书。
- 部分杀软可能对未签名的打包产物误报，压缩成 zip 分发可降低概率。
- 仅支持 Windows 10 1809+ / Windows 11 x64。

## License

MIT
