# 交接报告 · 电脑接管模块

- 交接时间：2026-11-29 14:45（本地）
- 交接原因：原负责人（AI）在多轮返工后未能让用户满意，交接给后续处理者
- 当前状态：**接管模块代码已完成并部分验证，但「岛上点开始接管 → 真实操作」的完整闭环用户尚未成功走过**

---

## 0. 先读这个：我哪里做错了

诚实记录，避免你重复踩坑。

| 错误 | 后果 | 教训 |
|---|---|---|
| 按 CLI 命令列表注册工具（26 个），而非按原版 `TAKEOVER_TOOL_LABELS`（20 个） | 多出的 `desktop_launch` 让模型去启动 Chrome，撞上沙箱 crashpad 限制 | **工具集必须逐一对照原版，不能"CLI 有就都给你"** |
| 把接管工具注册到插件根 `ctx` | 主对话也能操作桌面，权限边界错误 | 必须注册到 **agent 作用域** `agent.ctx` |
| 参数格式写成 `--ref` / `--window-id` | 10 个操作类命令全部 `INVALID_ARGS` | agent-desktop 的操作命令用**位置参数** `<REF>` |
| 反复修改动画 CONFIG 参数 | 破坏耦合关系，用户反馈"动画差别极大" | 那些参数共享 `deckP` 时间轴，**不能单独调** |
| 用 CDP 强改 `data-mode` 做测试 | 测得"动画没跑"是假象（`currentMode` 没变） | 验证必须走真实交互路径 |
| PowerShell 写文件默认 CRLF | 覆盖了原版 LF，`compare-original` 判定整个文件"实质改动"，掩盖真实差异 | 用 `[System.IO.File]::WriteAllText` + 显式 LF |

**最重要的一条**：每次改动前先回 `C:\Gemini island` 读原版实现。这不是建议，是这个项目唯一可靠的工作方式。

---

## 1. 项目结构

| 角色 | 路径 |
|---|---|
| **原工程（唯一真相源）** | `C:\Gemini island` |
| **移植版（交付物）** | `C:\DeepSeek island\dsh-island` |
| 工作区 | `C:\DeepSeek island`（`scratch\` 测试、`backups\` 备份、`docs\` 文档） |
| 备忘录数据 | `~\.dsh\plugin_data\dsh-island\planner.json` |
| helper 日志 | `~\.dsh\island\helper.log` |

### 核心工具

```powershell
cd C:\DeepSeek island

# 与原版逐文件对比（最重要的工具）
node dsh-island/tools/compare-original.mjs
node dsh-island/tools/compare-original.mjs --changed          # 只看实质改动
node dsh-island/tools/compare-original.mjs src/path/to/file   # 单文件

# 全部测试（当前 20 个，应全过）
Get-ChildItem scratch -Filter "test-*.mjs" | ForEach-Object { node $_.FullName }

# 重启 helper（改 Electron 层后）
node dsh-island/tools/reload.mjs helper
```

**当前基线**：77 个可对比文件 → 一致 20 / 仅品牌词 37 / 实质改动 19 / 缺失 1

---

## 2. 接管模块架构

### 原版怎么做的

```
Antigravity IDE（宿主）
  └─ MCP client
       ├─ server "gemini-island_agent-desktop"        （UIA 无头）
       └─ server "gemini-island_agent-desktop-headed" （物理键鼠）
            ↓ stdio
       独立进程 agent-desktop
            ↓
       模型调 call_mcp_tool(ServerName, ToolName, Arguments)
