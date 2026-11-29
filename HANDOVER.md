# DeepSeek Island 项目交接报告

DeepSeek Island 是面向 DeepSeek Harness 的 Windows 灵动岛插件。当前交接覆盖 1:1 移植基线、主岛品牌切换、接管窗口选择器和备忘录图标。

最后更新于 2026-11-29（北京时间），已纳入 15:20 的备忘录更新。

---

## 一、这个项目是什么

把 **Antigravity 桌面插件**（灵动岛）移植到 **DeepSeek Harness（DSH）**，做成一个 DSH 插件。

| 角色 | 路径 | 说明 |
|---|---|---|
| **原工程** | `C:\Gemini island` | 参考实现，**唯一真相源**，只读不动 |
| **移植版** | `C:\DeepSeek island\dsh-island` | 交付物，DSH 插件 |
| 工作区 | `C:\DeepSeek island` | 含 `scratch\`（测试）、`backups\`、`docs\` |

**用户的核心要求**（原话）：

> 我只需要你把项目每个像素点都一模一样的移植过来，精确每一个像素，动画，构图，颜色，
> 而参考项目里已经拥有了一切，你要做的是照搬，而不是重新设计。

默认复用原版实现。DSH 运行环境差异和用户指定的动画调整登记在 [PORTING-MAP.md](PORTING-MAP.md)。

---

## 二、现在什么状态

### 功能状态

| 模块 | 状态 |
|---|---|
| 对话 | ✅ 可用 |
| 识屏 | ✅ 已接入图片附件和内容保护截屏，视觉能力依赖 `dsh-vision-router` |
| 文件分析 | ✅ 可用 |
| 备忘录（时间规划） | ✅ 复用随插件交付的 `planner-bridge.mjs`，由 `SessionHubAdapter` 接入 DSH |
| 聊天内日程补丁 | ✅ 可用（带反幻觉校验） |
| 模型切换 | ✅ 失败不再挂永久错误状态 |
| 灵动岛控制工具 | ✅ `island_launch`、`island_notify`、`island_set_status`、`island_control` 已注册为 DSH 原生工具 |
| 托盘 / 快捷键 / 文件架 / 拖拽 | ✅ 静态接线完整（未人工点验） |
| 电脑接管 | 工具桥接和窗口选择器已有实现。岛上发指令到模型实际操作的闭环仍待验收。 |

### 依赖环境

| 项 | 值 |
|---|---|
| DSH profile | `desktop` |
| 插件链接 | `~\.dsh\profiles\desktop\node_modules\dsh-island` → junction 到 `dsh-island\` |
| 本机视觉路由配置 | `provider: deepseek-account-vision` / `model: deepseek-flash` |
| 平台 | Windows 11 (26100)，DPR 1.5，物理 1707×1067 |
| Electron | 44.0.0 |
| 备忘录数据 | `~\.dsh\plugin_data\dsh-island\planner.json` |
| Helper 日志 | 默认 `~\.dsh\island\helper.log`，Host 目录可随 `DSH_HOME` 变化 |

### 测试与对比

从 `C:\DeepSeek island` 运行以下只读检查。

```powershell
node scratch/test-final-audit.mjs
node dsh-island/tools/compare-original.mjs --changed
node dsh-island/tools/compare-original.mjs --diff src/electron/renderer/island/modules/brand-morph.js
```

2026-11-29 核对结果为 **77 个文件，20 个一致、34 个仅品牌替换、22 个有实质差异、1 个缺失**。缺失项是原版自建更新服务 `src/host/update-service.mjs`。静态验收的 **26 项断言全部通过**。涉及 `planner.json` 的测试按数据安全一节单独执行。

### 主岛 DeepSeek ↔ Harness 切换动画

展开主岛后，点击中央鲸鱼进入 `island.js` 的 `selectChatMode()`，由 `brand-morph.js` 在同一个 `requestAnimationFrame` 循环中推进。常规双向切换为 **750 ms**。中途反向以当前帧为起点，根据已播放进度重新计算时长，最短 **220 ms**。

| 时间节点 | 当前行为 |
|---|---|
| 约 345 ms（46%） | Logo 微光达到最大半径，开始回缩。光心跟随鲸鱼位置，沿用现有蓝紫渐变。 |
| 375 ms（50%） | 外壳和输入栏到位。默认宽度为 432 px，DeepSeek 高 378 px，Harness 高 436 px。 |
| 约 653 ms（87%） | 底栏轮廓到位并开始交给真实控件绘制，光圈半径收稳。 |
| 690 ms（92%） | 余光淡尽。 |
| 750 ms | 清理动画舞台、冻结样式和交互锁。 |

- **中央鲸鱼**使用 `#hero-brand-mark` 单条 SVG 路径做蓝白填色插值，避免图标在变色中途透底。中途反向时沿用上一帧可见的光心、半径和亮度。
- **三行引导与底栏**共用 `deckP`。`deckEaseDelay: 0.18` 调缓进度曲线，两方向的可见交接点比上一版晚约 **20–30 ms**。行间错峰和真实控件接手时刻仍按原时间轴安排。
- **同步关系**分两处维护。`shellP` 驱动外壳和输入栏，`deckP` 驱动引导行、底栏轮廓和底栏内容。Harness → DeepSeek 收回时，轮廓纵向位置也跟随 `shellP`，以保持底栏与输入栏的间距。

