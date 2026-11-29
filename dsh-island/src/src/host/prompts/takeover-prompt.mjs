/**
 * 电脑接管（HARNESS Takeover）极速内联提示词构造器与 MCP 工具动作中文标签映射表。
 * 免去首轮 read_file SKILL.md 耗时，并明确强制通过 call_mcp_tool 直连官方无头/物理 MCP 服务。
 */
export const TAKEOVER_TOOL_LABELS = Object.freeze({
  desktop_find: '定位目标控件',
  desktop_snapshot: '扫描窗口结构',
  desktop_click: '无障碍点击',
  desktop_double_click: '双击目标',
  desktop_right_click: '右键点击',
  desktop_mouse_click: '鼠标坐标点击',
  desktop_mouse_move: '移动光标',
  desktop_mouse_wheel: '滚轮滚动',
  desktop_drag: '鼠标拖拽',
  desktop_set_value: '无焦点写入内容',
  desktop_type: '键盘输入',
  desktop_press: '发送快捷键',
  desktop_batch: '批量执行动作',
  desktop_focus_window: '激活锁定窗口',
  desktop_restore: '恢复窗口显示',
  desktop_list_windows: '枚举桌面窗口',
  desktop_screenshot: '兜底截屏识别',
  desktop_get: '读取控件状态',
  desktop_clipboard_set: '写入剪贴板',
  desktop_clipboard_get: '读取剪贴板',
});

/**
 * 将 `agent-desktop` MCP 工具名映射为简洁中文状态标签。
 * @param {string} toolName
 */
export function formatTakeoverToolLabel(toolName) {
  return TAKEOVER_TOOL_LABELS[toolName] || `执行 ${toolName}`;
}

/**
 * 构造「电脑接管」极速内联提示词，严禁默认截屏读图，要求直接通过 `call_mcp_tool` 并行/批处理操控目标窗口。
 * @param {{ text: string, takeover?: { scheme?: string, targets?: Array<object> } }} params
 */
export function buildTakeoverPrompt({ text, takeover }) {
  const isMouse = takeover?.scheme === 'mouse';
  const targets = Array.isArray(takeover?.targets) ? takeover.targets : [];
  const serverName = isMouse ? 'dsh-island_agent-desktop-headed' : 'dsh-island_agent-desktop';
  const schemeLabel = isMouse
    ? `鼠标接管（单窗物理键鼠）：ServerName="${serverName}"`
    : `无障碍接管（后台多窗 UIA 零抢焦点）：ServerName="${serverName}"`;

  const targetLines =
    targets.length > 0
      ? targets.map((t, i) => {
          const winId = t?.hwnd ? `w-${t.hwnd}` : String(t?.id || '').startsWith('w-') ? t.id : '';
          const idTag = winId ? ` [window_id="${winId}"]` : '';
          return `  ${i + 1}. ${t?.title || t?.shortName || t?.id || '未命名窗口'}${idTag}`;
        })
      : ['  （未指定窗口，先调 desktop_list_windows {} 获取）'];

  return [
    '[Skill:island-takeover · 极速直连模式] 目标 ≤3 轮完成，严禁调用 run_command("agent-desktop.cmd")。',
    `方案：${schemeLabel}`,
    '选定目标窗口：',
    ...targetLines,
    '极速执行铁律：',
    '1. 全部桌面操作通过 call_mcp_tool(ServerName, ToolName, Arguments) 执行；无需再 read_file 读取 SKILL.md。',
    '2. 默认禁止 desktop_screenshot（截屏+读图极慢且易 DPI 偏位）：一律先用 desktop_find({ window_id, text/name/role, limit: 5 }) 或浅层 desktop_snapshot({ window_id, interactive_only: true, compact: true, max_depth: 6, include_bounds: true }) 直接取 ref_id 与绝对屏幕坐标 bounds；仅在 UIA 返回 0 匹配（纯自绘/游戏画面）时才截屏，点击后禁止例行截屏复验。',
    '3. 有 ref_id 优先用 desktop_click / desktop_double_click / desktop_set_value；若 ref_id=null，直接用 bounds 中心坐标 xy="${Math.round(x+width/2)},${Math.round(y+height/2)}" 调 desktop_mouse_click。',
    `4. ${isMouse ? '首轮请并行调用 desktop_focus_window + desktop_find/snapshot；' : '勿随意 focus 抢焦点；'}连续确定性动作合并用 desktop_batch({ commands_json, stop_on_error: true })；动作已返回 succeeded/delivered_verified 直接结束并中文简短汇报，禁做冗余复验。`,
    `用户指令：${text}`,
  ].join('\n');
}
