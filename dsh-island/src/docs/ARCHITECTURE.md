# Deepseek Island 架构设计与开发思路文档

本文档全面阐述 **Deepseek Island (`v0.2.0`)** 与 **Harness IDE** 深度捆绑的完整开发思路、进程拓扑、模块划分、性能优化方案、Windows / Electron 45 工程约束与日常分级热重载指南。

> 若计划将本插件移植至其他 Agent 平台，请优先阅读 **[跨Agent移植与深度交接报告.md](file:///c:/Deepseek%20island/docs/%E8%B7%A8Agent%E7%A7%BB%E6%A4%8D%E4%B8%8E%E6%B7%B1%E5%BA%A6%E4%BA%A4%E6%8E%A5%E6%8A%A5%E5%91%8A.md)**，内含四层可移植边界拆分、全量协议契约、物理曲线数学公式与完整审美参数字典。

---

## 一、核心开发思路

Deepseek Island 的定位是 **“生长在 Windows 屏幕顶部、灵动岛形态的 Harness 原生分身与零损耗工作台”**，围绕四条工程主线演进：

### 1. 深度捆绑架构与零退避分级热重载
- **Host / UI Helper 双进程职责隔离**：
  - **Sidecar Host (`src/sidecar-host.mjs`)**：纯 Node.js 无头宿主，由 Harness 原生 Sidecar 机制拉起并托管生命周期（`restart_policy: "always"`），直接继承主程序注入的运行环境（`HARNESS_AGENTAPI_EXE`、`HARNESS_LS_ADDRESS`、`HARNESS_CSRF_TOKEN`、`HARNESS_PROJECT_ID`）。
  - **Electron UI Helper (`src/electron/main.mjs`)**：纯桌面表现层，使用独立 `--user-data-dir` 隔离配置文件，不持有后端凭证，专注负责透明置顶渲染、热区探测、全局快捷键、系统托盘、拖放接力以及附属视窗管理。
- **令牌化私有通信 + 抗断连看门狗（Watchdog）**：
  - Host 在 `127.0.0.1:0` 绑定临时端口并生成 32 字节加密随机 `CONTROL_TOKEN`，仅通过子进程环境变量传递给 Helper；[control-socket.mjs](file:///c:/Deepseek%20island/src/host/control-socket.mjs) 与 [host-client.mjs](file:///c:/Deepseek%20island/src/electron/host-client.mjs) 均采用手动行缓冲 NDJSON 解析，彻底杜绝 Node `readline` 在 Socket `ECONNRESET` 时向上抛出未捕获异常弹窗。
  - `!gotLock` 返回非零退出码 `2`，配合 `main.mjs` 瞬态网络错误守卫防止单实例锁死。
- **三级极速热重载通道**（绕开 Harness Sidecar 15~60s 崩溃退避）：
  - `POST /control {"action":"reload-ui"}`（~1ms）：直接对主岛与附属窗调用 `webContents.reloadIgnoringCache()`，并在 `did-finish-load` 自动重发 `host-ready`、`state`、图钉/悬停状态与已打开子面板恢复；主岛输入框通过 `sessionStorage` + `window.name` 回退保留未提交正文与光标选区。
  - `POST /control {"action":"restart-helper"}`（~0.3s）：仅通过 [helper-watchdog.mjs](file:///c:/Deepseek%20island/src/host/helper-watchdog.mjs) 优雅重建 Electron Helper 进程，`sidecar-host.mjs` 与会话全程不断线。
  - `POST /control {"action":"quit"}`：仅在修改后端 Host 代码时通知原生 Sidecar 重启。

### 2. 免 API Key 原生多模态、双车道会话与附件暂存链路
- **官方极速模型调度**：[constants.mjs](file:///c:/Deepseek%20island/src/shared/constants.mjs) 维护 `MODEL_REGISTRY`，默认调度 `Deepseek 4 Hydrogen` 低思考档（`deepseek-4-hydrogen-low`），支持热切 `Neon` / `Carbon`。
- **双车道会话枢纽（[session-hub.mjs](file:///c:/Deepseek%20island/src/host/session-hub.mjs) + [session-store.mjs](file:///c:/Deepseek%20island/src/shared/session-store.mjs)）**：
  - **持久统一主车道**：Chat、识屏助手、`chat` 模式文件分析与时间规划共享持久化 `conversationsByModel[modelId]` 与串行 FIFO 队列；`agentapi-core.mjs` 将单轮步骤缓存裁剪至 80 条并保留字节偏移增量续读。
  - **隔离临时车道**：`Task` 模式与电脑接管走内存态 `taskSession`，点击 `+`/重置会话仅清理临时车道而不覆盖统一主会话。
- **拖拽双区感应、托盘接力与异步安全暂存**：
  - 外部文件拖入灵动岛时展开为左右等分双区（[index.html](file:///c:/Deepseek%20island/src/electron/renderer/island/index.html) + [dropzone.js](file:///c:/Deepseek%20island/src/electron/renderer/island/modules/dropzone.js)），卡片内部子元素设 `pointer-events: none` 并以几何中线兜底消除边界闪烁。
  - **左侧「文件托盘」**：写入 [shelf-store.mjs](file:///c:/Deepseek%20island/src/shared/shelf-store.mjs) 并分裂展开左停靠托盘（[shelf-window.mjs](file:///c:/Deepseek%20island/src/electron/windows/shelf-window.mjs)），支持 5 列网格与局部 FLIP 动效（[shelf-motion.js](file:///c:/Deepseek%20island/src/electron/renderer/shelf/shelf-motion.js)）。按钮导入或拖入仅入托盘、**不会自动勾选**；在托盘单击选中才同步挂载为主岛输入框附件（至多 6 项，全选支持批量原生拖出；由 [attachment-layout.js](file:///c:/Deepseek%20island/src/electron/renderer/island/modules/attachment-layout.js) 与 [attachment-motion.js](file:///c:/Deepseek%20island/src/electron/renderer/island/modules/attachment-motion.js) 负责 1–3 行自适应混排与局部过渡）。
  - **右侧「读取思考」与附件发送**：经 [drop-stage.mjs](file:///c:/Deepseek%20island/src/shared/drop-stage.mjs) 异步串行安全复制至 `captures/drop-*`，并采用 `stagingGeneration` 代次号 + 附件 `Symbol` 令牌进行二次校验，彻底防止异步等待期间取消/改选导致的误发。

### 3. 零显存性能架构、双翼对称动效与视觉统一
- **零显存 / 低内存常驻**：主进程默认禁用 GPU 硬件加速（`app.disableHardwareAcceleration()`），禁用 `backdrop-filter` / `filter: blur` 与无限 60fps CSS 旋转渐变；[sparkle.js](file:///c:/Deepseek%20island/src/electron/renderer/island/modules/sparkle.js) 稳态降为静态帧、隐藏态回收为 `0×0`；隐藏的二级子面板满 `45s` 自动 `destroy()` 释放渲染进程。
- **双翼对称与同频物理弹簧（[morph.js](file:///c:/Deepseek%20island/src/electron/renderer/island/modules/morph.js) + [subpanel-motion.js](file:///c:/Deepseek%20island/src/electron/renderer/shared/subpanel-motion.js)）**：
  - 严守 `morph.js` 基线（SHA-256 `DFD3CCBB349847A021CA41ED979BABE00ADE84E322BE6C0714D5DD783C15EE6B`），胶囊↔主岛图标飞行交接由独立的 [logo-transfer.js](file:///c:/Deepseek%20island/src/electron/renderer/island/modules/logo-transfer.js) 追踪外壳进度执行。
  - 左右两翼（文件托盘 `preferredSide: 'left'`、时间规划备忘录 `preferredSide: 'right'`）共享 `padX: 36, padTop: 14, padBottom: 32` 与 `OPEN_R: 34px`；左右水平分裂起点固定 `ty: 0` 严密齐平顶边，最小宽度同锁 `466px`（托盘高度 `296..560`，备忘录 `336..656`）。
  - 文件托盘统一使用与主岛一致的黑曜石紫靛视觉体系（`#141419 -> #101015`）及克制紫靛玻璃选中态，无冗余勾选角标与计数胶囊。
- **双模块主岛、品牌液态变形与极简通知胶囊**：
  - 主岛在 `deepseek`（`432×378`）与 `harness`（`432×436`）间通过 [brand-morph.js](file:///c:/Deepseek%20island/src/electron/renderer/island/modules/brand-morph.js) 单 RAF + 48 点 SVG 重采样 + 五次平滑阻尼曲线 + 等阿尔法交叉混合完成 750ms 液态过渡；配套 [harness-deck.js](file:///c:/Deepseek%20island/src/electron/renderer/island/modules/harness-deck.js) 管理动态窗口选择器。
  - 通知胶囊（[toast.js](file:///c:/Deepseek%20island/src/electron/renderer/island/modules/toast.js) + [pill-toast.css](file:///c:/Deepseek%20island/src/electron/renderer/island/styles/pill-toast.css)）统一收敛为 **2.8 秒（`2800ms`）**，仅保留左侧 Logo 外圈环形倒计时，移除悬停暂停与底部直线条，并采用上下完全对称、从左向右柔和衰减的水平线性渐变背景。
- **HARNESS 前台自动隐藏内部开关**：[main.mjs](file:///c:/Deepseek%20island/src/electron/main.mjs) 提供纯代码/环境变量内部开关 `AUTO_HIDE_ON_HARNESS_FOREGROUND`（默认关闭，`DSH_ISLAND_AUTO_HIDE_ON_HARNESS=1` 可重新启用）。

---

## 二、进程拓扑与通信链路

```mermaid
flowchart LR
  HARNESS["Harness IDE / Language Server"] -->|Sidecar 启动 + env 注入| ENTRY["sidecars/island/entry.mjs"]
  ENTRY --> HOST["Sidecar Host (src/sidecar-host.mjs)"]
  HARNESS -->|Hooks: SessionStart/PreInvocation/PostToolUse/Stop| HOOK["src/hook-reporter.mjs"]
  HARNESS -->|MCP stdio| MCP["src/mcp-server.mjs"]
  HOOK -->|HTTP 127.0.0.1:47891| HTTP["host/http-bridge.mjs"]
  MCP -->|HTTP 127.0.0.1:47891 / 拉起| HTTP
  HOST --> CORE["host/agentapi-core.mjs (增量 JSONL + 80步裁剪)"]
  HOST --> HUB["host/session-hub.mjs (双车道会话 + FIFO 队列)"]
  HOST --> AGENT["host/agent-bridge.mjs (对话 + 识屏 + 附件/拖入读取)"]
  HOST --> PLANNER["host/planner-bridge.mjs (增量补丁 + 跨模块同步)"]
  AGENT <-->|planner-patch| PLANNER
  AGENT --> HUB
  PLANNER --> HUB
  HUB --> CORE
  CORE -->|execFile agentapi & 90ms 增量轮询| HARNESS
  HOST --> WD["host/helper-watchdog.mjs (崩溃退避 + 无退避 restart-helper)"]
  WD -->|spawn + 独立 user-data-dir| MAIN["Electron Main (src/electron/main.mjs)"]
  HOST <-->|Loopback 安全NDJSON + 32B Token| MAIN
  MAIN -->|DesktopCapturer / drop-stage| CAP["c:/Deepseek island/captures/"]
  MAIN <-->|contextBridge IPC| UI["灵动岛主视窗 (index.html + modules/*)"]
  MAIN <-->|shelfWindowManager left| SUI["文件托盘左翼视窗 (shelf.html)"]
  MAIN <-->|plannerWindowManager right| PUI["时间规划右翼视窗 (planner.html)"]
```

---

## 三、项目目录与模块清单

### 1. 插件声明、配置、自动化回归与脚本
| 路径 | 职责说明 |
| :--- | :--- |
| [package.json](file:///c:/Deepseek%20island/package.json) | 工程元信息与脚本（`start`、`helper`、`mcp`、`sync-plugin`、`check`、`test:regression`） |
| [plugin.json](file:///c:/Deepseek%20island/plugin.json) | Harness 插件清单（`dsh-island v0.2.0`） |
| [hooks.json](file:///c:/Deepseek%20island/hooks.json) | Harness 生命周期 Hook 注册（仅上报状态，绝不干扰权限决策） |
| [mcp_config.json](file:///c:/Deepseek%20island/mcp_config.json) | 注册 `dsh-island`、`agent-desktop`（无头 UIA）与 `agent-desktop-headed`（物理键鼠）三大 MCP Server |
| [sidecars/island/sidecar.json](file:///c:/Deepseek%20island/sidecars/island/sidecar.json) | 原生 Sidecar 配置（`restart_policy: "always"` + `agent_permissions` 对 `captures/` 与 `skills/` 预授权） |
| [sidecars/island/entry.mjs](file:///c:/Deepseek%20island/sidecars/island/entry.mjs) | 规避路径空格的 Sidecar 启动转发器 |
| [skills/dsh-island/SKILL.md](file:///c:/Deepseek%20island/skills/dsh-island/SKILL.md) | 主插件技能与 MCP 工具说明 |
| [skills/island-chat/SKILL.md](file:///c:/Deepseek%20island/skills/island-chat/SKILL.md) | 统一主会话对话/文件读取响应规范及对话内 `planner-patch` 跨模块同步协议 |
| [skills/island-screen-sense/SKILL.md](file:///c:/Deepseek%20island/skills/island-screen-sense/SKILL.md) | 识屏意图推理规范（支持 `chat`/`task`/`planner` 三类动作建议） |
| [skills/island-planner/SKILL.md](file:///c:/Deepseek%20island/skills/island-planner/SKILL.md) | 时间规划备忘录增量 JSON 补丁提取与时间换算规范 |
| [skills/island-takeover/SKILL.md](file:///c:/Deepseek%20island/skills/island-takeover/SKILL.md) | HARNESS 电脑接管极速执行规范（延迟 MCP `call_mcp_tool` 直连、禁默认截屏、首轮并行与 `desktop_batch` 合批） |
| [scripts/sync-plugin.mjs](file:///c:/Deepseek%20island/scripts/sync-plugin.mjs) | 将插件声明、MCP、Sidecar、全部 5 个 Skills 与核心文档同步至 `~/.deepseek/config/plugins/dsh-island/` |
| [scripts/check-all.mjs](file:///c:/Deepseek%20island/scripts/check-all.mjs) | 遍历 `src/`、`scripts/`、`sidecars/` 执行 `node --check` 语法校验 |
| [scripts/test-regression.mjs](file:///c:/Deepseek%20island/scripts/test-regression.mjs) | 隔离临时目录（不触碰真实配置与端口）拉起 Electron 关键交互回归套件（6 组用例） |
| [scripts/bench-performance.mjs](file:///c:/Deepseek%20island/scripts/bench-performance.mjs) | 单文件与 6 文件（144 MiB）异步暂存耗时与事件循环延迟基准测试 |

### 2. 共享层与 Sidecar Host 后端
| 路径 | 职责说明 |
| :--- | :--- |
| [src/shared/constants.mjs](file:///c:/Deepseek%20island/src/shared/constants.mjs) | 跨进程共享常量：HTTP 端口、`DATA_DIR`、`CAPTURES_DIR`、`SKILL_PATHS`、模型注册表、交互模式 |
| [src/shared/preferences.mjs](file:///c:/Deepseek%20island/src/shared/preferences.mjs) | 读写用户偏好（`interactionMode`）至 `plugin_data/dsh-island/preferences.json` |
| [src/shared/session-store.mjs](file:///c:/Deepseek%20island/src/shared/session-store.mjs) | 持久化统一主会话（按模型索引 `conversationsByModel`、`loadedSkills` 缓存） |
| [src/shared/planner-store.mjs](file:///c:/Deepseek%20island/src/shared/planner-store.mjs) | 读写时间规划待办至 `planner.json`，提供增量合并与紧凑索引 |
| [src/shared/shelf-store.mjs](file:///c:/Deepseek%20island/src/shared/shelf-store.mjs) | 读写文件托盘暂存条目至 `shelf.json`：路径去重、类型分类与存在性刷新 |
| [src/shared/drop-stage.mjs](file:///c:/Deepseek%20island/src/shared/drop-stage.mjs) | 外部拖入/勾选文件异步安全暂存至 `captures/drop-*`（25MiB/6文件上限、目录结构提取、旧副本裁剪） |
| [src/sidecar-host.mjs](file:///c:/Deepseek%20island/src/sidecar-host.mjs) | Sidecar Host 编排入口：旧宿主平滑接管、消息分发与优雅退出 |
| [src/host/agentapi-core.mjs](file:///c:/Deepseek%20island/src/host/agentapi-core.mjs) | **移植替换边界**：`agentapi` CLI 安全调用、字节偏移增量读取与 80 步历史裁剪 |
| [src/host/session-hub.mjs](file:///c:/Deepseek%20island/src/host/session-hub.mjs) | 双车道会话枢纽：90ms 高速轮询、串行 FIFO 队列与缓存修剪 |
| [src/host/agent-bridge.mjs](file:///c:/Deepseek%20island/src/host/agent-bridge.mjs) | 常规对话、识屏助手、`analyzeFiles()` 与 `submitChat()` 调度器，发射标准 `agent_event` |
| [src/host/prompts/chat-parsers.mjs](file:///c:/Deepseek%20island/src/host/prompts/chat-parsers.mjs) | 拖入文件读取提示词、识屏结构化 JSON 解析与对话内 `planner-patch` 抽取 |
| [src/host/prompts/takeover-prompt.mjs](file:///c:/Deepseek%20island/src/host/prompts/takeover-prompt.mjs) | 「电脑接管」极速内联提示词与 `agent-desktop` 工具中文标签映射表 |
| [src/host/planner-bridge.mjs](file:///c:/Deepseek%20island/src/host/planner-bridge.mjs) | 时间规划增量补丁解析、跨模块同步与状态广播 |
| [src/host/control-socket.mjs](file:///c:/Deepseek%20island/src/host/control-socket.mjs) | Loopback 随机端口 + 32B `timingSafeEqual` Token 鉴权 + 抗 `ECONNRESET` 手动 NDJSON 帧解析 |
| [src/host/helper-watchdog.mjs](file:///c:/Deepseek%20island/src/host/helper-watchdog.mjs) | Electron UI Helper 拉起、崩溃退避重启与无退避极速 `restart()` |
| [src/host/http-bridge.mjs](file:///c:/Deepseek%20island/src/host/http-bridge.mjs) | `127.0.0.1:47891` HTTP 服务（`/health`、`/status`、`/notify`、`/control`） |
| [src/launcher.mjs](file:///c:/Deepseek%20island/src/launcher.mjs) | 供 MCP 调用的跨入口健康检查与拉起工具 |
| [src/mcp-server.mjs](file:///c:/Deepseek%20island/src/mcp-server.mjs) | 暴露 `island_launch`、`island_notify`、`island_set_status`、`island_control` |
| [src/hook-reporter.mjs](file:///c:/Deepseek%20island/src/hook-reporter.mjs) | Harness Hooks 毫秒级状态上报器 |

### 3. Electron 主进程与分治渲染层
> 快速按功能定位小模块请先查阅 **[docs/FEATURE-MAP.md](file:///c:/Deepseek%20island/docs/FEATURE-MAP.md)**。

| 路径 | 职责说明 |
| :--- | :--- |
| [src/electron/main.mjs](file:///c:/Deepseek%20island/src/electron/main.mjs) | Electron Helper 主入口：窗口创建、Zero-VRAM 开关与附属视窗协同 |
| [src/electron/main/cursor-tracker.mjs](file:///c:/Deepseek%20island/src/electron/main/cursor-tracker.mjs) | 自适应 28ms/110ms 光标热区追踪（`edge-peek` / `always-pill` 与附属视窗联合防抖） |
| [src/electron/main/tray-shortcuts.mjs](file:///c:/Deepseek%20island/src/electron/main/tray-shortcuts.mjs) | 全局快捷键（`Alt+Space` 等）与系统托盘动态菜单 |
| [src/electron/main/control-actions.mjs](file:///c:/Deepseek%20island/src/electron/main/control-actions.mjs) | 控制动作分发与 `reload-ui` 双窗毫秒级热刷新恢复 |
| [src/electron/main/ipc-handlers.mjs](file:///c:/Deepseek%20island/src/electron/main/ipc-handlers.mjs) | 全部 `ipcMain` 注册：主岛/电脑接管、时间规划、文件托盘与附件并发校验 |
| [src/electron/host-client.mjs](file:///c:/Deepseek%20island/src/electron/host-client.mjs) | Helper 侧安全 NDJSON 客户端与宿主断连 Watchdog |
| [src/electron/platform/win32-bridge.mjs](file:///c:/Deepseek%20island/src/electron/platform/win32-bridge.mjs) | 32×32 四色托盘图标像素合成、无痕截屏（`1280px/Q72`）与前景监听 |
| [src/electron/platform/desktop-windows.mjs](file:///c:/Deepseek%20island/src/electron/platform/desktop-windows.mjs) | 基于 `desktopCapturer` 的桌面实时窗口枚举、`w-<hwnd>` ID 映射、应用图标与 Q72 缩略图采集 |
| [src/electron/windows/subpanel-window.mjs](file:///c:/Deepseek%20island/src/electron/windows/subpanel-window.mjs) | 通用二级附属视窗管理器：左右对称停靠、45s 闲置销毁、联合保活与点击穿透 |
| [src/electron/windows/shelf-window.mjs](file:///c:/Deepseek%20island/src/electron/windows/shelf-window.mjs) | 左翼「文件托盘」管理器（`466×560`、同步 `getDragIconSync` 与缩略图预热） |
| [src/electron/windows/planner-window.mjs](file:///c:/Deepseek%20island/src/electron/windows/planner-window.mjs) | 右翼「时间规划备忘录」管理器（`466×656`、位置记忆与常态化置顶） |
| [src/electron/preload/island.cjs](file:///c:/Deepseek%20island/src/electron/preload/island.cjs) | 主岛安全 IPC 桥（含桌面窗口枚举、电脑接管与附件选择同步） |
| [src/electron/preload/shelf.cjs](file:///c:/Deepseek%20island/src/electron/preload/shelf.cjs) | 文件托盘安全 IPC 桥与同步原生拖出接力 |
| [src/electron/preload/planner.cjs](file:///c:/Deepseek%20island/src/electron/preload/planner.cjs) | 时间规划备忘录安全 IPC 桥 |
| [src/electron/renderer/shared/markdown.js](file:///c:/Deepseek%20island/src/electron/renderer/shared/markdown.js) | 安全轻量 Markdown 渲染器 |
| [src/electron/renderer/shared/subpanel-motion.js](file:///c:/Deepseek%20island/src/electron/renderer/shared/subpanel-motion.js) | 双翼二级视窗通用弹簧（展开 `ty: 0` 顶边齐平、`--target-h` 防抽搐、`OPEN_R: 34`） |
| [src/electron/renderer/island/index.html](file:///c:/Deepseek%20island/src/electron/renderer/island/index.html) | 主岛多态视图、左右双区 Dropzone、指令菜单与 HARNESS 接管中控台 DOM |
| [src/electron/renderer/island/styles/](file:///c:/Deepseek%20island/src/electron/renderer/island/styles/base.css) | 7 份作用域样式：`base.css`、`pill-toast.css`、`expanded.css`、`chat.css`、`composer.css`、`harness-deck.css`、`harness-popover.css` |
| [src/electron/renderer/island/island.js](file:///c:/Deepseek%20island/src/electron/renderer/island/island.js) | 主岛核心控制器：状态机、热刷新草稿恢复、指令菜单、多行与附件联动 |
| [src/electron/renderer/island/modules/morph.js](file:///c:/Deepseek%20island/src/electron/renderer/island/modules/morph.js) | **基线引擎**：带样式脏值缓存的锁相单进度弹簧形变引擎 |
| [src/electron/renderer/island/modules/logo-transfer.js](file:///c:/Deepseek%20island/src/electron/renderer/island/modules/logo-transfer.js) | 胶囊↔主岛双向品牌图标飞行交接控制器 |
| [src/electron/renderer/island/modules/brand-morph.js](file:///c:/Deepseek%20island/src/electron/renderer/island/modules/brand-morph.js) | 750ms 单 RAF SVG 轮廓液态变形（48 点重采样 + 五次阻尼）与等阿尔法混合引擎 |
| [src/electron/renderer/island/modules/attachment-layout.js](file:///c:/Deepseek%20island/src/electron/renderer/island/modules/attachment-layout.js) | 主岛 1–3 行附件（至多 6 项）代价最优化混排布局器 |
| [src/electron/renderer/island/modules/attachment-motion.js](file:///c:/Deepseek%20island/src/electron/renderer/island/modules/attachment-motion.js) | 附件卡片局部坐标 FLIP 动画与退场 ghost 控制器 |
| [src/electron/renderer/island/modules/sparkle.js](file:///c:/Deepseek%20island/src/electron/renderer/island/modules/sparkle.js) | 20fps 形变 / 0fps 稳态 / `0×0` 休眠回收星尘 Canvas |
| [src/electron/renderer/island/modules/toast.js](file:///c:/Deepseek%20island/src/electron/renderer/island/modules/toast.js) | 2.8 秒通知胶囊控制器（仅 Logo 外圈环形倒计时，无悬停暂停与直线条） |
| [src/electron/renderer/island/modules/dropzone.js](file:///c:/Deepseek%20island/src/electron/renderer/island/modules/dropzone.js) | 外部文件拖入双区分流与看门狗控制器 |
| [src/electron/renderer/island/modules/harness-deck.js](file:///c:/Deepseek%20island/src/electron/renderer/island/modules/harness-deck.js) | HARNESS 三分区接管中控台与动态桌面缩略图二级菜单控制器 |
| [src/electron/renderer/island/modules/chat-feed.js](file:///c:/Deepseek%20island/src/electron/renderer/island/modules/chat-feed.js) | 对话流、识屏意图卡片与 `onAgentEvent` 全事件调度 |
| [src/electron/renderer/island/modules/planner-mini.js](file:///c:/Deepseek%20island/src/electron/renderer/island/modules/planner-mini.js) | 底栏时间进度条与手动/识屏分裂按钮控制器 |
| [src/electron/renderer/shelf/](file:///c:/Deepseek%20island/src/electron/renderer/shelf/shelf.html) | 左翼文件托盘视图（`shelf.html` / `shelf.css` / `shelf.js` / `shelf-motion.js`） |
| [src/electron/renderer/planner/planner.js](file:///c:/Deepseek%20island/src/electron/renderer/planner/planner.js) | 右翼时间规划核心控制器、自适应高度与 `modules/progress-stage.js`、`modules/schedule-views.js` |
| [src/electron/renderer/planner/styles/](file:///c:/Deepseek%20island/src/electron/renderer/planner/styles/base.css) | 时间规划 5 份作用域样式：`base.css`、`atmosphere.css`、`header-nav.css`、`progress-bar.css`、`schedule.css` |

---

## 四、Windows 与 Electron 45 关键工程约束（防踩坑清单）

1. **严禁运行时动态修改 `setFocusable()`**：在 Windows 下对透明无边框窗口切换会触发 `SWP_FRAMECHANGED` 产生白边系统标题栏。所有透明窗创建时即固定 `focusable: true`、`thickFrame: false`、`roundedCorners: false`、`setMenu(null)`、`blur` 时 `±1px` 刷新。
2. **Electron 32+/45 拖放规范**：
   - `File.path` 已移除，必须通过 Preload 的 `webUtils.getPathForFile(file)` 解析本地路径。
   - `event.sender.startDrag()` 必须同步传入非空 `NativeImage` 图标，不可在此期间 `await` 异步生成图标。
3. **Node 22+ `readline` 与 Socket `ECONNRESET`**：禁止将未单独绑定 `'error'` 的 `readline.createInterface({ input: socket })` 用于进程间 Socket，必须使用带 `error` 保护与单实例非零退出的自定义 NDJSON 缓冲。
4. **折叠抽屉禁止对列表项使用 `scrollIntoView()`**：容器设 `overflow: hidden` 且正在高度动画时，`Element.scrollIntoView()` 会连带把外框视窗向上卷偏，必须改用限定在内部滚动容器上的 `scrollTo()`。
5. **外部文件读取沙盒**：`sidecar.json` 仅预授权 `captures/` 与 `skills/`；让 Harness 读取桌面拖入或托盘勾选的文件前必须先经 `drop-stage.mjs` 异步暂存入 `captures/drop-*`。
6. **Sidecar 禁止监听 `stdin` EOF**：宿主由 Harness 拉起时 `stdin` 关闭，监听 `end` 会导致秒退；Windows PowerShell 下统一使用 `npm.cmd` 与 `;`。

---

## 五、日常维护与分级热重载指南

- **修改任意前端页面 (`src/electron/renderer/**`)**：`reload-ui`（自动保留/恢复未提交草稿与选区）。
- **修改 Electron 主进程 (`src/electron/*.mjs` / `*.cjs` / `src/shared/*`)**：`restart-helper`（~0.3s 仅重建 Helper）。
- **修改 Sidecar Host 后端 (`src/sidecar-host.mjs` / `src/host/*`)**：`quit` 交由原生 Sidecar 拉起。
- **全量语法自检**：`npm.cmd run check`
- **隔离 Electron 关键交互回归**：`npm.cmd run test:regression`
- **同步插件与文档到全局配置**：`npm.cmd run sync-plugin`