代码入口见 [island.js](dsh-island/src/src/electron/renderer/island/island.js) 和 [brand-morph.js](dsh-island/src/src/electron/renderer/island/modules/brand-morph.js)。布局与底栏样式分别见 [expanded.css](dsh-island/src/src/electron/renderer/island/styles/expanded.css) 和 [harness-deck.css](dsh-island/src/src/electron/renderer/island/styles/harness-deck.css)。

离屏 Electron 逐帧验证已覆盖两个完整方向、中途反向、引导行错峰、底栏交接和光影退场。2026-11-29 14:05 已重启 Helper，并通过进程启动时间和 CDP 确认最新版已加载。

桌面观感验收时，展开主岛并点击中央鲸鱼，待切换完成后再点回。预期三行引导与底栏一起平缓交接，光圈收稳后余光淡尽。随后在切换中途点回，预期光影和内容从当前帧接续。

### 接管窗口选择器

窗口列举与缩略图采集分别进行。选择器打开期间，每 **650 ms** 请求一次 Win32 窗口清单，上一轮请求仍在执行时复用它。关闭选择器后停止轮询。标题由 Win32 读取，经 UTF-8 Base64 通过 PowerShell 输出，避免系统代码页破坏中文。窗口先排序再取前 12 个，正常窗口优先。

缩略图先走 `desktop-thumbnails.ps1` 的 Win32 单窗采集。`GetWindowRect` 和 `PrintWindow` 在同一个 `PER_MONITOR_AWARE_V2` 线程上下文中执行，尺寸使用物理像素。采集脚本检查窗口可见性、最小化状态、显示保护和消息响应，并由调用方限制运行时间。Electron 作为回退补齐可用画面和图标。

- 缩略图按原比例居中，完整放进原有卡片。最小化窗口有之前的缩略图时显示「最后画面」，首次采集前已最小化的窗口可能没有预览。
- 已有卡片就地更新图片、图标和标题。入场期间暂缓会改网格布局的清单变更，保留原来的卡片错峰。首次打开时最多等 400 ms 取得窗口数量，再开始菜单动画。
- 同一批 7 个窗口在提速前后都得到同 4 张预览，采集耗时由 **3.23 s 降到 0.50 s**。随后在 150% 缩放下，用四色测试窗口验证缩略图四角完整，并验证入场中补图保留卡片节点。

入口见 [窗口枚举](dsh-island/src/src/electron/platform/desktop-windows.mjs)、[单窗采集](dsh-island/src/src/electron/platform/desktop-thumbnails.ps1) 和 [选择器控制器](dsh-island/src/src/electron/renderer/island/modules/harness-deck.js)。Host、工具桥接和早期验证记录见 [接管模块交接](HANDOVER-接管模块.md)。

桌面验收时，展开主岛并切到 Harness，打开「后台窗口」。预期菜单一次展开，补图时卡片保持原位。再打开一个新窗口，预期它先出现在列表里，随后补图。此前已有预览的窗口最小化后应显示「最后画面」。

### 备忘录品牌图标

备忘录标题栏的彩色鲸鱼与「暂无安排」的单色鲸鱼共用 `#p-deepseek-shape`，路径取自主岛。标题栏沿用原星芒的红黄绿蓝渐变，红色高光移到尾鳍。空状态使用 `currentColor` 继承 `--phase-accent`，截图所在时段为金色。两处已通过 Electron 离屏渲染验证。2026-11-29 15:20 在最后一次图标修改后重启 Helper，并核对进程启动时间。图标定义见 [planner.html](dsh-island/src/src/electron/renderer/planner/planner.html)。