```

**20 个工具**（`src\host\prompts\takeover-prompt.mjs` 的 `TAKEOVER_TOOL_LABELS`）：

```
desktop_find          desktop_snapshot       desktop_click
desktop_double_click  desktop_right_click    desktop_mouse_click
desktop_mouse_move    desktop_mouse_wheel    desktop_drag
desktop_set_value     desktop_type           desktop_press
desktop_batch         desktop_focus_window   desktop_restore
desktop_list_windows  desktop_screenshot      desktop_get
desktop_clipboard_set desktop_clipboard_get
```

**没有 `desktop_launch` / `desktop_close_app`。** 接管的模型是「只操作已存在的窗口」，
不负责启动应用。`skills\island-takeover\SKILL.md` 也从头到尾没提启动。

### 移植版怎么做的

```
DSH（宿主）
  └─ dsh-island 插件
       └─ IslandHost.onChat()
            ├─ message.takeover.active ? → kind='takeover'
            ├─ armTakeoverTools()   ← 按 agent 作用域注册 20 个 desktop_*
            └─ runtime.submit({ kind:'takeover', prompt: buildTakeoverPrompt(...) })
                 ↓
            agent 调 desktop_* 工具
                 ↓
            takeover-tools.mjs → execFile(agent-desktop CLI)
```

### 涉及文件

| 文件 | 作用 | 状态 |
|---|---|---|
| `plugin/host/takeover-tools.mjs` | **核心**：20 个工具定义 + CLI 参数映射 | 新建，已验证 |
| `plugin/host/island-host.mjs` | `armTakeoverTools()` 按 agent 注册；`getScheme()`；`buildTakeoverPrompt()` | 已改 |
| `plugin/host/harness-runtime.mjs` | 新增 `getAgent(sessionId)` | 已改 |
| `plugin/index.js` | **不再**全局注册接管工具（注释说明原因） | 已改 |
| `src/src/electron/platform/desktop-windows.mjs` | 窗口枚举（Win32 预过滤） | **今天刚修，已验证** |

---

## 3. 关键实现细节（供后续修改）

### 3.1 CLI 参数格式（踩过坑）

agent-desktop 的操作类命令用**位置参数**：

| 工具 | CLI 调用 |
|---|---|
| `desktop_click` | `click <REF> [--timeout-ms N]` |
| `desktop_type` | `type <REF> [TEXT] [--interval-ms N]` |
| `desktop_set_value` | `set-value <REF> <VALUE>` |
| `desktop_press` | `press <COMBO> [--window-id W]` |
| `desktop_focus` | `focus <REF>` |
| `desktop_scroll` | `scroll <REF> [--direction D] [--amount N]` |
| `desktop_select` | `select <REF> <VALUE>` |
| `desktop_toggle` | `toggle <REF>` |
| `desktop_get` | `get <REF> [--property P]` |

观察类命令才用 `--window-id` / `--app` 这类 flag。

### 3.2 输出格式

CLI 所有命令统一返回：

```json
{ "version": "2.6", "ok": true, "command": "...", "data": {...} }
```

**失败时也返回合法 JSON**（`ok:false, error:{code, message, disposition}`），
所以桥接层**不靠退出码判断成功**，而是解析 stdout。

**`data` 形状不统一**：`list-windows` 是数组，`find` 是 `{matches}`，`snapshot` 是 `{tree,...}`。
因此工具 output schema 里 `data` 声明为 **`string`**（JSON 序列化），不能声明成 `object`，
否则 DSH 的 schema 校验会在返回数组时报 `"value.data" must be an object`。

### 3.3 UIA 模式的策略限制

实测（agent-desktop 1.3.1，Windows）：

| 操作 | UIA 模式 | 说明 |
|---|---|---|
| `set_value` | ✅ 可用 | 纯语义 `ValuePattern.SetValue`，不抢焦点 |
| `click` / `press` / `scroll` / `toggle` | ✅ 可用 | |
| `type` | ❌ `POLICY_DENIED` | 语义动作不可用 + 焦点回退被拒 |
| `focus` | ❌ `POLICY_DENIED` | SetFocus 会移动前台窗口 |
| 所有鼠标类 | ❌ | 需要 `--headed`（mouse 方案） |

原版提示词第 3 条本来就写「有 ref_id 优先用 `desktop_set_value`」，**与此限制吻合**。

### 3.4 窗口枚举（今天刚修）

**原版实现**：只靠 `desktopCapturer.getSources({types:['window']})`，
用「缩略图非空 + ≥24px」过滤。缺陷：

- **多**：已最小化窗口照样返回（缩略图是缓存），列出一堆点不进去的幽灵条目
- **少**：UWP / 硬件保护窗口拿不到缩略图，开着却不出现

**移植版修复**（`desktop-windows.mjs`）：先用 Win32 枚举真实顶层窗口，再与 capturer 结果合并。

```csharp
EnumWindows + 五项检查：
  GetWindowTextLength > 0        滤掉无标题
  IsWindowVisible                滤掉已销毁/隐藏
  !WS_EX_TOOLWINDOW              滤掉工具条
  GetWindow(GW_OWNER) == 0       只留顶层
  IsIconic                       → 不滤掉，返回 minimized 标记
