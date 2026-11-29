# 原工程 ↔ 移植版 对照表

> 本表是「改动前先回原工程观察」的入口。
> 任何修改前，先在左列找到对应功能，打开原版文件读完，再看右列移植版怎么接的。

- 原工程：`C:\Gemini island`
- 移植版：`C:\DeepSeek island\dsh-island`
- 移植版里的 `dsh-island\src\` 是**原工程 `src\` 的逐字节副本**（仅品牌词与路径常量不同），改动前先确认它是否已被改过。

---

## 一、Host 层（运行在 DSH 进程里）

| 功能 | 原工程实现 | 移植版实现 | 接法 |
|---|---|---|---|
| 消息分发总入口 | `src/sidecar-host.mjs` `handleHelperMessage()` | `plugin/host/island-host.mjs` `onMessage()` | **逐条对照**，原版每个 `msg.type` 分支都要有对应处理 |
| 备忘录业务 | `src/host/planner-bridge.mjs` `createPlannerBridge()` | 直接 `import` 原版文件调用 | 一行未改，只提供 `sessionHub` 适配器 |
| 统一会话/任务队列 | `src/host/session-hub.mjs` | `plugin/host/session-hub-adapter.mjs` | 只实现 `buildSkillHeader` / `enqueueTurn` / `getSnapshot`，把 `agentapi` 换成 Harness 运行时 |
| 对话与跨模块补丁 | `src/host/agent-bridge.mjs` `submitChat(msg)` | `plugin/host/island-host.mjs` `onChat` | **必须读 `msg.files`**，用 `attachmentContext` 拼在「用户需求」之前 |
| 文件分析（读取思考） | `src/host/agent-bridge.mjs` `analyzeFiles(msg)` | `plugin/host/island-host.mjs` `onAnalyze` | **从 `msg.files` 读，不是 `msg.text`**；提示词用原版 `buildFileAnalysisPrompt`；kind 记 `chat` |
| 提示词与结构化解析 | `src/host/prompts/chat-parsers.mjs` | 直接 `import` 原版 | 一行未改 |
| 电脑接管提示词 | `src/host/prompts/takeover-prompt.mjs` | `plugin/host/island-host.mjs` `buildTakeoverPrompt()` | 内联副本，需与原版逐条比对四条铁律 |
| 技能规范 | `skills/*/SKILL.md` | `dsh-island/src/skills/*/SKILL.md` | 原版全文，只改品牌词 |
| 控制通道 | `src/host/control-socket.mjs` | `plugin/host/control-server.mjs` | 协议一致；**认证快照 `auth_ok` 必须带 `planner` 等完整字段** |
| 助手进程看护 | `src/host/helper-watchdog.mjs` | `plugin/host/helper.mjs` | 行为一致 |
| HTTP 桥 | `src/host/http-bridge.mjs` | 无（由 DSH 取代） | 移植后不需要 |

## 二、共享层（Electron 主进程与 Host 共用）

| 功能 | 原工程 | 移植版 | 说明 |
|---|---|---|---|
| 日程存储与增量合并 | `src/shared/planner-store.mjs` | `dsh-island/src/src/shared/planner-store.mjs` | 原版逻辑；`applyPlannerPatch` 自带 id 去重 |
| 跨进程常量 | `src/shared/constants.mjs` | 同名 | 唯一允许改路径的文件 |
| 会话持久化 | `src/shared/session-store.mjs` | 同名 | — |
| 托盘/文件架存储 | `src/shared/shelf-store.mjs` | 同名 | — |
| 偏好设置 | `src/shared/preferences.mjs` | 同名 | — |

## 三、Electron 层（Helper 进程）

| 功能 | 原工程 | 移植版 | 说明 |
|---|---|---|---|
| 主进程入口 | `src/electron/main.mjs` | `dsh-island/src/src/electron/main.mjs` | 已改：控制端口环境变量名、`webContents.invalidate()` 替代 resize 重绘 |
| IPC 分发 | `src/electron/main/ipc-handlers.mjs` | 同名 | 已改：窗口已可见时不再重复 `open()` |
| 二级视窗管理 | `src/electron/windows/subpanel-window.mjs` | 同名 | 已改：blur 不再 resize；位置未变不 `setPosition` |
| 岛渲染层 | `src/electron/renderer/island/island.js` | 同名 | 已改：提交期间 `isSubmittingPrompt` 提前置位，blur 不收回 |
| 主岛品牌切换动画 | `src/electron/renderer/island/modules/brand-morph.js`、`src/electron/renderer/island/index.html` | 同名 | 复用原版时间轴与布局交接，同形鲸鱼使用单路径插值颜色，涟漪平滑起落并衔接中途反向，引导行与底部控件复用同一条略放慢的进度曲线 |
| 备忘录渲染层 | `src/electron/renderer/planner/planner.js` | 同名 | 已改：`pickInitialDate()` 打开时定位到有内容的日期 |
| 备忘录品牌图标 | `src/electron/renderer/planner/planner.html` | 同名 | 标题栏复用原版四色渐变，空状态沿用原版阶段色，两处共用 DeepSeek 鲸鱼轮廓 |
| Preload 桥 | `src/electron/preload/*.cjs` | 同名 | — |
| 平台桥 | `src/electron/platform/*.mjs` | 同名 | — |
| 接管窗口选择器 | `src/electron/platform/desktop-windows.mjs`、`src/electron/renderer/island/modules/agy-deck.js`、`src/electron/renderer/island/styles/agy-popover.css` | `desktop-windows.mjs`、`harness-deck.js`、`harness-popover.css` | Win32 枚举补全真实窗口，Unicode 标题经 UTF-8 无损传递，先刷新窗口清单，再用 Win32 单窗预览补图，Electron 负责回退和图标。最小化窗口可显示最后画面。采集按物理像素，预览等比完整显示，补图不重建入场卡片 |

---

## 四、移植版相对原版的实质改动（逐条登记）

用 `node dsh-island/tools/compare-original.mjs` 可随时复现这份清单。
每一处都必须能回答「为什么原版不能用」。

| 文件 | 改动 | 原因 |
|---|---|---|
| `src/electron/main.mjs` | ① 控制端口环境变量名 ② 新增 `island:probe-vision` IPC ③ `setBounds(+1)` 重绘改为 `webContents.invalidate()` | ① rebrand 后变量名变了，helper 必须读新名 ② 用户要求识图插件强制依赖，需先探测能力 ③ 前者造成可见抖动 |
| `src/electron/main/cursor-tracker.mjs` | 提前 return 时重新排定时器 | 原版一旦 `!isVisible` 就再也不重排，追踪器永久停摆，窗口再也无法自动隐藏 |
| `src/electron/main/ipc-handlers.mjs` | ① 新增 `island:probe-vision` 处理 ② 备忘录已可见时不再 `open()` | ① 同上 ② 每次提交都重算停靠坐标会让窗口跳一下 |
| `src/electron/preload/island.cjs` | 暴露 `probeVision()` | 渲染层需要询问视觉能力 |
| `src/electron/renderer/island/index.html` | 引入 `vision-guard.css` / `vision-guard.js` | 识图插件缺失时的引导卡 |
| `src/electron/renderer/island/island.js` | ① `isSubmittingPrompt` 提前置位 ② 新增 `ensureConversationVisible()` | ① 否则提交时的 blur 会把 `conversation` 改回 `hidden`，窗口抽搐 ② 引导卡会被插进 0×0 的隐藏容器 |
| `src/electron/renderer/island/modules/chat-feed.js` | 识屏前探测视觉能力，缺失则弹引导卡 | 用户要求「强制依赖，失败就让用户去装」 |
| `src/electron/renderer/planner/planner.js` | 新增 `pickInitialDate()` | 原版固定停在今天；安排都在明天时重启后看到空白，误以为数据丢了 |
| `src/electron/windows/subpanel-window.mjs` | ① blur 不再 resize ② 位置未变不 `setPosition` | 两者都会造成可见抖动 |
| `src/shared/constants.mjs` | 路径根改为 `~/.dsh`，环境变量统一 `DSH_ISLAND_` 前缀 | 移植到 DSH 后的真实目录 |
| `renderer/island/index.html`（图标） | 品牌图标换成 DeepSeek 官方鲸鱼路径 | 原版 `#deepseek-sparkle` 是 Gemini 四角星、`#harness-logo` 是 Antigravity 拱形，都是别家的标识。换成官方鲸鱼（simple-icons v16 路径，未改形状），蓝色/白色两版，背景透明 |
| `src/electron/platform/win32-bridge.mjs` | 截屏改为「内容保护优先，透明度回退」 | 原版用 `setOpacity(0)` 把窗口变透明再截图，用户会看到岛上闪一下；改用 `setContentProtection(true)`（Windows 10 2004+ 的 `WDA_EXCLUDEFROMCAPTURE`）让窗口**在屏幕上照常显示、但不进入截图**，无闪烁。仅在截屏期间开启，`finally` 里恢复 |

---

## 五、品牌改名覆盖范围

原版 `gemini` / `antigravity` / `AGY` / `反重力` 字样必须全部消除。

- `dsh-island/src/**`：由 `tools/rebrand-run.mjs` 批量处理（`tools/rebrand.lib.mjs` 是规则源，**故意保留原词**）
- `dsh-island/plugin/**`：手写代码，需同样跑品牌替换
- 清单文件：`package.json` `name`、`cordis.patch.yml` 的 `id`/`name`、`plugin/index.js` 的 `export const name` 必须全为 `dsh-island`
- 技能目录：`src/skills/dsh-island/`（原为 `gemini-island`）

自检：

```powershell
# 应当只命中 tools/ 下的替换规则文件
Get-ChildItem -Recurse -File -Include *.mjs,*.js,*.json,*.yml,*.md |
  Where-Object { $_.FullName -notlike "*node_modules*" -and $_.FullName -notlike "*archive*" } |
  Select-String -Pattern "gemini|antigravity|AGY|反重力"
```

---

## 六、移植时必须核对的「易漏点」

这些是已经踩过的坑，每次改动都要重新确认：

1. **`auth_ok` 快照字段**
   原版 `control-socket.mjs`：`sendToHelper({ type: 'auth_ok', ...getAuthSnapshot() })`
   `getAuthSnapshot()` 含 `planner: plannerBridge.getSnapshot()`。
   缺了它 → helper 每次启动都是空状态 → 「重启后数据全没了」。

2. **helper 消息分支**
   原版 `handleHelperMessage` 的每个 `msg.type`：
   `ui_state` / `chat` / `screen_analyze` / `files_analyze` /
   `planner_ingest` / `planner_toggle_done` / `planner_delete_item` /
   `planner_clear_completed` / `planner_set_always_show` / `planner_set_bounds` /
   `set_config` / `takeover_state` / `set_interaction_mode` / `new_chat` / `cancel`
   少接一条 → 对应功能「不记忆」。

3. **SKILL.md 是输出契约的唯一来源**
   不要自己写提示词格式。原版的 `title ≤20字` / `note ≤32字` /
   `upsert` / `removeIds` / `id` 字段语义都在里面。

4. **时刻校验要按「能否从原文推出」判断**
   不能按「原文逐字包含」判断，否则「七点 → 19:00」会被误判成幻觉。

5. **窗口几何不要用 resize 强制重绘**
   原版用 `setBounds(height+1)` 再还原，副作用是可见抖动。用 `webContents.invalidate()`。

**11. 截屏不要靠隐藏窗口**
   原版 `captureCurrentScreen` 用 `setOpacity(0)` 把岛和备忘录变透明再截图——
   对本来就是透明窗口的岛并不可靠，而且用户能看到闪一下。
   改用 `win.setContentProtection(true)`：窗口在屏幕上正常显示，但不出现在
   截图/录屏里（Win10 2004+ 的 `WDA_EXCLUDEFROMCAPTURE`）。
   **必须成对调用**，`finally` 里恢复 `false`，否则窗口会永久无法被截图/录屏。
   老系统或不支持的窗口，整体回退到原透明度方案。

**12. 品牌图标不能只换颜色**
   原版的 `#deepseek-sparkle` 是 **Gemini 四角星**、`#harness-logo` 是 **Antigravity 拱形**，
   rebrand 只改了名字，形状还是别家的。已换成 DeepSeek 官方鲸鱼：
   - 路径取自 simple-icons v16 `deepseek.svg`，一个控制点都没改
   - 蓝 `#4D6BFE` 替换原 Gemini 位、白 `#FFFFFF` 替换原 AGY 位
   - 去掉原来的 `clip-path` + 多层渐变矩形，改成单个纯色 `<path>`，背景天然透明
   - `transform="translate(3.69 0.03) scale(3.887)"` 把 24×24 原始路径放进 100×100 坐标系

   保留原版 `#deepseek-star-clip` 和 `#harness-arch-clip` 定义。主岛中央 Logo 的两种模式使用同一条鲸鱼路径，
   由 `brand-morph.js` 直接插值填色，避免半透明叠层在中间帧透底。总时长沿用原版 750 ms。
   光心跟随 Logo，半径在 46% 绽至最大，在 87% 交接控件时回缩到位，余光在 92% 淡完。
   反向时沿用上一帧可见的光心、半径和亮度。

**13. 品牌词变长后，紧凑胶囊要重新配平**
   原版紧凑胶囊按 `Gemini`(6 字) / `AGY`(3 字) 配的尺寸，换成
   `Deepseek`(8 字) / `Harness`(7 字) 后文字明显变长，原参数下会出现
   「文字贴图标、右侧拖一大片空」的失衡。一共四处调整，缺一不可：

   | 位置 | 改动 | 原因 |
   |---|---|---|
   | `island.js` `MODES.compact.width` | 170 → **150** | 收窄总宽，把空档压掉；Deepseek 仍需完整显示，150 留 7.4px 余量 |
   | `.compact-left` `gap` | 8 → 16 → **回到 8** | 图标与标题要读成一组；靠加大间距治不了空档，只会让两者脱节 |
   | `.compact-left` `flex` | 加 `1 1 auto` | 左组固定撑满，两种品牌的**文字起点固定**，差异只占中间弹性区 |
   | `.compact-clock` `color` | `--text-muted`(.54) → **`--text-secondary`(.72)** | 深底上原色偏灰，和时间对比度不足 |

   **两处 1px 微调，方向相反，别搞混**：

   - `.compact-logo use { transform: translateY(1px) }` —— 鲸鱼**下移**。尾巴上翘导致图形
     视觉重心比字盒高，整只往下挪才和标题/时间对齐。改内层 `<use>`，不动容器尺寸。
   - `.compact-label { transform: translateY(-1px) }` —— 文字**上移**。基线本来与时间一致，
     但 label 是 12.5px、时间是 11px，小写 x-height 天然比数字矮，底部齐平后顶部会低一截。
     上移 1px 后**小写顶与数字顶完全重合**（实测都是 30.67），代价是基线错开 1px、大写 H 高于数字 2px。

   **还有一个只在胶囊上生效的开关**：
   `.compact-logo .deepseek-logo-halo { display: none }` —— 关掉图标背后那层
   `inset:-38%` 的 radial-gradient 圆斑（直径是图标的 1.75 倍）。
   **只给这一个选择器，不能改全局**：主岛 hero、品牌飞入动画、拖拽区图标都各有自己的 halo，
   全局隐藏会一起干掉。**也不能删 DOM** —— `logo-transfer.js` 直接对
   `halo.style.opacity` 赋值且没有 null 检查，元素不存在会抛 `TypeError`。

6. **每条 helper 消息的字段名都要核实**
   已经踩过两次：
   - `files_analyze` 发的是 `{ id, files, model, mode }`，**没有 `text`**
   - `chat` 发的是 `{ id, text, model, mode, reuseConversation, takeover, files }`，**附件在 `files`**

   错读字段的后果都是「静默丢内容」：界面停在思考中，或者模型开始凭空猜。
   现存的字段对照：
   - `chat` → `id, text, model, mode, reuseConversation, takeover, files`
   - `screen_analyze` → `id, imagePath, model, mode`
   - `files_analyze` → `id, files, model, mode`
   - `planner_ingest` → `source, text, imagePath, targetDate, model`
   - `planner_set_always_show` → `enabled, alwaysShowWindow`
   - `planner_set_bounds` → `bounds`
   - `set_config` → `model`
   - `takeover_state` → `takeover`


7. **工具名 `read_file` 必须换成本环境的 `read`**
   原工程跑在 Harness 上，读文件的工具叫 `read_file`；DSH 里叫 `read`。
   适配点在 `harness-runtime` 的 `promptTransform`（唯一入口，所有车道都过）。

8. **图片文件不能靠 `read`，必须走 attachment**
   会话模型读不了二进制图片。原版 `read_file` 一个 png 能出内容，是因为它跑在
   能读图的模型上。DSH 里图片要 `ctx.attachments.saveImages()` 转成附件随消息发出。

9. **附件的引用逻辑（原版 `submitChat`）**
   ```js
   const files = Array.isArray(msg.files) ? msg.files : [];
   const attachmentContext = files.length > 0 ? ['本条消息附带的文件：', buildFileContext(files)] : [];
   // buildPrompt 里：
   lines.push(...attachmentContext, `用户需求：${text}`);
   ```
   移植版的 `prepareFileAttachments()` 保留这个结构，只把图片换到 attachment 通道。
   **`onChat` 和 `onAnalyze` 都必须走它**，不要各写一套。

10. **会话 provider 必须是视觉 route**
    dsh-vision-router 注册的是影子路由（默认 `deepseek-vision`，本机 profile 用
    `deepseek-account-vision`）。纯文本 route 的会话收到图片轮会被拒绝或忽略。
    岛会话走 `agentDefaultModel.currentSelection()`，因此全局默认模型必须是视觉 route。
