# Deepseek Island 跨 Agent 平台移植与深度技术交接报告

> **版本基线**：`dsh-island v0.2.0`（整理日期：2026-11-28）  
> **阅读对象**：负责将 Deepseek Island 移植到其他 Agent 生态（Claude Code、Codex、OpenAI-Compatible Runtime、自研本地 Agent 宿主等）或接手桌面端视觉/动效开发的工程师与 AI Agent。  
> **报告范围**：本文档基于当前源码逐文件核实整理，完整拆解可移植分层边界、底层状态机、全部通信接口与持久化 Schema、全量数学曲线公式与参数字典、视觉美学 Token、Electron 45 / Windows 工程铁律及分步移植方案。

---

## 第一章：全局架构与跨 Agent 可移植性分层地图

Deepseek Island 采用 **「无头宿主（Host） + 桌面 UI Helper（Electron）」双进程隔离架构**，约 **85% 的代码（桌面渲染、物理弹簧、窗口停靠、拖放接力、文件托盘、时间规划备忘录、热区追踪）完全与具体 Agent 平台无关**；真正耦合目标 Agent 运行时的部分集中在 `src/host/agentapi-core.mjs`、`src/host/session-hub.mjs` 与 `skills/` 提示词协议。

```mermaid
flowchart TB
  subgraph C["C 层：目标 Agent 运行时适配层（移植时替换 / 改写）"]
    AGENT_RT["目标 Agent（原为 Harness agentapi + JSONL）"]
    CORE["host/agentapi-core.mjs（执行与增量流解析）"]
    HUB["host/session-hub.mjs（双车道路由 + FIFO 队列）"]
    AB["host/agent-bridge.mjs"]
    PB["host/planner-bridge.mjs"]
    PROMPTS["host/prompts/* + skills/*"]
  end

  subgraph B["B 层：通用控制与数据总线（零改动复用）"]
    HTTP["host/http-bridge.mjs\n127.0.0.1:47891\n(/health /status /notify /control)"]
    CTRL["host/control-socket.mjs\n127.0.0.1:0 + 32B Token NDJSON"]
    WD["host/helper-watchdog.mjs"]
    STORES["shared/constants|preferences|session-store|planner-store|shelf-store|drop-stage"]
  end

  subgraph A["A 层：Electron 桌面壳与双翼动效层（100% 平台无关）"]
    MAIN["electron/main.mjs + main/* + windows/* + platform/*"]
    ISLAND["主岛视窗 index.html + island.js + modules/*"]
    SHELF["左翼文件托盘 shelf.html + shelf.js + shelf-motion.js"]
    PLANNER["右翼时间规划 planner.html + planner.js + progress-stage.js"]
  end

  AGENT_RT <--> CORE
  CORE --> HUB
  HUB --> AB & PB
  PROMPTS -.-> AB & PB
  AB & PB --> CTRL
  HTTP <--> AB & PB & WD
  WD -->|spawn + PORT/TOKEN| MAIN
  CTRL <-->|NDJSON| MAIN
  MAIN <-->|contextBridge IPC| ISLAND & SHELF & PLANNER
  AB & PB & MAIN --> STORES
```

### 1.1 四层移植分类总表

| 层级 | 文件范围 | 移植策略 | 说明 |
| :--- | :--- | :--- | :--- |
| **A 层 · Electron 桌面表现层** | `src/electron/**`、`src/shared/drop-stage.mjs`、`shelf-store.mjs`、`planner-store.mjs`、`preferences.mjs`、`session-store.mjs` | **直接复用（零业务耦合）** | 主岛、托盘、备忘录、物理引擎、热区追踪、拖放暂存全平台通用；仅 `win32-bridge.mjs` / `desktop-windows.mjs` 的 Windows PowerShell/窗口置前若迁 macOS/Linux 需替换实现。 |
| **B 层 · 通用宿主通信总线** | `src/host/control-socket.mjs`、`http-bridge.mjs`、`helper-watchdog.mjs`、`src/sidecar-host.mjs` | **直接复用 / 轻量适配** | 提供 `127.0.0.1:47891` HTTP 与令牌鉴权 NDJSON 协议，`sidecar-host.mjs` 仅负责装配。 |
| **C 层 · Agent 运行时适配器** | `src/host/agentapi-core.mjs`、`session-hub.mjs`、`agent-bridge.mjs`、`planner-bridge.mjs`、`src/launcher.mjs` | **核心移植改造区** | 将 `runAgentApi()` 与 `transcript_full.jsonl` 轮询替换为目标 Agent 的 SDK / CLI / SSE 流，并按第三章标准 `agent_event` 格式发射事件。 |
| **D 层 · 技能与协议提示词** | `skills/*/SKILL.md`、`src/host/prompts/*.mjs`、`hooks.json`、`mcp_config.json`、`sidecars/island/*` | **按目标 Agent 清单规范改写** | 保留识屏 JSON、时间规划 `planner-patch` 及接管约束规则；插件清单改为目标宿主格式。 |

---

## 第二章：底层运行逻辑与核心状态机

