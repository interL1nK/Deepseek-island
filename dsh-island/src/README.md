# Deepseek Island

与 **Harness IDE** 深度捆绑的 Windows 桌面顶部「灵动岛」伴侣悬浮窗（v0.2.0）——**免 API Key 直连**，直接复用当前已登录的 Harness 账号能力。

## 核心特性

- **原生 Sidecar 深度绑定与分层毫秒级热重载**：
  - 由 Harness 原生 Sidecar 托管启动与生命周期联动（Host + Electron Helper + 32 字节随机 Token 鉴权 NDJSON + 双向看门狗）。
  - 支持三级热重载通道：`reload-ui`（~1ms 网页层无缓存热刷）、`restart-helper`（~288ms 仅重启 Electron Helper，保持宿主机在线免退避）、全量 `quit` 重拉。
- **极致性能瘦身（0 MB 显存 · Zero-Reflow 动画 · 近零空闲 CPU）**：
  - 默认禁用 Chromium GPU 硬件加速（`app.disableHardwareAcceleration()`），禁用模糊滤镜与动画态 CPU `drop-shadow` 重绘；形变壳与状态切换动画全部采用锁定基准宽高 + `transform: scale()` 合成层驱动，实现动画零回流；星尘 Canvas 休眠回收至 `0×0`（`0fps`）。
  - 隐藏态附属二级视窗 `45s` 自动销毁回收内存；Node/Electron 间采用抗 `ECONNRESET` 的安全 NDJSON 帧解析。
- **统一单一主会话 + 5 个模块化 Skills（含桌面真实接管）**：
  - 灵动岛的 **常规对话/读取分析（`island-chat`）**、**识屏助手（`island-screen-sense`）**、**时间规划备忘录（`island-planner`）** 与 **电脑接管（`island-takeover`）** 全部汇聚于同一个持久化 Harness 会话（`session.json`）。
  - **HARNESS 电脑接管**：支持实时桌面窗口采集与真实缩略图选择，通过延迟加载的 `dsh-island_agent-desktop`（无头 UIA 多窗后台操控）与 `dsh-island_agent-desktop-headed`（传统物理键鼠单窗锁定）原生 MCP 服务极速操控桌面。
- **拖拽双区感应 · 左翼「文件托盘」+ 右侧「读取思考」**：
  - 向灵动岛拖入文件时自动形变为左右双区：左侧入盘并展开左停靠 **文件托盘**，右侧直接交由 **Deepseek 读取思考**（经 `drop-stage.mjs` 安全暂存至已预授权的 `captures/drop-*`）。
- **双翼对称二级独立视窗**：
  - **文件托盘（`466 × [296..560]`）** 与 **时间规划备忘录（`466 × [296..656]`）** 共享对称停靠坐标、7 段昼夜光影与近临界阻尼物理弹簧。
- **极简主页、Deepseek / HARNESS 双模块分身与 4 秒通知胶囊**：
  - 点击中央品牌图标可在 **Deepseek 对话模式**（`432×378`）与 **Harness 接管模式**（`432×436`）间完成 750ms SVG 轮廓液态变形与底栏物理分裂/融合。

## 目录结构

```text
c:\Deepseek island/
├── .gitignore                        # 忽略 node_modules、captures/*.jpg/*.png 与 captures/drop-*
├── docs/
│   ├── FEATURE-MAP.md                # AI 功能索引地图（按功能精准定位 2~4 个小模块）
│   └── ARCHITECTURE.md               # 架构设计、进程拓扑、模块清单与 Electron 45 约束
├── sidecars/island/                  # Harness 原生 Sidecar 定义、预授权与启动入口
├── skills/                           # 模块化插件技能（dsh-island / island-chat / screen-sense / planner / takeover）
├── scripts/                          # check-all.mjs 全量语法校验 & sync-plugin.mjs 插件同步
├── src/
│   ├── shared/                       # 跨进程共享常量、drop-stage、偏好/会话/日程/文件托盘存储
│   ├── host/                         # Sidecar Host 后端（agentapi / session-hub / bridges / prompts/* / http / watchdog）
│   ├── electron/
│   │   ├── main.mjs                  # Electron UI Helper 主入口
│   │   ├── main/                     # 拆分职责（cursor-tracker / tray-shortcuts / control-actions / ipc-handlers）
│   │   ├── host-client.mjs           # 安全 NDJSON 客户端
│   │   ├── platform/                 # Windows 平台桥（win32-bridge.mjs、desktop-windows.mjs）
│   │   ├── preload/                  # Preload 隔离脚本（island.cjs / planner.cjs / shelf.cjs）
│   │   ├── windows/                  # 附属视窗管理（subpanel-window.mjs / planner-window.mjs / shelf-window.mjs）
│   │   └── renderer/
│   │       ├── shared/               # 跨视窗渲染共享模块（markdown.js / subpanel-motion.js）
│   │       ├── island/               # 主岛 HTML、7 份作用域 CSS、island.js 与 8 个功能 modules/*
│   │       ├── planner/              # 右翼时间规划备忘录（5 份 styles/* + planner.js + 2 个 modules/*）
│   │       └── shelf/                # 左翼文件托盘（shelf.html / shelf.css / shelf.js）
│   ├── sidecar-host.mjs              # Host 主入口
│   ├── launcher.mjs                  # 跨入口健康检查与拉起工具
│   ├── mcp-server.mjs                # Harness MCP Server
│   └── hook-reporter.mjs             # Harness Hooks 状态上报器
└── assets/, hooks.json, mcp_config.json, plugin.json
```

快速按功能定位代码请参阅 **[docs/FEATURE-MAP.md](file:///c:/Deepseek%20island/docs/FEATURE-MAP.md)**，详细设计理念与工程细节请参阅 **[docs/ARCHITECTURE.md](file:///c:/Deepseek%20island/docs/ARCHITECTURE.md)**。

## 常用命令（Windows PowerShell）

```powershell
# 全量 JS/MJS/CJS 语法与模块完整性检查
npm.cmd run check

# 同步插件清单 / MCP / Sidecar / Hooks / Skills / 文档到全局插件目录
npm.cmd run sync-plugin

# 独立启动（或无感接管）Sidecar Host
npm.cmd start
```