```

返回 `Map<hwnd, {title, minimized}>`，然后：
- 白名单外 → 丢弃
- 白名单内但 capturer 无缩略图 → **保留**，缩略图留空
- 结果排序：正常窗口在前，最小化的在后

**验证结果**（实测）：12 个真实窗口全部列出，`minimized` 标记正确，Chrome（最小化）也在列表里。

**⚠ 未完成**：前端还没渲染 `minimized` 标记。

### 3.5 PowerShell 脚本的转义陷阱

`desktop-windows.mjs` 里生成 PowerShell 脚本时有**三层转义**：
JS 模板字符串 → PowerShell here-string → C# 源码。

**用 `\t` / `\r` / `\n` 会被逐层吃掉导致 C# 编译失败**（实测报 `Add-Type : 无效字符`）。

解法：
1. 脚本**写进 `.ps1` 文件**再用 `powershell.exe -File` 执行（`-Command` 传 here-string 会被命令行解析破坏）
2. C# 里**不出现任何转义字符**，改用朴素分隔 `hwnd|min|title`

---

## 4. 当前实际状态

### 已验证可用的部分

| 项 | 证据 |
|---|---|
| 20 个工具注册，与原版逐一对应 | `scratch/compare-tools.mjs` 输出"我多出来的: 无 / 原版有我没有的: 无" |
| 工具不再出现在主对话 | 本会话工具列表里无 `desktop_*` |
| UIA 操作真实可用 | 用记事本实测：`snapshot` 拿到 27 个 ref → `set_value` 写入文本 → 截图确认 |
| 窗口枚举修复生效 | 实测 12 个真实窗口 + `minimized` 标记正确 |
| 20 个测试全过 | 含 `test-takeover-tools.mjs` / `test-takeover-e2e.mjs` / `test-takeover-args.mjs` |

### **未完成 / 未验证**

1. **完整闭环没走通**：用户在岛上点「开始接管」→ 下达指令 → 模型真实操作，这条链**从未成功跑完过**。
   - 最后一次尝试时用户输入被当成普通对话处理（`kind=chat`），根本没进接管分支
   - 原因：**没有先点「开始接管」按钮**，或没选目标窗口
2. **`armTakeoverTools()` 未验证**：`resolveAgent()` 返回的 `agent.ctx` 是否能拿到，
   只有真实触发接管时才知道。host 里已有诊断日志：
   ```
   [takeover-debug] agent 存在=? keys=? 有ctx=? 有tools=?
   ```
   去 `~\.dsh\island\helper.log` 搜 `[takeover]` 或 `[takeover-debug]`。
3. **前端未渲染 `minimized` 字段**：`desktop-windows.mjs` 已返回，`harness-deck.js` 还没用。
4. **Chrome 起不来的环境问题**：见下一节。

### 如何进入接管（用户操作）

```
展开岛 → 点「开始接管」（按钮变「停止接管」）→ 勾选目标窗口 → 输入指令
```

**必须先有目标窗口存在。** 接管不负责启动应用。

---

## 5. 已知环境问题（与本模块无关，但会挡住验证）

### 5.1 Chrome 无法从脚本启动

用户自己写的排查记录：`~/.dsh/profiles/desktop/chrome-launch-diagnosis.md`

两层原因：
- **A**：默认 profile 的 `lockfile` 被一个无窗口 Chrome 进程占着 → 新启动的 Chrome 把 URL 转发给它就退出，桌面什么都不出现
- **B**：DSH 沙箱内启动 Chrome，crashpad `OpenProcess` 被拒 → `crash server failed to launch, self-terminating`，退出码 `-36863`

**接管模块现在不提供 `launch` 工具**（对齐原版），所以不会触发 B。

### 5.2 agent-desktop 目录 ACL

`~/.agent-desktop` 曾被 Codex 沙箱用户组（`CodexSandboxUsers`）授予读权限，
agent-desktop 判定为「不受信任主体」拒绝运行：

```
PERM_DENIED: private file DACL grants an untrusted principal
```

**已修复**：备份后删目录重建。备份在 `backups\agent-desktop-acl-fix-20261129-141248\`。
若再次出现，同样处理即可。

---

## 6. 修改流程（必须遵守）

### 第一步：回原工程看

1. 在 `PORTING-MAP.md` 找原版对应文件
2. **完整读那段实现**，不是扫一眼。确认调用者、依赖、产出
3. 用 `compare-original.mjs` 对比，别靠记忆
4. 判定优先级：**原版能直接用 → import 原版** > 写适配器 > 自己写（必须在注释说明为什么）

### 第二步：改完确认加载

| 改动位置 | 生效方式 |
|---|---|
| `dsh-island/plugin/host/*` | **重启 DSH**（helper 重启无效） |
| `dsh-island/src/src/electron/*` | `node dsh-island/tools/reload.mjs helper` |
| `dsh-island/src/src/shared/*` | DSH + helper 都要 |

**用 mtime vs 进程启动时间确认真的加载了**——这是最高频的假故障来源。

### 第三步：写文件注意 LF

原版是 **LF**。用 `Set-Content` / `Out-File` / `>` 会转成 CRLF，
导致 `compare-original.mjs` 把整个文件判为「实质改动」掩盖真实差异。

```powershell
$c = [System.IO.File]::ReadAllText($p, [System.Text.UTF8Encoding]::new($false))
$c = $c -replace "`r`n", "`n"
[System.IO.File]::WriteAllText($p, $c, [System.Text.UTF8Encoding]::new($false))
```

### 第四步：验证方式

- 单元测试放 `scratch/test-*.mjs`
- **用 CDP 读真实 DOM/样式/截图，不要靠猜**
- **不要用模拟鼠标键盘验证 UI**
- 需要用户手工验证时，明确说清步骤和预期

---

## 7. 建议的下一步

按优先级：

1. **验证接管闭环**（最重要）
   - 先手动开一个记事本或浏览器窗口
   - 展开岛 → 点「开始接管」→ 勾选窗口 → 输入简单指令（如「在记事本里写 hello」）
   - 立刻读 `helper.log` 搜 `[takeover]`：
     - 有「已给 agent 挂载 desktop_* 工具」→ 成功
     - 有「拿不到 agent.ctx」→ 需要改 `armTakeoverTools()`，可能 `resolveAgent` 返回结构不对
     - 什么都没有 → 说明没进接管分支，检查 `message.takeover.active`

2. **前端渲染 `minimized` 标记**
   - `harness-deck.js` 的窗口卡片加一个「已最小化」角标
   - 最小化窗口选中时提示「接管时会自动恢复」

3. **解决 Chrome 环境问题**（见用户自己的诊断文档）

---

## 8. 参考文档

| 文档 | 内容 |
|---|---|
| `AGENTS.md` | 工作规则五条铁律 |
| `PORTING-MAP.md` | 原版↔移植对照表、实质改动登记、13 条易漏点 |
| `HANDOVER.md` | 项目整体交接报告（另一份） |
| `dsh-island/docs/移植完成度盘点.md` | 各模块完成状态 |
| `~\.dsh\profiles\desktop\chrome-launch-diagnosis.md` | 用户写的 Chrome 排查记录 |
| `C:\Gemini island\skills\island-takeover\SKILL.md` | 原版接管规范 |
| `C:\Gemini island\src\host\prompts\takeover-prompt.mjs` | 原版 20 个工具定义与提示词 |

---

## 9. 一句话总结

**接管模块的"零件"都做好了并且单独验证过（工具桥接、参数映射、窗口枚举、作用域隔离），
但"整机"从未成功发动过。你最该做的第一件事是在岛上完整走一遍，
读 `helper.log` 里那行 `[takeover]`，就知道卡在哪。**
