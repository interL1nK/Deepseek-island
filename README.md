# DeepSeek Island

> 在 DeepSeek Harness 里，长出一座灵动岛。

一个跑在 Windows 上的 **DSH 插件 + Electron 悬浮窗**。点一下屏幕顶部，它展开成一座能对话、
能看屏幕、能替你操作电脑的小岛；再点一下，缩回一颗鲸鱼。

移植自 `Gemini island`，**逐像素照搬**——构图、颜色、缓动曲线、每一帧动画，
包括 42 KB 的品牌形变路径插值，一行逻辑都没重新设计。

---

## 它能做什么

| | |
|---|---|
| 💬 **快捷对话** | 顶部呼出，消息直接进 DSH 会话，模型回复以打字机效果逐字落进聊天流 |
| 🎨 **品牌形变** | 单条 SVG 鲸鱼路径做形状/颜色双插值，随对话状态呼吸、游动、变色 |
| 📅 **日程岛** | 独立窗口的日程面板，模型可读写，带进度环与周视图 |
| 👁️ **识屏** | 截当前屏 → 自动隐岛避免穿帮 → 图片作为 attachment 送进模型 |
| 🖱️ **桌面接管** | 模型拿到窗口枚举、点击、输入、滚动等工具，可以代你操作电脑 |
| 🧲 **拖拽货架** | 把文件拖到岛边缘暂存，再拖进输入框 |

---

## 架构

```
DSH 插件层 (plugin/host/*)     ← 宿主桥接、控制 socket、工具注册
        ↕ 本机 socket (NDJSON)
Electron 主进程 (src/main.mjs)  ← 窗口管理、Win32 桥、光标追踪
        ↕ IPC
渲染层 (renderer/island)        ← 岛 UI、动画、样式
```

三层各自独立启停：

| 改动位置 | 生效方式 |
|---|---|
| `plugin/host/*` | **重启 DSH**（重启 helper 无效） |
| `src/src/electron/*` | `node tools/reload.mjs helper` |
| `src/src/shared/*` | 两侧都要重启 |

**没有 MCP。** 原版通过 `call_mcp_tool` 走 MCP server，DSH 没有 MCP 客户端，
所以工具全部改为 DSH 原生注册（`ctx.tools`），桌面操作直接调用 `agent-desktop` 二进制。

---

## 快速开始

仓库只含源码。`runtime/` 与 `vendor/` 在打包时生成，已被 `.gitignore` 排除。

```bash
git clone <本仓库>
cd dsh-island

node tools/bundle-electron.mjs   # 拉取 Electron 44 → runtime/  (365 MB → 267 MB)
node tools/bundle-vendor.mjs     # 内嵌识屏插件 + agent-desktop → vendor/
node tools/package-installer.mjs # 产出 Inno Setup 安装包
```

前置依赖：

- Windows 10 / 11 (x64)
- [DeepSeek Harness](https://github.com/deepseek-ai) 已安装并运行
- Node.js 20+
- 打包需要 Inno Setup 6

开发模式（不打包，直接接线）：

1. 把 `dsh-island\` 联接进 profile：

   ```powershell
   New-Item -ItemType Junction `
     -Path "$env:USERPROFILE\.dsh\profiles\desktop\node_modules\dsh-island" `
     -Target "$PWD\dsh-island"
   ```

2. 在 `~\.dsh\profiles\desktop\package.json` 的 `dsh.bundles` 里加 `dsh-island`
3. 重启 DSH

---

## 环境

| 项 | 值 |
|---|---|
| 平台 | Windows 11 (26100)，DPR 1.5 |
| Electron | 44.0.0（MIT，随附二次分发需保留 LICENSE） |
| DSH profile | `desktop` |
| 日程数据 | `~\.dsh\plugin_data\dsh-island\planner.json` |
| Helper 日志 | `~\.dsh\island\helper.log` |
| 识屏依赖 | `dsh-vision-router` 3.5.0 |

---

## 目录

```
dsh-island/
├─ package.json          插件清单（dsh.bundle.patch）
├─ cordis.patch.yml      DSH 配置行
├─ icon.svg              插件图标（DeepSeek 鲸鱼）
├─ locale/{zh,en}.json   插件元信息
├─ plugin/               ← DSH Host 层
│   ├─ index.js
│   └─ host/*.mjs        桥接、控制 socket、工具注册
├─ src/                  ← 应用源码
│   └─ src/
│       ├─ shared/       两侧共用常量与存储
│       ├─ host/         原版 host 模块（planner-bridge 等直接复用）
│       └─ electron/
│           ├─ main.mjs  helper 入口
│           ├─ main/     IPC、光标追踪、托盘
│           ├─ windows/  岛 / 日程 / 货架 / 子面板
│           ├─ renderer/ 渲染层（island / planner / shelf）
│           └─ platform/ Win32 桥、截屏、窗口缩略图
├─ tools/                打包、重载、与原版对比
├─ installer/            Inno Setup 脚本 + 中文语言包
└─ docs/                 架构、性能、完成度报告
```

---

## 文档

| 文档 | 内容 |
|---|---|
| [`PORTING-MAP.md`](PORTING-MAP.md) | 每个功能对应原版哪个文件，实质改动登记 |
| [`HANDOVER.md`](HANDOVER.md) | 整体交接说明，含踩过的坑 |
| [`HANDOVER-接管模块.md`](HANDOVER-接管模块.md) | 桌面接管专项 |
| [`DISTRIBUTION-ROUTES.md`](DISTRIBUTION-ROUTES.md) | 打包与分发方式 |
| [`AGENTS.md`](AGENTS.md) | 本工程的五条工作铁律（改代码前必读） |
| [`dsh-vision-router-技术实现报告.md`](dsh-vision-router-技术实现报告.md) | 识屏插件依赖分析 |

---

## 开发约定

这个工程是 1:1 移植，**不是重写**。改任何东西之前：

1. 在 `PORTING-MAP.md` 找到原版对应文件
2. 完整读那一段实现，不是扫一眼
3. 用 `node tools/compare-original.mjs <路径>` 逐字节对比
4. 优先级：能 `import` 原版就 import → 只差环境就写适配器 → 实在不行才自己写，并在注释里写明原因

详见 [`AGENTS.md`](AGENTS.md)。

---

## 许可

待定。Electron 44 运行时为 MIT；`agent-desktop` 与 `dsh-vision-router` 的许可需在分发前逐一确认。
