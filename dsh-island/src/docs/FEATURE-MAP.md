# Deepseek Island 功能定位地图 (AI Context Index)

> **用法**：改动某一功能时，只需按本表读取对应的 **2–4 个小模块**，无需扫描整个仓库；改完按末尾对应通道热刷新即可。
> **跨 Agent 移植必读**：完整架构拆分、协议契约、曲线公式、全量参数与视觉 Token 请直接查阅 **[跨Agent移植与深度交接报告.md](file:///c:/Deepseek%20island/docs/%E8%B7%A8Agent%E7%A7%BB%E6%A4%8D%E4%B8%8E%E6%B7%B1%E5%BA%A6%E4%BA%A4%E6%8E%A5%E6%8A%A5%E5%91%8A.md)**。

| 功能域 | 需要读取的文件（仅 2–4 个） | 热重载通道 |
| :--- | :--- | :--- |
| **主岛形态、热区穿透与托盘快捷键** | [main.mjs](file:///c:/Deepseek%20island/src/electron/main.mjs)、[cursor-tracker.mjs](file:///c:/Deepseek%20island/src/electron/main/cursor-tracker.mjs)、[tray-shortcuts.mjs](file:///c:/Deepseek%20island/src/electron/main/tray-shortcuts.mjs)、[island.js](file:///c:/Deepseek%20island/src/electron/renderer/island/island.js) | Main 改 `restart-helper` / UI 改 `reload-ui` |
| **物理弹簧形变、星尘粒子与图标交接** | [morph.js](file:///c:/Deepseek%20island/src/electron/renderer/island/modules/morph.js)（基线禁改）、[logo-transfer.js](file:///c:/Deepseek%20island/src/electron/renderer/island/modules/logo-transfer.js)、[sparkle.js](file:///c:/Deepseek%20island/src/electron/renderer/island/modules/sparkle.js)、[base.css](file:///c:/Deepseek%20island/src/electron/renderer/island/styles/base.css) | `reload-ui` (~1ms) |
| **对话流、识屏卡片与文件分析解析** | [chat-feed.js](file:///c:/Deepseek%20island/src/electron/renderer/island/modules/chat-feed.js)、[chat.css](file:///c:/Deepseek%20island/src/electron/renderer/island/styles/chat.css)、[chat-parsers.mjs](file:///c:/Deepseek%20island/src/host/prompts/chat-parsers.mjs)、[agent-bridge.mjs](file:///c:/Deepseek%20island/src/host/agent-bridge.mjs) | Host 改 `quit` / UI 改 `reload-ui` |
| **输入框附件混排、局部 FLIP、指令菜单与草稿保留** | [attachment-layout.js](file:///c:/Deepseek%20island/src/electron/renderer/island/modules/attachment-layout.js)、[attachment-motion.js](file:///c:/Deepseek%20island/src/electron/renderer/island/modules/attachment-motion.js)、[composer.css](file:///c:/Deepseek%20island/src/electron/renderer/island/styles/composer.css)、[island.js](file:///c:/Deepseek%20island/src/electron/renderer/island/island.js) | `reload-ui` (~1ms) |
| **HARNESS 中控台、窗口缩略图选择与电脑接管** | [harness-deck.js](file:///c:/Deepseek%20island/src/electron/renderer/island/modules/harness-deck.js)、[harness-popover.css](file:///c:/Deepseek%20island/src/electron/renderer/island/styles/harness-popover.css)、[desktop-windows.mjs](file:///c:/Deepseek%20island/src/electron/platform/desktop-windows.mjs)、[takeover-prompt.mjs](file:///c:/Deepseek%20island/src/host/prompts/takeover-prompt.mjs) | 同上 + `skills/island-takeover/SKILL.md` |
| **Deepseek ↔ HARNESS 品牌液态变形动画** | [brand-morph.js](file:///c:/Deepseek%20island/src/electron/renderer/island/modules/brand-morph.js)、[harness-deck.css](file:///c:/Deepseek%20island/src/electron/renderer/island/styles/harness-deck.css)、[expanded.css](file:///c:/Deepseek%20island/src/electron/renderer/island/styles/expanded.css) | `reload-ui` (~1ms) |
| **通知胶囊（2.8s 环形）与外部文件拖拽双区** | [toast.js](file:///c:/Deepseek%20island/src/electron/renderer/island/modules/toast.js)、[dropzone.js](file:///c:/Deepseek%20island/src/electron/renderer/island/modules/dropzone.js)、[pill-toast.css](file:///c:/Deepseek%20island/src/electron/renderer/island/styles/pill-toast.css)、[drop-stage.mjs](file:///c:/Deepseek%20island/src/shared/drop-stage.mjs) | UI 改 `reload-ui` / Shared 改 `restart-helper` |
| **时间规划右翼面板与 24h 便签光影** | [planner.js](file:///c:/Deepseek%20island/src/electron/renderer/planner/planner.js)、[progress-stage.js](file:///c:/Deepseek%20island/src/electron/renderer/planner/modules/progress-stage.js)、[schedule-views.js](file:///c:/Deepseek%20island/src/electron/renderer/planner/modules/schedule-views.js)、[planner/styles/](file:///c:/Deepseek%20island/src/electron/renderer/planner/styles/progress-bar.css) | UI 改 `reload-ui` / Host 见 [planner-bridge.mjs](file:///c:/Deepseek%20island/src/host/planner-bridge.mjs) |
| **底栏时间进度条与手动/识屏开关** | [planner-mini.js](file:///c:/Deepseek%20island/src/electron/renderer/island/modules/planner-mini.js)、[expanded.css](file:///c:/Deepseek%20island/src/electron/renderer/island/styles/expanded.css) | `reload-ui` (~1ms) |
| **文件托盘左翼面板、局部动效与原生拖出** | [shelf.js](file:///c:/Deepseek%20island/src/electron/renderer/shelf/shelf.js)、[shelf-motion.js](file:///c:/Deepseek%20island/src/electron/renderer/shelf/shelf-motion.js)、[shelf.css](file:///c:/Deepseek%20island/src/electron/renderer/shelf/shelf.css)、[shelf-window.mjs](file:///c:/Deepseek%20island/src/electron/windows/shelf-window.mjs) | UI 改 `reload-ui` / Window 改 `restart-helper` |
| **Sidecar Host、双车道会话、IPC 路由与 Agent 适配** | [sidecar-host.mjs](file:///c:/Deepseek%20island/src/sidecar-host.mjs)、[session-hub.mjs](file:///c:/Deepseek%20island/src/host/session-hub.mjs)、[agentapi-core.mjs](file:///c:/Deepseek%20island/src/host/agentapi-core.mjs)、[ipc-handlers.mjs](file:///c:/Deepseek%20island/src/electron/main/ipc-handlers.mjs) | Host 改 `quit` / IPC 改 `restart-helper` |
| **自动化回归与性能基准测试** | [test-regression.mjs](file:///c:/Deepseek%20island/scripts/test-regression.mjs)、[electron-runner.mjs](file:///c:/Deepseek%20island/scripts/regression/electron-runner.mjs)、[bench-performance.mjs](file:///c:/Deepseek%20island/scripts/bench-performance.mjs) | CLI 直接运行 |

---

## 极速验证与分级热重载命令（Windows PowerShell）

```powershell
# 1. 全量语法检查（~0.8s）
npm.cmd run check

# 2. 隔离 Electron 关键交互回归测试（6 组用例）
npm.cmd run test:regression

# 3. 异步文件暂存事件循环性能基准
node scripts/bench-performance.mjs

# 4. 毫秒级前端无缓存热刷（改动 src/electron/renderer/** 后，保留未提交草稿与选区）
Invoke-RestMethod -Method Post -Uri "http://127.0.0.1:47891/control" -ContentType "application/json" -Body '{"action":"reload-ui"}'

# 5. ~0.3s 仅重启 Electron Helper（改动 src/electron/main* 或 windows/ 或 preload/ 或 shared/ 后）
Invoke-RestMethod -Method Post -Uri "http://127.0.0.1:47891/control" -ContentType "application/json" -Body '{"action":"restart-helper"}'

# 6. 优雅退出交由 Harness 原生 Sidecar 拉起（仅改动 src/host/* 或 sidecar-host.mjs 后）
Invoke-RestMethod -Method Post -Uri "http://127.0.0.1:47891/control" -ContentType "application/json" -Body '{"action":"quit"}'

# 7. 同步插件配置 / Skills / 文档到 ~/.deepseek/config/plugins/dsh-island
npm.cmd run sync-plugin
```