---

## 三、架构

```
DSH (Electron 主进程)
 └─ dsh-island 插件 (plugin/index.js)
     ├─ IslandHost (plugin/host/island-host.mjs)   ← 编排层，最核心
     │   ├─ HarnessRuntime — DSH 会话（prompt + 事件流）
     │   ├─ SessionHubAdapter — 让原版 planner-bridge 不改一行就能跑
     │   ├─ ControlServer — 与 helper 的 NDJSON 控制通道
     │   ├─ HelperSupervisor — 拉起/守护 helper 子进程
     │   ├─ island-tools.mjs — 注册 island_* 工具
     │   └─ planner-validate.mjs — 反幻觉校验
     │
     └─ Helper (src/src/electron/main.mjs)  ← 独立 Electron 进程
         └─ 透明置顶窗口（灵动岛）+ 备忘录窗 + 文件架窗
```

### 关键数据流

```
用户在岛上打字
  → helper 渲染层 → IPC → helper 主进程
  → control-server (NDJSON) → Host
  → HarnessRuntime.runTurn() → sessionController.prompt() → DSH 会话
  → assistant/chunk 事件流 → Host 转 agent_event
  → control-server → helper → 渲染层打字机逐字显示
```

Helper 鉴权成功后，Host 通过 `auth_ok` 下发模型列表、交互模式、会话 ID 和备忘录快照。识屏先探测视觉能力，再通过 DSH 图片附件提交截图。备忘录的输出契约来自 `src/skills/island-planner/SKILL.md`，包括标题和备注长度、`upsert`、`removeIds` 及 `id` 的语义。

### 目录

```
dsh-island/
├─ package.json          插件清单（name: dsh-island, main: plugin/index.js）
├─ cordis.patch.yml      DSH 配置：preset-island + dsh-island-host 行
├─ icon.svg              插件图标（DeepSeek 鲸鱼）
├─ locale/{zh,en}.json   插件元信息
├─ plugin/                 ← Host 层（改这里要重启 DSH）
│   ├─ index.js
│   └─ host/*.mjs
├─ src/                   ← vendored 原工程源码
│   └─ src/
│       ├─ shared/        共享常量与类型
│       ├─ host/          原版 host 模块（planner-bridge 等，直接复用）
│       └─ electron/
│           ├─ main.mjs   helper 入口
│           ├─ main/      各功能模块
│           ├─ windows/   窗口管理
│           ├─ renderer/  渲染层（island / planner / shelf）
│           └─ platform/  平台相关（截屏等）
├─ tools/                 对比与重载工具
└─ docs/                  文档
```

---

## 四、修改流程（必须遵守）

### 铁律：动手前先回原工程看

**这是硬性前置条件，不是建议。** 用户明确要求过，且违反过多次导致返工。

四个步骤，一步不能跳：

1. **定位** — 在 `PORTING-MAP.md` 找原版对应文件
2. **读全文** — 完整读那一段实现，不是扫一眼。确认调用者、依赖、产出
3. **对比** — 用工具，别靠记忆：
   ```bash
   node dsh-island/tools/compare-original.mjs src/相对路径
   ```
4. **判定** — 按优先级：
   - 原版能直接用 → `import` 原版，一行不改（**首选**）
   - 只差运行环境 → 写适配器，把差异挡在适配器里，原版逻辑不动
   - 确实不适用 → 才自己写，**必须在注释里写明为什么**

### 改完必须验证加载

| 改动位置 | 生效方式 | 命令 |
|---|---|---|
| `dsh-island/plugin/host/*` | 重启 DSH | 手动重启。`node dsh-island/tools/reload.mjs host` 只查看重启提示 |
| `dsh-island/src/src/electron/*` | 重启 Helper | `node dsh-island/tools/reload.mjs helper` |
| `dsh-island/src/src/shared/*` | 重启 DSH 和 Helper | — |

对照文件修改时间和对应进程的启动时间。若现象仍在，先排查重复实例和原版进程，再对照参考实现。

```powershell
Get-ChildItem <改的文件> | Select -Expand LastWriteTime
Get-Process -Name "DeepSeek Harness" | Select Id, StartTime
Get-CimInstance Win32_Process -Filter "Name='electron.exe'" |
  Where-Object { $_.CommandLine -like '*main.mjs*' -and $_.CommandLine -notlike '*--type=*' } |
  Select ProcessId, CreationDate
```

