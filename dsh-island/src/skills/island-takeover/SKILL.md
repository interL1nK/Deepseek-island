---
name: island-takeover
description: 灵动岛「电脑接管」极速执行规范——通过 call_mcp_tool 调用 dsh-island_agent-desktop（无头 UIA 多窗）或 dsh-island_agent-desktop-headed（物理键鼠单窗），默认零截屏直定位、首轮并行、多步合批，追求 ≤3 轮完成。
---

# Deepseek Island · 极速电脑接管 (`island-takeover`)

## 一、核心提速铁律（目标：2～3 轮内完成，绝不拖泥带水）
1. **默认禁止 `desktop_screenshot`**（哪怕在 `mouse` 模式下也一样！每次截屏都要落盘再 `read_file` 耗掉 +10s，且高 DPI 像素易偏）：
   - **一律先用 `desktop_find`**（按 `text`/`name`/`role`、`limit: 5` 或 `first: true`）或**浅层 `desktop_snapshot`**（`interactive_only: true, compact: true, max_depth: 6, include_bounds: true`）直接拿 `ref_id` 与绝对屏幕坐标 `bounds`。
   - **仅当 UIA 返回 0 匹配**（纯自绘 Canvas / 游戏 / 老旧无控件窗口）时才退回 `desktop_screenshot`；点击后**绝不例行截屏**！
2. **有 `ref_id` 直接点/写；无 `ref_id` 用 `bounds` 中心坐标直击**：
   - 有 `ref_id` 时优先 `desktop_click` / `desktop_double_click` / `desktop_set_value`（单步闭环）。
   - 若 `desktop_find` 命中但 `ref_id` 为 `null`（例如文字标签/卡片子节点），直接用其绝对 `bounds { x, y, width, height }` 算出中心点 `xy = "${Math.round(x + width/2)},${Math.round(y + height/2)}"` 调用 `desktop_mouse_click`（必要时可对曲目/文件直接 `count: 2` 双击触发）。
3. **首轮并行 + 多步 `desktop_batch` 合并**：
   - `mouse` 模式首轮**并行调用** `desktop_focus_window` + `desktop_find`（或 `desktop_snapshot`）。
   - 连续可预期动作（如聚焦 → 快捷键 → 等待 → 点击）优先合并到一次 `desktop_batch({ commands_json, stop_on_error: true })` 中连续执行，减少 LLM 往返轮次。
   - 若动作返回值已显示 `delivered_verified` 或确定性点击/快捷键已 `succeeded`，**直接汇报结果，不额外多跑一轮复验**；确实需要确认状态变更时，只用轻量 `desktop_find` / `desktop_get` 复验。

## 二、MCP Server 与常用工具速查（必须用 `call_mcp_tool`，严禁 `run_command`）
- **无障碍后台多窗（`uia`）** → `ServerName: "dsh-island_agent-desktop"`
  - `desktop_find`: `{ window_id, text?, name?, role?, limit: 5 }`
  - `desktop_snapshot`: `{ window_id, interactive_only: true, compact: true, max_depth: 6, include_bounds: true }`
  - `desktop_click`: `{ ref_id }` / `desktop_set_value`: `{ ref_id, value }` / `desktop_restore`: `{ window_id }`
  - `desktop_batch`: `{ commands_json: "[{\"command\":...,\"args\":{...}}]", stop_on_error: true }`
- **物理键鼠单窗锁定（`mouse`）** → `ServerName: "dsh-island_agent-desktop-headed"`
  - `desktop_focus_window`: `{ window_id }`
  - `desktop_mouse_click`: `{ xy: "x,y", button: "left", count: 1 }`
  - `desktop_double_click`: `{ ref_id }` / `desktop_type`: `{ ref_id, text }` / `desktop_press`: `{ combo, window_id }`
  - `desktop_clipboard_set`: `{ text }` / `desktop_screenshot`: `{ window_id }`（仅无 UIA 兜底）

## 三、安全与汇报
- 仅操作指定 `window_id` 窗口；禁发 `alt+f4` / `win+l` / `win+d`；破坏性/外发/支付操作前先确认；中文极简汇报结果。