### 2.1 双进程生命周期、旧宿主接管与三级热重载
1. **启动与接管**（[src/sidecar-host.mjs](file:///c:/Deepseek%20island/src/sidecar-host.mjs#L138-L155)）：
   - `boot()` 先请求 `GET http://127.0.0.1:47891/health`。
   - 若旧宿主在线：当新进程来自原生 Sidecar（`HARNESS_EXECUTABLE_DATA_DIR` 存在）或新进程具备有效运行时环境而旧宿主为离线预览态时，向旧宿主发送 `POST /control {"action":"quit"}` 并在 3000ms 内每 150ms 轮询退出，随后接管端口；否则仅触发 `pulse` 并自退。
   - 若直接启动 `electron .` 且缺少 `DSH_ISLAND_CONTROL_PORT` / `TOKEN`（且未设 `DSH_ISLAND_ALLOW_STANDALONE=1`），[main.mjs](file:///c:/Deepseek%20island/src/electron/main.mjs#L42-L53) 会分离拉起 `src/sidecar-host.mjs` 并退出。
2. **三级极速热重载**（[control-actions.mjs](file:///c:/Deepseek%20island/src/electron/main/control-actions.mjs#L43-L97)）：
   - `reload-ui`（~1ms）：主岛与全部存活附属窗调用 `webContents.reloadIgnoringCache()`；`did-finish-load` 时自动重发 `island:host-ready`、`island:state`、`planner:state`、`shelf:state`，恢复 `isPinned` / `isHovered` 与已开启子面板。
   - `restart-helper`（~0.3s）：仅销毁重建 Electron 子进程（无退避延迟），Host 会话与队列不断线。
   - `quit`：Host 通知 Helper 并退出，交由宿主的看门狗/Sidecar 重启整套后端。

### 2.2 主岛 7 态状态机与交互模式
主岛存在 7 种互斥视觉模式（`#island[data-mode=...]`），切换逻辑由 [island.js](file:///c:/Deepseek%20island/src/electron/renderer/island/island.js) 控制：

```mermaid
stateDiagram-v2
  [*] --> hidden: edge-peek 默认待机
  [*] --> compact: always-pill 默认常驻
  hidden --> compact: 光标进入顶部 14px 热区
  compact --> expanded: hover(always-pill) / click(edge-peek) / summon / pin
  activity --> expanded: click / summon / pin
  compact --> toast: 收到通知 (2.8s)
  toast --> compact: 2.8s 环形倒计时结束 / 点击关闭
  toast --> expanded: 点击通知主体
  compact --> dropzone: 外部文件拖入主岛热区
  dropzone --> expanded: 拖入托盘 / 读取思考 / 取消
  expanded --> conversation: 发起对话 / 识屏 / 文件分析
  conversation --> expanded: 点击返回主岛 / new-chat
  expanded --> hidden: unpin + 离开 230ms (edge-peek)
  expanded --> compact: unpin + 离开 230ms (always-pill)
```

- **交互模式判定**：
  - `edge-peek`（默认）：空闲时滑出顶部 `translateY(-48px) scale(0.88)` 隐藏（`computeRestMode() = 'hidden'`）；光标进入顶部热区弹出 `compact` 胶囊，**点击胶囊**后进入 `expanded`。
  - `always-pill`：空闲保持 `compact` 胶囊（`computeRestMode() = 'compact'`）；光标悬停直接展开 `expanded`。

### 2.3 自适应光标热区追踪与附属窗停靠协议
1. **主岛光标追踪**（[cursor-tracker.mjs](file:///c:/Deepseek%20island/src/electron/main/cursor-tracker.mjs)）：
   - 主窗口固定画布 `WINDOW_WIDTH = 620`, `WINDOW_HEIGHT = 800`, `TOP_MARGIN = 0`。
   - 轮询间隔自适应：**活跃态（`isHovered || isPinned || isInputFocused || isToastVisible || isExternalDragActive || isShelfDraggingOut || hasDockedOpen || localY <= 120`）为 `28ms`**，远离顶部热区降频至 **`110ms`**，隐藏态或 HARNESS 自动隐藏期间 **0ms（完全停止定时器）**。
   - `HOVER_CUSHION_PX = 10`（静态时 `4px`），`LEAVE_GRACE_MS = 230ms`；顶部边缘触发区：`EDGE_TRIGGER_HEIGHT = 14px`，横向 `EDGE_ZONE_LEFT = 200` 至 `EDGE_ZONE_RIGHT = 420`（中心 `±110px`）。
   - HARNESS 二级窗口选择器展开期间，渲染层将联合命中包围盒（含向上弹出菜单外延）覆盖上报为 `pillBounds`，防止鼠标移动进弹出层时触发点击穿透。
2. **左右两翼对称停靠与穿透**（[subpanel-window.mjs](file:///c:/Deepseek%20island/src/electron/windows/subpanel-window.mjs)）：
   - 停靠优先级：`preferredSide`（托盘 `'left'`、备忘录 `'right'`）→ 对侧 → 主岛正下方。
   - 透明安全画布边距：**`padX = 36`, `padTop = 14`, `padBottom = 32`**，与主岛之间固定 **`dockGap = 10px`**。
   - 光标在透明边缘按 **`40ms`** 检测 `cardBounds`（含 `8px` 垫片及 `250ms` 拖拽保护）动态切换 `setIgnoreMouseEvents(true, { forward: true })`；关闭隐藏后 **`idleDestroyMs = 45_000ms`** 自动 `destroy()` 释放渲染进程。

### 2.4 双车道会话路由与增量轮询
由 [session-hub.mjs](file:///c:/Deepseek%20island/src/host/session-hub.mjs) 实现：
1. **持久统一主车道（`isolated: false`）**：
   - 适用：Deepseek `chat` 对话、识屏分析（`screen_analyze`）、`chat` 模式文件解读（`files_analyze`）、`reuseConversation: true` 跟进、`planner.ingest` 时间规划提取。
   - 会话键：按模型分别持久化于 `session.json` 的 `conversationsByModel[modelId]`，切换 Hydrogen / Neon / Carbon 时各自延续同一对话不串台也不新建重复窗口；若远端会话失效则自动重建。
2. **隔离临时车道（`isolated: true`）**：
   - 适用：`Task` 模式直发消息、电脑接管（`takeover`）。
   - 仅存于内存 `taskSession`（`{ conversationId, modelId, sdkModel, kind, loadedSkills }`），绝不覆盖 `session.json`。
   - 调用 `resetSession()`（点击 `+`/返回主岛/外部 `new-chat`）**仅清空 `taskSession` 与运行中队列**，保留统一主车道。
3. **串行 FIFO 队列与增量读取**：
   - 所有回合推入 `queue`，严格串行执行，记录回合前最新 `baselineStepIndex = latestIdx + 1`。
   - 轮询周期 `POLL_MS = 90ms`（首次 `FIRST_POLL_MS = 40ms`），单轮超时 `TURN_TIMEOUT_MS = 180_000ms`。
   - `agentapi-core.mjs` 维护文件字节 `offset` 与未换行 `partialLine`，单会话最多保留 `MAX_CACHED_STEPS = 80` 步，回合结束后调用 `trimTranscriptCache()` 清空步骤数组仅留偏移量。

### 2.5 热刷新（`reload-ui`）草稿与选区持久化生命周期
在 [island.js](file:///c:/Deepseek%20island/src/electron/renderer/island/island.js) 中实现：
- **存储介质**：优先 `window.sessionStorage`（键 `dsh-island:composer-draft:v1`），不可用时回退至带 `__GI_COMPOSER_DRAFT__:` 前缀的 `window.name`。
- **保存时机**：`input`、`select`、`keyup`、`mouseup`、`document.selectionchange`（仅当 `document.activeElement === composerInputEl`）及 `beforeunload`（非提交中）。
- **恢复时机**：页面脚本初始化同步调用 `restoreComposerDraft()`，回填 `value` 并调用 `setSelectionRange(start, end, dir)`，**绝不主动调用 `.focus()`** 以保持原有焦点与置顶状态；随后主进程重发 `pin` / `hover` 控制命令时自动按恢复后的多行高度展开。
- **清理生命周期**：
  - 提交期间传 `syncComposerInput({ preserveDraft: true })` 暂保留草稿快照；收到 `submitPrompt` 成功返回或 `plannerAddManual` 结束后才调用 `clearComposerDraft()`；若离线或发送报错，回填原文并重新保存。
  - 手动删空输入或通过 `chatFeed.resetConversation()`（`onResetConversation` 回调）重置会话时立即 `clearComposerDraft()`。

### 2.6 拖放双区、托盘选中隔离与并发暂存防竞态
- **托盘导入 vs 勾选隔离**：通过按钮选文件（`shelf:pick-files`）或拖入左侧托盘仅将路径写入 `shelf.json`（上限 `MAX_SHELF_ITEMS = 60`），**绝不自动勾选**；仅当用户在托盘单击卡片或全选时经 `shelf:composer-selection` 写入主进程 `composerAttachments`（上限 `MAX_DROP_FILES = 6`）。
- **异步暂存串行防竞态**（[drop-stage.mjs](file:///c:/Deepseek%20island/src/shared/drop-stage.mjs) + [ipc-handlers.mjs](file:///c:/Deepseek%20island/src/electron/main/ipc-handlers.mjs)）：
  - 单文件读取上限 `MAX_DROP_READ_BYTES = 25 MiB`（超限或目录自动降级为元信息/目录清单），按目录串行排队复制至 `captures/drop-*`，文件名时间戳倒序最多保留 `MAX_RETAINED_DROPS = 12` 批（绝不误删 `screen-*.jpg`）。
  - 发送带附件消息前捕获 `generation = stagingGeneration` 与每个附件 ID 对应的 `Symbol()` 选择令牌；`await stageFilesForAnalysis(...)` 返回后二次核对代次与 `Symbol` 一致性，取消或反选立即中止派发。

---

## 第三章：完整接口与协议契约手册

### 3.1 本地 HTTP 控制桥（`http://127.0.0.1:47891`）
实现于 [src/host/http-bridge.mjs](file:///c:/Deepseek%20island/src/host/http-bridge.mjs)，供 MCP、Hooks 与热重载脚本调用：

| 方法与路径 | 请求体 Schema | 响应 / 行为 |
| :--- | :--- | :--- |
| `GET /health` | 无 | 返回 `{ ok, hostPid, helperConnected, agentApiReady, projectId, interactionMode, activeModel, activeMode, activeConversationId, unifiedConversationId, taskConversationId, loadedSkills, agentBusy, queueLength, plannerCount, plannerConversationId, plannerAlwaysShow, visible, pinned, harnessForeground, pillBounds, takeover, state }` |
| `POST /status` | `{ status: 'idle'\|'thinking'\|'tool'\|'success'\|'error', label?, detail?, toolName? }` | 仅当 `!agentBusy` 时更新并返回 `{ ok: true, state }` |
| `POST /notify` | `{ title, message, type?: 'info'\|'success'\|'warning'\|'error', durationMs?, action?: 'expand'\|'focus-harness'\|'open-planner' }` | 转发至 Helper 弹出通知（前端固定按 `2800ms` 倒计时） |
| `POST /control` | `{ action: 'show'\|'hide'\|'toggle'\|'pin'\|'unpin'\|'expand'\|'collapse'\|'pulse'\|'summon'\|'screen-sense'\|'open-planner'\|'open-shelf'\|'reload-ui'\|'restart-helper'\|'quit' }` | 返回 `{ ok: true, action }`；`quit` 40ms 后优雅停机 |

### 3.2 Host ↔ Electron Helper Loopback TCP NDJSON 协议
绑定 `127.0.0.1:0`，每行一个 JSON，通过环境变量 `DSH_ISLAND_CONTROL_PORT` 与 64 hex 字符 `DSH_ISLAND_CONTROL_TOKEN` 传递鉴权，首帧超时 `3000ms`，接收缓冲上限 `4 MiB`。

- **Helper → Host**：
  - `{ type: 'auth', token }`
  - `{ type: 'ui_state', state }`（同步 `visible / pinned / hovered / inputFocused / harnessForeground / pillBounds`）
  - `{ type: 'chat', id, text, model, mode, reuseConversation, takeover, files }`
  - `{ type: 'screen_analyze', id, imagePath, model, mode }`
  - `{ type: 'files_analyze', id, files, model, mode }`
  - `{ type: 'planner_ingest', id, kind: 'manual'|'screen', text?, imagePath?, targetDate?, model }`
  - `{ type: 'planner_toggle_done' | 'planner_delete_item', id }` / `planner_clear_completed` / `{ type: 'planner_set_always_show', enabled }` / `{ type: 'planner_set_bounds', bounds }`
  - `{ type: 'set_config', model, mode }` / `{ type: 'takeover_state', takeover }` / `{ type: 'set_interaction_mode', interactionMode }` / `{ type: 'new_chat' }` / `{ type: 'cancel' }`
- **Host → Helper**：
  - `{ type: 'auth_ok', agentApiReady, interactionMode, ...sessionSnapshot, planner, state }`
  - `{ type: 'status', payload }` / `{ type: 'notify', payload }` / `{ type: 'control', payload: { action } }`
  - `{ type: 'agent_event', event }` / `{ type: 'planner_state', planner }` / `{ type: 'interaction_mode', interactionMode }`

### 3.3 标准流式事件协议 `agent_event`（移植核心契约）
任意目标 Agent 运行时只需通过控制通道发射以下 9 种事件即可无缝驱动前端对话流与识屏卡片：

| `event.type` | 关键字段 | 前端行为 |
| :--- | :--- | :--- |
| `turn_start` | `id`, `kind` (`'chat'\|'screen_analyze'\|'takeover'`), `modelId`, `sdkModel`, `mode` | 创建助手消息槽并切换流式呼吸态 |
| `session_bound` | `id`, `kind`, `conversationId`, `modelId`, `sdkModel`, `mode` | 绑定并展示会话元信息 |
| `thought` | `id`, `text`, `model?` | 更新气泡顶部思考/排队芯片 |
| `tool_call` | `id`, `name`, `label?` | 更新活动工具标签（接管模式优先用 `label`） |
| `content_update` | `id`, `text`（已剥离 `planner-patch` 块）, `model?`, `usage?` | 增量渲染 Markdown 正文 |
| `screen_options` | `id`, `conversationId`, `summary`, `options[]` (`{ title, intent, mode, prompt }`), `model?`, `usage?` | 渲染识屏多选建议按钮卡片 |
| `turn_done` | `id`, `text`, `model?`, `modelId?`, `mode?`, `conversationId?`, `usage?`, `plannerPatched?`, `addedPlannerCount?` | 结束流式呼吸并定格正文；非聚焦/非展开时弹出通知 |
| `turn_cancelled` | `id` | 终止流式状态 |
| `error` | `id`, `message` | 展示错误提示并停止流式态 |

### 3.4 三大 Electron Preload `contextBridge` API
- **`window.dshIsland`**（[island.cjs](file:///c:/Deepseek%20island/src/electron/preload/island.cjs)）：窗口/状态上报（`reportBounds`, `setPinned`, `setInputFocus`, `setToastState`, `setDragActive`）、交互（`getHostInfo`, `setAgentConfig`, `listDesktopWindows`, `setTakeoverState`, `setInteractionMode`）、会话动作（`submitPrompt`, `captureAndAnalyzeScreen`, `analyzeDroppedFiles`, `cancelTurn`, `newChat`）、附件联动（`getComposerAttachments`, `detachComposerFile`, `onComposerAttachments`, `shelfAddFiles`）、子窗拉起（`openPlannerWindow`, `openShelfWindow`, `plannerAddManual` 等）及原生订阅事件。
- **`window.deepseekShelf`**（[shelf.cjs](file:///c:/Deepseek%20island/src/electron/preload/shelf.cjs)）：`getState`, `addFiles`, `pickFiles`, `updateComposerSelection`, `onComposerDetached`, `removeItem`, `clearAll`, `openItem`, `revealItem`, `setAlwaysShow`, `startDragOut`, `getPathForFile`, `reportCardBounds`, `notifyRetractDone`, `closeWindow`, `onLifecycle`, `onStateUpdate`。
- **`window.deepseekPlanner`**（[planner.cjs](file:///c:/Deepseek%20island/src/electron/preload/planner.cjs)）：`getState`, `addManual`, `addScreen`, `toggleDone`, `deleteItem`, `clearCompleted`, `setAlwaysShow`, `reportCardBounds`, `notifyRetractDone`, `closeWindow`, `onLifecycle`, `onStateUpdate`。

### 3.5 MCP 工具与持久化 Schema
- **MCP Tools**（[mcp-server.mjs](file:///c:/Deepseek%20island/src/mcp-server.mjs)）：`island_launch`、`island_notify`、`island_set_status`、`island_control`。
- **持久化文件**（均位于 `~/.deepseek/harness/plugin_data/dsh-island/`，移植时可按 `DATA_DIR` 重定向）：
  - `session.json`：`{ conversationId, modelId, sdkModel, loadedSkills[], conversationsByModel: { [modelId]: { conversationId, sdkModel, loadedSkills[] } }, updatedAt }`
  - `planner.json`：`{ conversationId, modelId, alwaysShowWindow, windowBounds, summary, items: [{ id, title, date, startTime, endTime, note, priority, done, source }], updatedAt }`（增量补丁支持 `{ upsert[], removeIds[], toggleIds[], replaceAll?, summary? }`）
  - `shelf.json`：`{ items: [{ id, path, name, ext, category, isDirectory, size, addedAt, exists }], alwaysShowWindow, windowBounds, updatedAt }`
  - `preferences.json`：`{ interactionMode: 'edge-peek' | 'always-pill' }`

---

## 第四章：物理引擎、动效曲线公式与全量参数字典

### 4.1 主岛弹簧引擎（`morph.js` · 基线 SHA-256 禁改）
- **核心微分方程**（二阶阻尼弹簧，每帧 2 次半步长 sub-step 积分，$\Delta t_{\text{sub}} = \frac{\min(\Delta t, 0.033)}{2}$）：
  $$a_p = \frac{-k (p - 1) - c \cdot v_p}{m}, \qquad v_p \leftarrow v_p + a_p \Delta t_{\text{sub}}, \qquad p \leftarrow p + v_p \Delta t_{\text{sub}}$$
- **全局参数**（[island.js](file:///c:/Deepseek%20island/src/electron/renderer/island/island.js#L77) & [morph.js](file:///c:/Deepseek%20island/src/electron/renderer/island/modules/morph.js)）：
  - 主弹簧：`stiffness = 232`，`damping = 24.1`，`mass = 0.96`（微过阻尼/临界偏柔，$\zeta \approx \frac{24.1}{2\sqrt{232 \times 0.96}} \approx 0.807$）。
  - 缩放弹簧：`k_scale = 1.05 * 232 = 243.6`，`c_scale = 1.05 * 24.1 = 25.305`，`mass = 0.96`。
  - 收敛判据：$|1 - p| < 0.0012 \land |v_p| < 0.008$；$|\text{scale} - 1| < 0.002 \land |v_{\text{scale}}| < 0.008$；且 `morphEnergy <= 0.012 && pulseBoost <= 0.01`。
  - 中途打断速度矢量投影：
    $$v_{\text{proj}} = \text{clamp}\left(\frac{v_w \Delta w + v_h \Delta h}{\Delta w^2 + \Delta h^2},\; -3.5,\; 3.5\right) \quad (\Delta w^2 + \Delta h^2 > 1)$$
  - 能量计算与衰减：`speed = hypot(vw, vh)`，`targetEnergy = min(1, speed / 900 + pulseBoost)`，`morphEnergy += (targetEnergy - morphEnergy) * min(1, dt * 8)`，`pulseBoost = max(0, pulseBoost - dt * 1.4)`。
  - 物理像素对齐：$\text{snap}(x) = \frac{\text{round}(x \cdot \text{DPR})}{\text{DPR}}$，样式字符串脏值去重。
- **7 态几何尺寸字典（CSS px）**：

| 模式 | 宽 × 高 | 圆角 `r` | 说明 |
| :--- | :--- | :--- | :--- |
| `hidden` | `136 × 30` | `15` | `edge-peek` 滑出隐身尺寸 |
| `compact` | `170 × 36` | `18` | 顶部空闲胶囊 |
| `activity` | `256 × 38` | `19` | 工具/思考活动胶囊 |
| `toast` | `408 × 88` | `28` | 2.8s 通知胶囊 |
| `dropzone` | `416 × 118` | `32` | 左右等分外部拖入双区 |
| `expanded` (Deepseek) | `432 × 378` | `34` | 叠加附件与最多 3 行输入额外高度 |
| `expanded` (HARNESS) | `432 × 436` | `34` | 含 `HARNESS_EXPANDED_EXTRA_HEIGHT = 58` |
| `conversation` | `480 × 468` | `34` | 含附件最小高 `320`，视口底部留白 `34` |

### 4.2 品牌液态变形引擎（`brand-morph.js`）
1. **核心数学曲线**：
   - **五次平滑阻尼曲线（进度总包络）**：
     $$E(x) = 1 - (1 - x)^5 (1 + 5x) \quad (x \in [0, 1]，在\ x=0,1\ 处一阶导数均为\ 0)$$
   - **Hero Logo 欠阻尼弹簧解析解**（$\omega = 9.2,\; \zeta = 0.78$，$\omega_d = \omega\sqrt{1-\zeta^2},\; c_s = \frac{\zeta}{\sqrt{1-\zeta^2}}$）：
     $$\text{raw}(t) = 1 - e^{-\zeta\omega t}\big(\cos(\omega_d t) + c_s \sin(\omega_d t)\big), \qquad S(t) = \text{raw}(t) + \big(1 - \text{raw}(1)\big) t^2$$
   - **等阿尔法交叉混合**（防止双层轮廓重叠瞬间亮度塌陷）：
     $$\alpha_{\text{bottom}} = \text{clamp}_{[0, 1]}\left(\frac{1 - \alpha_{\text{top}}}{\max(0.02,\; 1 - \alpha_{\text{surface}} \cdot \alpha_{\text{top}})}\right)$$
   - **48 点 SVG 路径插值**：`samplePathPoints(d, 48)` 等弧长采样，$P_i(p) = (1-p) A_i + p B_i$ 生成闭合多边形路径。
2. **全量 `CONFIG` 常量字典（25 项）**：
   - 时长与采样：`durationMs = 750`，`minReverseDurationMs = 220`，`sampleCount = 48`
   - 分段进度：$P_{\text{shell}} = E(\text{clamp}(u / 0.50))$（`shellEndU = 0.50`），$P_{\text{deck}} = E(\text{clamp}(u / 0.87))$（`deckEndU = 0.87`）
   - 材质与内容交叉窗口：`styleStartP = 0.20`，`styleEndP = 0.75`，`targetContentStartP = 0.35`，`targetContentEndP = 0.85`，`exitContentEndP = 0.28`
   - 引导行行配对过渡：`rowOutStartP = 0.18`，`rowOutEndP = 0.54`，`rowInStartP = 0.25`，`rowInEndP = 0.70`，`rowStaggerP = 0.045`，`rowShiftOutPx = -3.5`，`rowShiftInPx = 4`
   - 末帧交接与色偏：`handoffStartU = 0.87`，`rippleEndU = 0.83`，`colorStartU = 0.12`，`colorEndU = 0.88`
   - 共有接缝裁剪与触发器显隐：`seamGapFadeStartPx = 0.5`，`seamGapFadeEndPx = 4.5`，`triggerVisStartP = 0.02`，`triggerVisEndP = 0.28`，`plannerBgAlpha = 0.86`，`harnessBgAlpha = 0.96`

### 4.3 胶囊↔主岛双向图标交接（`logo-transfer.js`）
- **坐标原点**：`#island` 顶部水平中点。每帧读取外壳实际尺寸反推飞行进度，将位置、尺寸 $(x, y, \text{size})$ 从胶囊图标锚点精确过渡到 `#hero-logo` 锚点。
- **动态属性**：`scale = size / 66`，`sizeProgress = clamp01((size - 19) / 43)`；投影随尺寸从 `6px` 过渡到 `9px`（除以 `scale` 保持屏幕上像素半径恒定）；外环光晕 `.deepseek-logo-halo` 透明度为 $0.65(1 - \text{sizeProgress})$。

### 4.4 双翼对称附属窗弹簧（`subpanel-motion.js`）
- **三组物理弹簧**：`open` (`k=232, c=25.2, m=0.96`)、`height` (`k=198, c=26.6, m=1.0`)、`retract` (`k=248, c=26.5, m=0.96`)。
- **起点/终点偏置**：
  - 展开：`right: (-26, 0)`、`left: (+26, 0)`、`bottom: (0, -10)`（`ty=0` 确保左右翼与主岛顶边像素级齐平）。
  - 回吸：`right: (-28, -8)`、`left: (+28, -8)`、`bottom: (0, -10)`。
- **非线性显隐**：展开期透明度 $\text{clamp}_{[0,1]}(2.2 p)$，且当 $p \ge 0.24 \land w \ge 0.52 \cdot W_{\text{full}}$ 时才显示内层控件（`is-content-visible`）；回吸期透明度乘法衰减 $1 - p^{1.5}$。
- **展开中途自适应调高 $C^0$ 连续公式**（$p < 0.78$）：
  $$\text{from.h}_{\text{new}} = \frac{\text{cur.h} - H_{\text{clamped}} \cdot p}{1 - p}$$

### 4.5 半色调四芒星尘背景引擎（`sparkle.js`）
- **点阵几何**：六边形交错点阵 `spacing = 13.5px`，起始高度 $Y_0 = \max(54,\; 0.32 H)$，偶数/奇数行水平错半步（`0.5 * spacing`）。
- **归一化椭圆场与光波**：
  $$dx = \frac{x - 0.5W}{0.56W}, \quad dy = \frac{y - 0.96H}{0.76H}, \quad d = \sqrt{dx^2 + dy^2} \le 1.05$$
  $$Y_{\text{arch}} = y - 10\big(1 - \min(1, dx^2)\big), \quad \text{wave} = \frac{1 + \sin(6.5 d - 1.8\phi)}{2}$$
  $$\text{edgeFade} = \max\Big(0,\; 1 - \left(\frac{d}{1.04}\right)^{2.2}\Big), \quad \text{topFade} = \text{clamp}_{[0,1]}\left(\frac{Y_{\text{arch}} - Y_0 + 10}{56}\right)$$
  $$r_{\text{star}} = (1.1 + 1.65\,\text{edgeFade} + 0.32\,\text{wave} + 0.3\,\text{morphEnergy}) \cdot \text{topFade}$$
- **分桶批绘制与休眠**：按 $d < 0.46$（`#b86ca8`）、$d < 0.74$（`#8672be`）、其余（`#6079b8`）合并路径一次性填充；形变期限帧 `ACTIVE_FRAME_MS = 50`（20fps），静置停 RAF（0fps），隐藏 `320ms` / 胶囊 `1000ms` 后 Canvas 尺寸置 `0×0` 回收显存。

### 4.6 附件 1–3 行混排算法与局部 FLIP 动效
- **混排代价函数**（[attachment-layout.js](file:///c:/Deepseek%20island/src/electron/renderer/island/modules/attachment-layout.js)）：枚举保持选中顺序的 1–3 行所有连续切分，行基准罚分 `rowCosts = [0, 0, 0.25, 1.15]`；图片 `minWidth=76`、`preferredWidth = clamp(AR * 80, 102, 192)`（`AR ∈ [0.65, 2.4]`），文档 `minWidth=108`、`preferredWidth = clamp(nameWidth + 50, 114, 190)`；总代价：
  $$\text{Cost} = \text{rowCosts}[R] + \sum_{\text{row}} \left[ 0.35\left(\frac{W_{\text{avail}} - W_{\text{occ}}}{W_{\text{avail}}}\right)^2 + \sum_{i \in \text{row}} \left(6\,\text{widthLoss}_i^2 + \text{heightLoss}_i^2 + 0.15\,\text{imgPad}_i\right) \right]$$
- **统一缓动曲线**：`cubic-bezier(0.22, 1, 0.36, 1)`。
  - 输入框附件（`attachment-motion.js`）：入场 `420ms`（交错 `18ms`）、重排 `520ms`、退场 ghost 上浮 `5px` `280ms`。
  - 文件托盘（`shelf-motion.js`）：入场 `390ms`（交错 `20ms`）、重排 `430ms`、退场 ghost 上浮 `6px` 缩至 `0.975` `270ms`、选中微弹 `scale(1 -> 1.022/0.987 @ 0.43 -> 1)` `320ms`（交错 `17ms`）、清空网格 `245ms`、空态显现 `420ms`（`cubic-bezier(0.32, 0.72, 0.24, 1)`）。

### 4.7 时间规划 24h 昼夜天体轨迹与 Toast 环形倒计时
- **昼夜天体抛物线**（[planner-utils.js](file:///c:/Deepseek%20island/src/electron/renderer/planner/planner-utils.js#L94-L129)）：
  - 白昼 $[6, 18.5)$：$\alpha = \frac{\text{hour} - 6}{13.5}$；夜间：$\alpha = \frac{\text{nightHours}}{10.5}$。
  - 天体位置：$\text{orbX} = 12 + 76\alpha\;(\%)$，$\text{orbY} = 34 - 26\sin(\pi\alpha)\;(\%)$。
  - 24h 进度条便签双层避让：同层间距阈值 `11.5%`。
- **Toast 环形倒计时**（[toast.js](file:///c:/Deepseek%20island/src/electron/renderer/island/modules/toast.js)）：固定时长 `TOAST_DURATION_MS = 2800ms`，圆环周长 `TOAST_CIRCUMFERENCE = 106.8`，`stroke-dashoffset` 从 `0` 线性过渡至 `106.8`。

---

## 第五章：视觉美学、设计 Token 与审美约束

### 5.1 黑曜石紫靛主色调与状态色矩阵
- **主岛基底**：`linear-gradient(180deg, #141419 0%, #101015 100%)` 叠加底部微弱暗紫辉光 `radial-gradient(110% 78% at 50% 105%, rgba(118, 86, 186, 0.15) 0%, transparent 64%)`；文件托盘与主岛完全对齐，使用同款 `--bg-top: #141419` / `--bg-bottom: #101015` 基底与星光紫靛氛围光。
- **双层内描边与阴影**（无外扩发光糊块，纯锐利立体玻璃边缘）：
  `box-shadow: 0 22px 56px rgba(0, 0, 0, 0.70), 0 6px 18px rgba(0, 0, 0, 0.46), inset 0 1px 0 rgba(255, 255, 255, 0.16), inset 0 0 0 1px rgba(255, 255, 255, 0.095);`
- **文字层级**：主文 `#f5f7fc`、次文 `rgba(218, 224, 238, 0.72~0.74)`、弱信息 `rgba(196, 204, 222, 0.54)`。
- **五态语义色**（`base.css` & `toast.js`）：

| 状态 | 语义 | 主色 `--status-dot` | 光晕 `--accent-glow` | Toast 对称水平渐变（左 `0%` → 中 `46%` → 右 `92%`） |
| :--- | :--- | :--- | :--- | :--- |
| `idle` | 就绪 | `#9aa7ff` | `rgba(138, 122, 214, 0.20)` | — |
| `thinking` / `info` | 思考 / 通知 | `#a78bfa` / `#9aa7ff` | `rgba(139, 92, 246, 0.28)` | `rgba(154,167,255, 0.15 -> 0.055 -> 0)` |
| `tool` / `warning` | 工具 / 提醒 | `#e5b869` | `rgba(214, 174, 96, 0.24)` | `rgba(229,184,105, 0.16 -> 0.06 -> 0)` |
| `success` | 完成 | `#63c795` | `rgba(88, 196, 142, 0.24)` | `rgba(99,199,149, 0.16 -> 0.06 -> 0)` |
| `error` | 异常 | `#e07a84` | `rgba(224, 122, 132, 0.28)` | `rgba(224,122,132, 0.17 -> 0.065 -> 0)` |

### 5.2 文件托盘与 HARNESS 中控台视觉细节
- **文件托盘选中态（克制原则）**：禁止高饱和描边、禁止选中对勾徽章与顶栏计数胶囊；选中卡片仅使用低饱和紫靛玻璃渐变（`rgba(148, 160, 235, 0.085) -> rgba(118, 102, 196, 0.045)`）、克制内边框 `rgba(154, 167, 255, 0.28)`，缩略图本身不加双重阴影外框，未选中项降至 `opacity: 0.78` 拉开主次。
- **HARNESS 中控台 `--deck-*` Token**（`harness-deck.css`）：CTA 按钮渐变 `rgba(30,32,43,0.96) -> rgba(21,22,30,0.98)` 配合 `rgba(154,174,255,0.22)` 边框与 `20px` 圆角；滑块槽 `#111218` 内凹阴影；窗口触发器 `14px` 圆角。

### 5.3 时间规划 7 段昼夜色盘（`atmosphere.css`）
| 时段（24h） | `data-time-phase` | 穹顶天光 `--sky-top` | 进度条渐变 `--bar-start -> --bar-end` | 星空 `--stars-opacity` |
| :--- | :--- | :--- | :--- | :--- |
| `00:00 - 05:00` | `late-night`（深夜） | `rgba(30, 38, 108, 0.36)` | `#5b69d8 -> #8e9aff` | `0.75` |
| `05:00 - 08:00` | `dawn`（破晓） | `rgba(224, 118, 148, 0.24)` | `#d87da4 -> #f6b978` | `0.16` |
| `08:00 - 11:30` | `morning`（上午） | `rgba(74, 168, 238, 0.26)` | `#4ea5f0 -> #6ee0db` | `0` |
| `11:30 - 14:30` | `noon`（正午） | `rgba(92, 164, 252, 0.28)` | `#5b9ef8 -> #8be3ff` | `0` |
| `14:30 - 17:30` | `afternoon`（午后） | `rgba(244, 178, 86, 0.23)` | `#7ca4f0 -> #f4bd70` | `0` |
| `17:30 - 18:30` | `dusk`（黄昏） | `rgba(236, 106, 108, 0.26)` | `#a076e8 -> #f29674` | `0.24` |
| `18:30 - 24:00` | `night`（夜晚） | `rgba(56, 86, 178, 0.28)` | `#5a7fe8 -> #9d94ff` | `0.62` |

### 5.4 字体、圆角阶梯与非破坏性隐藏控件
- **字体栈**：`"Segoe UI Variable", "Segoe UI", "PingFang SC", "Microsoft YaHei UI", system-ui, sans-serif`。
- **圆角阶梯**：缩略图 `9px` → 附件/托盘卡片 `10~13px` → 窗口触发器 `14px` → 胶囊 `18px` → CTA/滑块 `20px` → Toast `28px` → Dropzone `32px` → 主岛/双翼展开态 `34px`。
- **非破坏性隐藏清单**：`composer.css:732-736` 中保留源码但通过 `display: none !important` 隐藏 `#status-pill`、`#exp-greeting`、`.mode-switch-wrap`、`.model-picker`（品牌/模式改为由 Hero Logo 切换）。

---

## 第六章：Zero-VRAM、Windows 与 Electron 45 工程铁律

1. **Zero-VRAM 禁用 GPU 加速**：`main.mjs` 启用 `app.disableHardwareAcceleration()` 与 `disable-webgl` / `disable-3d-apis` / `--max-old-space-size=96`；**严禁在任何 CSS 中使用 `backdrop-filter`、`filter: blur()` 或连续旋转/模糊动画**，也不得常驻 `will-change`。
2. **严禁运行时调用 `win.setFocusable()`**：Windows 透明无边框窗切换该属性会触发 `SWP_FRAMECHANGED` 导致白色标题栏边框残留；所有透明窗统一 `focusable: true`、`thickFrame: false`、`roundedCorners: false`、`setMenu(null)`，并在 `blur` 时做 `±1px setBounds` 刷新防鬼影。
3. **Electron 45 拖放与同步图标**：必须使用 Preload 的 `webUtils.getPathForFile(file)` 取代已废弃的 `File.path`；`startDrag()` 必须同步传递非空 `NativeImage`。
4. **TCP Socket 抗断连与环境变量清理**：禁止无保护 `readline` 读取 Socket（防 `ECONNRESET` 弹窗）；拉起 Electron 前必须 `delete env.ELECTRON_RUN_AS_NODE`。
5. **禁对折叠/动画容器内元素调 `scrollIntoView()`**：会连带顶偏外层无边框视窗，应使用容器局部 `scrollTo()`。
6. **Sidecar 静默环境**：不要监听 `process.stdin` EOF；非主动退出码设为非零以避开单实例锁死。
7. **`morph.js` 基线禁改原则**：改任何局部组件动画必须通过独立模块或 `beginExternalGeometry()` 接管，严禁直接修改 `morph.js` 核心弹簧步进逻辑。

---

## 第七章：跨 Agent 平台移植实施蓝图

将 Deepseek Island 移植到新 Agent 只需实现一个最小 **`AgentRuntimeAdapter`**（替换 C 层约 4 个文件），Electron 桌面端（A 层）与控制总线（B 层）可直接整目录复用：

### 7.1 移植最小接口契约
目标运行时适配器只需提供 4 个能力：
1. `startOrSendTurn({ conversationId, modelMeta, promptText, files, imagePath, onEvent })`：
   - 发起或续接一轮推理，并将模型流式输出（思考文本、工具名、增量正文、结束/错误）实时转换为 **3.3 节 9 种标准 `agent_event`** 回调给 `session-hub.mjs` / `agent-bridge.mjs`。
2. `cancelTurn()`：中止当前进行中的模型调用并发射 `turn_cancelled`。
3. `resetIsolatedTurn()`：销毁隔离临时任务会话上下文，不影响持久统一主会话。
4. `healthCheck()`：返回布尔值 `agentApiReady`，供 `/health` 与前端就绪状态显示。

### 7.2 按目标平台的精确改动清单
| 移植场景 | 改动文件 | 改造要点 |
| :--- | :--- | :--- |
| **Claude Code / Codex / Cursor 等 CLI Agent** | `src/host/agentapi-core.mjs`、`src/host/session-hub.mjs` | 将 `execFile(agentapi)` 替换为目标 CLI 的非交互流式子进程（`spawn(..., { shell: false })`），直接从子进程 `stdout` JSONL 行流解析 `thinking / tool_use / text / result` 替代 90ms 磁盘文件轮询；会话 ID 映射至目标 CLI 的 `--resume` / `session_id`。 |
| **OpenAI / Anthropic / Deepseek HTTP API（Direct SDK）** | `src/host/agentapi-core.mjs`、`src/host/session-hub.mjs`、`src/shared/session-store.mjs` | 直接发起 SSE `fetch` 流，维护本地 `messages[]` 对话历史数组按模型存入 `session.json`；多模态读图直接传 Base64（无需局限 `captures/` 权限规则）。 |
| **桌面自动化工具映射** | `src/host/prompts/takeover-prompt.mjs`、`skills/island-takeover/SKILL.md` | 将 `desktop_*` 工具中文标签表替换为新平台的桌面/浏览器自动化工具名。 |
| **插件清单与生命周期接入** | `plugin.json`、`hooks.json`、`mcp_config.json`、`src/hook-reporter.mjs`、`src/mcp-server.mjs` | 注册 `node src/sidecar-host.mjs` 为后台伴生进程，把目标平台的 Hook（开始/工具调用/结束）POST 到 `http://127.0.0.1:47891/status` 与 `/notify`。 |

### 7.3 移植后三道自动化验收门禁
1. **静态全量语法校验**：`npm.cmd run check`
2. **隔离 Electron 六大关键交互回归**（不污染真实用户配置）：`npm.cmd run test:regression`
3. **异步文件暂存事件循环阻塞基准**：`node scripts/bench-performance.mjs`

---

## 第八章：当前演进待办与扩展点
1. **加号指令菜单命令映射**：当前 `#composer-command-menu` 四项（压缩 `compact`、权限 `permission`、模型 `model`、下载日志 `export`）暂统一在光标/选区插入 `/`，后续可按目标 Agent 平台直接映射到具体斜杠指令或直发动作，并支持 `Ctrl+Z` 原生撤销。
2. **时间规划面板色温微调**：右翼备忘录的 7 段昼夜光影主题与主岛并排时可按目标产品偏好进一步微调透明度梯度。
3. **多平台窗口枚举扩展**：目前 `desktop-windows.mjs` 与 `win32-bridge.mjs` 针对 Windows 调优，跨 macOS / Linux 移植时仅需替换窗口列表与激活焦点系统调用，所有渲染层保持零改动。