---

## 五、踩过的坑（务必读）

### 坑 1：CRLF / LF 污染

原版文件用 **LF**。用 PowerShell 的 `Set-Content` / `Out-File` 写文件会**自动转成 CRLF**，
导致 `compare-original.mjs` 把整个文件判为「实质改动」，掩盖真实差异。

**正确写法**（保留原文件行尾）：

```powershell
$c = [System.IO.File]::ReadAllText($p, [System.Text.UTF8Encoding]::new($false))
$c = $c -replace "`r`n", "`n"          # 确保 LF
[System.IO.File]::WriteAllText($p, $c, [System.Text.UTF8Encoding]::new($false))
```

**不要用** `Set-Content` / `Out-File` / `>` 重定向写源码文件。

### 坑 2：编辑工具对中文/CRLF 的匹配失败

`edit` 工具用「精确字符串匹配」，遇到中文或 CRLF 常报 not found。
改用**行号索引替换**（`[System.IO.File]::ReadAllLines` + 按索引拼接），
但**每次替换后索引会漂移**，要重新定位。

插入多行时小心 `try { }` 结构——我曾插入诊断日志破坏了 `try/catch`，只能从备份恢复。

### 坑 3：被测试方法骗了（多次）

**症状**：测出「动画根本没跑」。

**真因**：我用 CDP 强改 `document.getElementById('island').setAttribute('data-mode','expanded')`，
但 JS 内部的 `currentMode` 变量没变，窗口仍是 `136×30`（hidden 尺寸），
所以 `selectChatMode` 走了 `snapTo` 瞬时切换分支，不播动画。

**正确做法**：用真实交互路径触发。要么用 `island_control` 工具，要么在渲染层调真实函数。

判断当前是不是真实展开态：

```js
document.getElementById('island').getBoundingClientRect().width  // 432 = 真展开 / 136 = 假的
```

### 坑 4：引导行和底栏必须共用进度

调这组区块的速度时，沿用统一的 `deckP`。`targetContentStartP/EndP`、`exitContentEndP`、`rowOutStartP/EndP`、`rowInStartP/EndP` 和 `rowStaggerP` 都是这条曲线上的相对位置。控件轮廓到位时刻 `deckEndU` 与交接起点 `handoffStartU` 都是 `0.87`。调整前段节奏后，复测这两个节点和两个切换方向。

### 坑 5：`display:none` 让测量返回 null，动画自动降级

`measureLayoutRect()` 里 `if (w < 4 || h < 4) return null`。
品牌切换时目标菜单若还是 `display:none`，测量失败 → `start()` 直接走 `cleanupAndDegrade()`，
**动画整体降级成瞬时切换**，且不报错。

原版靠 `applyVisual(target)` 在测量**之前**设 `welcome-body[data-brand]`，让目标菜单先可见。
检查点：`measureRowRects()` 之前目标 grid 必须 `display: flex` 且 `offsetWidth > 4`。

### 坑 6：helper 重启有次数限制

连续 reload helper 太多次会耗尽 supervisor 的重试额度：

```
helper 持续失败，已停止重试（等待插件重载）
```

之后只能**重启 DSH**。调样式时攒一批再 reload，别逐个试。

### 坑 7：用模拟输入验证 UI 是浪费时间

花大量时间算 DPI、坐标、`SetCursorPos`，真因往往别处（比如两个窗口叠在一起）。
**用 CDP 读 DOM、读计算样式、截图**，比模拟输入可靠得多。

---

## 六、当前移植差异

| 文件 | 改了什么 | 为什么 |
|---|---|---|
| `main.mjs` | 模型列表下发、`sendContentProtection` 等 | 适配 DSH |
| `platform/win32-bridge.mjs` | 截屏改 `setContentProtection` | 原版 `setOpacity(0)` 会闪、对透明窗不可靠 |
| `preload/island.cjs` | 暴露 `probeVision()` | 渲染层需要问视觉能力 |
| `renderer/island/index.html` | 鲸鱼图标、vision-guard、模型选项动态化 | 品牌替换 + 功能适配 |
| `renderer/island/island.js` | `isSubmittingPrompt` 提前、`ensureConversationVisible()`，中央 Logo 接入单路径填色 | 防窗口抽搐并适配鲸鱼图标 |
| `renderer/island/modules/brand-morph.js` | 中央 Logo 填色、光影回缩与引导行和底栏的共用进度 | 按用户反馈微调切换观感，沿用 750 ms 总时长和控件交接时刻 |
| `renderer/island/styles/base.css` | 胶囊 halo 隐藏（**仅 `.compact-logo` 选择器**）、`translateY(1px)` | 鲸鱼图标视觉对齐 |
| `renderer/island/styles/pill-toast.css` | `gap`、`flex`、时间色、文字 `-1px` | 品牌词变长后重新配平 |
| `renderer/island/modules/chat-feed.js` | 识屏前探测视觉能力 | 缺失时弹引导卡 |
| `renderer/planner/planner.js` | `pickInitialDate()` | 日期选择适配 |
| `renderer/planner/planner.html` | 标题栏四色鲸鱼与空状态单色鲸鱼 | 用户指定的品牌替换 |
| `platform/desktop-windows.mjs`、`platform/desktop-thumbnails.ps1` | 分离窗口枚举和预览，新增按物理像素采集的 Win32 快路径 | 缩短预览等待并修复高 DPI 裁切 |
| `renderer/island/modules/harness-deck.js`、`renderer/island/styles/harness-popover.css` | 快速局部补图、入场期间稳定网格、预览等比显示 | 保留菜单动画并避免异步补图跳动 |
| `shared/constants.mjs` | 路径根 `~/.dsh`、env 前缀 `DSH_ISLAND_` | 移植后真实目录 |
| `sidecar-host.mjs` / `host/http-bridge.mjs` | 不再需要 HTTP 桥 | 由 DSH 宿主取代 |
| 其余 | 见 `PORTING-MAP.md` | — |

**`src/host/update-service.mjs` 缺失**：那是自建 OTA 更新，DSH 插件由 `plugin_manager` 管更新，不需要。

文件差异清单由 `compare-original.mjs --changed` 输出，适配原因见 `PORTING-MAP.md`。

---

## 七、重要提醒

### 品牌图标与飞入动画

`#deepseek-star-clip` 和 `#harness-arch-clip` 的原版定义保留在 SVG 中。主岛中央切换使用 `#hero-brand-mark`。`.deepseek-logo-halo` 元素继续由 `logo-transfer.js` 写入 `style.opacity`，紧凑胶囊通过限定作用域的 CSS 隐藏光晕。

### 数据安全

`planner-store.mjs` 通过用户主目录定位 `~/.dsh/plugin_data/dsh-island/planner.json`，`DSH_HOME` 无法隔离这份数据。常规测试调用纯函数。确需写盘时，先备份真实文件并在测试后恢复、核验。`scratch/_store-isolation.mjs` 会直接写真实存储，引用它的测试须按上述规则单独执行。

### 验证风格

- 单元测试放 `scratch/test-*.mjs`
- 用 CDP 读真实 DOM/样式/截图，不要靠猜
- **不要用模拟鼠标键盘验证 UI**——用户原话：「用户没这个能力」
- 需要用户手工验证时，明确说清步骤和预期结果

---

## 八、文档索引

| 文档 | 内容 |
|---|---|
| `AGENTS.md` | 工作规则五条铁律（每次改前必读） |
| `PORTING-MAP.md` | 原版与移植版对照表、实质改动登记和已知问题 |
| `HANDOVER-接管模块.md` | 接管 Host 与桌面工具桥接的交接记录，窗口选择器的现状见本报告 |
| `dsh-island/docs/移植完成度盘点.md` | 各模块完成状态 |
| `dsh-island/docs/截屏穿透复刻指南.md` | 内容保护截屏的完整实现与验证方法 |
| `dsh-island/docs/性能体检报告.md` | 性能数据与瓶颈分析 |
| `dsh-island/docs/注释体检报告.md` | 代码注释审查结果 |

---

## 九、待办与排查线索

1. 交接记录中，截屏偶发失败最后记录于 2026-11-28。若再出现，优先在 `helper.log` 查找 `CreateForWindow failed hr: -2147024809`。
2. 托盘菜单、拖拽文件链路、文件架窗口仍待人工点验。
3. 主岛动画和窗口选择器的桌面观感，按对应章节的步骤人工点验。
4. 接管端到端仍待验收。选择现有测试窗口、开始接管并提交简单操作，结合 `helper.log` 的 `[takeover]` 记录确认进入接管分支、工具挂载成功且操作确实发生。
