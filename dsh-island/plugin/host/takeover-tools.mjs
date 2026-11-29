/**
 * @layer Host · 桌面接管工具桥
 * @porting 对应原版「电脑接管」通过 MCP 暴露的 `desktop_*` 工具族。
 *
 * 原版链路：模型 → `call_mcp_tool(ServerName, ToolName, Arguments)` → MCP server → agent-desktop
 * 移植链路：模型 → DSH 原生工具 `desktop_*` → 本模块 → agent-desktop CLI
 *
 * 为什么不再走 MCP：DSH 没有 MCP 客户端，`call_mcp_tool` 不存在。
 * 工具名、入参语义、返回结构全部与原版 `TAKEOVER_TOOL_LABELS` 保持一致，
 * 因此原版的接管提示词（`buildTakeoverPrompt`）可以原样使用。
 *
 * 两套方案：
 *   - `uia`（默认）：无障碍语义操作，不抢焦点，后台多窗
 *   - `mouse`：物理键鼠，单窗，需要 `--headed`
 * 方案的差别只体现在两点：1) 是否加 `--headed`；2) 鼠标类命令是否可用。
 */
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

/** agent-desktop 可执行文件路径（Windows）。 */
const AGENT_DESKTOP_EXE = path.join(
  process.env.APPDATA ?? '',
  'npm',
  'node_modules',
  'agent-desktop',
  'bin',
  'agent-desktop-win32-x64.exe',
);

/** 单条命令的超时上限（毫秒）。snapshot 在复杂窗口上可能较慢。 */
const DEFAULT_TIMEOUT_MS = 25_000;

/**
 * 工具名 → CLI 子命令与参数映射。
 *
 * `toArgs` 把模型给的对象参数翻译成 CLI 的 argv。
 * 只翻译原版提示词里实际用到的字段，避免把任意键透传给 CLI 造成 `INVALID_ARGS`。
 *
 * @type {Record<string, { cmd: string, headed?: boolean, toArgs?: (a: object) => string[] }>}
 */
const TOOL_SPECS = {
  // ---- 观测 ----
  desktop_snapshot: {
    cmd: 'snapshot',
    toArgs: (a) => [
      ...kv('--window-id', a.window_id),
      ...kv('--app', a.app),
      ...bool('--interactive-only', a.interactive_only),
      ...bool('--compact', a.compact),
      ...kv('--max-depth', a.max_depth),
      ...bool('--include-bounds', a.include_bounds),
      ...bool('--skeleton', a.skeleton),
      ...kv('--root', a.root),
      ...kv('--surface', a.surface),
      ...kv('--timeout-ms', a.timeout_ms),
    ],
  },
  desktop_find: {
    cmd: 'find',
    toArgs: (a) => [
      ...kv('--window-id', a.window_id),
      ...kv('--app', a.app),
      ...kv('--role', a.role),
      ...kv('--name', a.name),
      ...kv('--text', a.text),
      ...kv('--value', a.value),
      ...kv('--description', a.description),
      ...kv('--native-id', a.native_id),
      ...bool('--exact', a.exact),
      ...kv('--limit', a.limit),
    ],
  },
  desktop_list_windows: {
    cmd: 'list-windows',
    toArgs: (a) => [...kv('--app', a.app), ...kv('--timeout-ms', a.timeout_ms)],
  },
  desktop_get: {
    cmd: 'get',
    toArgs: (a) => [String(a.ref_id ?? ''), ...kv('--property', a.property)],
  },
  desktop_screenshot: {
    cmd: 'screenshot',
    toArgs: (a) => [...kv('--window-id', a.window_id), ...kv('--app', a.app), ...kv('--screen', a.screen)],
  },

  // ---- 语义操作（UIA，不抢焦点）----
  // 注意：agent-desktop 的操作类命令把 REF / VALUE 当**位置参数**传
  // （`click <REF>`、`type <REF> [TEXT]`、`press <COMBO>`），
  // 不是 `--ref` / `--window-id`。这里必须用位置参数，否则报 INVALID_ARGS。
  desktop_click: {
    cmd: 'click',
    toArgs: (a) => [String(a.ref_id ?? ''), ...kv('--timeout-ms', a.timeout_ms)],
  },
  desktop_double_click: {
    cmd: 'double-click',
    headed: true,
    toArgs: (a) => [String(a.ref_id ?? '')],
  },
  desktop_right_click: {
    cmd: 'right-click',
    toArgs: (a) => [String(a.ref_id ?? '')],
  },
  desktop_set_value: {
    cmd: 'set-value',
    toArgs: (a) => [String(a.ref_id ?? ''), String(a.value ?? '')],
  },
  desktop_type: {
    cmd: 'type',
    toArgs: (a) => [String(a.ref_id ?? ''), String(a.text ?? ''), ...kv('--interval-ms', a.interval_ms)],
  },
  desktop_press: {
    cmd: 'press',
    toArgs: (a) => [String(a.key ?? ''), ...kv('--app', a.app), ...kv('--window-id', a.window_id)],
  },

  // ---- 窗口 ----
  desktop_focus_window: {
    cmd: 'focus-window',
    toArgs: (a) => [...kv('--window-id', a.window_id), ...kv('--app', a.app), ...kv('--title', a.title)],
  },
  desktop_restore: {
    cmd: 'restore',
    toArgs: (a) => [...kv('--window-id', a.window_id), ...kv('--app', a.app)],
  },
  // 注意：这里**刻意不提供** desktop_launch / desktop_close_app。
  //
  // 原版 `TAKEOVER_TOOL_LABELS` 的 20 个工具里没有这两个，
  // 所以原版模型不会尝试「从接管里启动应用」——它只操作**已经存在的窗口**
  // （`desktop_list_windows` → `desktop_focus_window`）。
  //
  // 移植版一度提供了 launch，结果模型看到「打开 Chrome」就去调它，
  // 而 launch 在沙箱内 spawn，Chrome 的 crashpad 被拒后自终止，
  // 表现为「点了没反应」。去掉之后模型只能按原版的路径走。

  // ---- 鼠标（仅 mouse 方案）----
  desktop_mouse_click: {
    cmd: 'mouse-click',
    headed: true,
    toArgs: (a) => [...kv('--xy', a.xy), ...kv('--count', a.count), ...kv('--button', a.button)],
  },
  desktop_mouse_move: {
    cmd: 'mouse-move',
    headed: true,
    toArgs: (a) => [...kv('--xy', a.xy)],
  },
  desktop_mouse_wheel: {
    cmd: 'mouse-wheel',
    headed: true,
    toArgs: (a) => [...kv('--xy', a.xy), ...kv('--direction', a.direction), ...kv('--amount', a.amount)],
  },
  desktop_drag: {
    cmd: 'drag',
    headed: true,
    toArgs: (a) => [...kv('--from', a.from), ...kv('--to', a.to)],
  },

  // ---- 剪贴板 ----
  desktop_clipboard_set: {
    cmd: 'clipboard-set',
    toArgs: (a) => [...kv('--text', a.text)],
  },
  desktop_clipboard_get: { cmd: 'clipboard-get', toArgs: () => [] },

  // ---- 批量 ----
  desktop_batch: {
    cmd: 'batch',
    toArgs: (a) => [
      ...kv('--commands-json', a.commands_json),
      ...bool('--stop-on-error', a.stop_on_error),
      ...kv('--timeout-ms', a.timeout_ms),
    ],
  },

  // ---- 环境 ----
  desktop_wait: {
    cmd: 'wait',
    toArgs: (a) => [...kv('--ms', a.ms), ...kv('--window-id', a.window_id), ...kv('--text', a.text)],
  },
};

/**
 * 拼一个 `--flag value`；值为空则整段省略。
 * @param {string} flag
 * @param {unknown} value
 * @returns {string[]}
 */
function kv(flag, value) {
  if (value === undefined || value === null || value === '') return [];
  return [flag, String(value)];
}

/**
 * 布尔开关：true 才带 flag。
 * @param {string} flag
 * @param {unknown} value
 * @returns {string[]}
 */
function bool(flag, value) {
  return value === true ? [flag] : [];
}

/**
 * 执行一次 agent-desktop CLI 调用。
 *
 * CLI 失败时也会往 stdout 打合法 JSON（`{ok:false, error:{...}}`），
 * 所以这里把 stdout 优先当 JSON 解析，而不是看退出码。
 *
 * @param {string[]} args
 * @param {number} [timeoutMs]
 * @returns {Promise<object>}
 */
function runCli(args, timeoutMs = DEFAULT_TIMEOUT_MS) {
  return new Promise((resolve) => {
    execFile(
      AGENT_DESKTOP_EXE,
      args,
      { encoding: 'utf8', timeout: timeoutMs, maxBuffer: 32 * 1024 * 1024, windowsHide: true },
      (error, stdout, stderr) => {
        const text = String(stdout ?? '').trim();
        if (text) {
          try {
            resolve(JSON.parse(text));
            return;
          } catch {
            /* 不是 JSON，继续往下兜底 */
          }
        }
        resolve({
          ok: false,
          error: {
            code: error?.killed ? 'TIMEOUT' : 'CLI_ERROR',
            message: String(stderr || error?.message || 'agent-desktop 没有返回可解析的结果').slice(0, 800),
          },
        });
      },
    );
  });
}

/**
 * 把任意 JSON 值安全序列化。
 *
 * agent-desktop 的 data 形状不统一，个别字段可能是 BigInt 或带循环引用；
 * 序列化失败时退化成字符串，不能让整个工具调用挂掉。
 *
 * @param {unknown} value
 * @returns {string}
 */
function safeJson(value) {
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

/**
 * 检查 agent-desktop 是否可用，返回状态与原因。
 * @returns {Promise<{ ok: boolean, detail: string }>}
 */
export async function probeAgentDesktop() {
  if (!fs.existsSync(AGENT_DESKTOP_EXE)) {
    return { ok: false, detail: `未安装 agent-desktop：${AGENT_DESKTOP_EXE} 不存在` };
  }
  const res = await runCli(['status'], 10_000);
  if (res?.ok) {
    const perms = res.data?.permissions ?? {};
    const accessibility = perms.accessibility?.state ?? 'unknown';
    if (accessibility !== 'granted') {
      return { ok: false, detail: `辅助功能权限未授予（当前 ${accessibility}）` };
    }
    return { ok: true, detail: `agent-desktop ${res.data?.version ?? ''} 就绪` };
  }
  return { ok: false, detail: res?.error?.message ?? 'agent-desktop 状态检查失败' };
}

/**
 * 构造一个 `desktop_*` 工具的定义。
 *
 * 与 `island-tools.mjs` 同样手写 JSON Schema，不依赖 `@deepseek-ai/dsh-tools`，
 * 避免解析不到 DSH 内部包。
 *
 * **scheme 必须实时求值**：用户可能在接管进行中切换「无障碍 / 鼠标」方案，
 * 而工具只在注册时创建一次。如果把 scheme 当参数传进来固化成闭包变量，
 * 切换后工具会一直用注册那一刻的旧值——鼠标类工具会永远报「当前是无障碍接管」。
 *
 * @param {string} toolName - 例如 `desktop_find`
 * @param {string} description
 * @param {object} parameters - 标准 JSON Schema
 * @param {() => string} schemeOf - **每次执行时调用**，返回当前 `uia` | `mouse`
 * @returns {object}
 */
function makeDesktopTool(toolName, description, parameters, schemeOf) {
  const spec = TOOL_SPECS[toolName];
  return {
    name: toolName,
    description,
    parameters,
    output: {
      schema: {
        type: 'object',
        properties: {
          ok: { type: 'boolean', description: 'Whether the desktop action succeeded.' },
          detail: { type: 'string', description: 'Result summary or failure reason.' },
          // 注意：这里必须是 string 而不是 object。
          // agent-desktop 各命令的 data 形状不统一（list-windows 是数组，
          // find 是 { matches }，snapshot 是 { tree, ... }），
          // 声明成 object 会让 DSH 的 schema 校验在返回数组时直接报
          // 「"value.data" must be an object」。统一序列化成 JSON 字符串最稳。
          data: { type: 'string', description: 'Raw agent-desktop payload as a JSON string when available.' },
        },
        required: ['ok'],
      },
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
    },
    async execute(args) {
      const input = args ?? {};
      // 每次执行重新读一次方案，保证切换后立即生效
      const scheme = typeof schemeOf === 'function' ? schemeOf() : 'uia';

      // 鼠标类工具只有 mouse 方案能真正执行（UIA 方案下 CLI 会拒），提前给出可读原因
      if (spec.headed && scheme !== 'mouse') {
        return {
          ok: false,
          detail: `${toolName} 需要物理鼠标操作，当前是无障碍接管（UIA）。请改用 desktop_click 走 ref_id/矩形中心，或切换到鼠标接管。`,
        };
      }

      const argv = [spec.cmd, ...(spec.toArgs ? spec.toArgs(input) : [])];
      // mouse 方案统一切到 --headed，让 CLI 走物理投递
      if (scheme === 'mouse') argv.push('--headed');

      const res = await runCli(argv, input.timeout_ms ?? DEFAULT_TIMEOUT_MS);
      if (res?.ok) {
        const payload = res.data;
        const summary = summarize(toolName, payload);
        // data 统一转成 JSON 字符串：各命令形状不一（数组 / {matches} / {tree}），
        // 声明成 object 会被 DSH 的 schema 校验拒掉。序列化后模型照样能读全。
        const packed = payload === undefined ? undefined : safeJson(payload);
        return { ok: true, detail: summary, ...(packed !== undefined ? { data: packed } : {}) };
      }
      return {
        ok: false,
        detail: `${res?.error?.code ?? 'ERROR'}: ${res?.error?.message ?? '未知错误'}`,
      };
    },
  };
}

/**
 * 把 CLI 返回转成一句人话，避免把整棵树塞进上下文。
 * @param {string} toolName
 * @param {any} data
 * @returns {string}
 */
function summarize(toolName, data) {
  if (!data) return '完成';
  if (toolName === 'desktop_list_windows' && Array.isArray(data)) {
    const named = data.filter((w) => w?.title).slice(0, 12);
    return `共 ${data.length} 个窗口：` + named.map((w) => `${w.title}(${w.id})`).join('；');
  }
  if (toolName === 'desktop_find') {
    const matches = data.matches ?? [];
    return `命中 ${matches.length} 个：` + matches.slice(0, 5).map((m) => `${m.name || m.role}(${m.ref_id})`).join('；');
  }
  if (toolName === 'desktop_snapshot') {
    return `窗口 ${data.window?.id ?? '?'} 结构已获取，ref ${data.ref_count ?? 0} 个`;
  }
  return '完成';
}

/**
 * 注册接管工具族。
 *
 * ## 作用域（重要）
 *
 * 这些工具**必须注册在 agent 作用域的 ctx 上**（`agent.ctx`），不能注册到插件全局 ctx：
 *
 *   - 全局注册时，主对话里也会出现 `desktop_*`，等于让普通对话能直接操作你的桌面，
 *     权限边界和原版不一致（原版这些能力只对原工程的接管车道开放）。
 *   - 接管任务跑在隔离车道（`isolated: true`），把工具挂到那个 agent 的 ctx 上，
 *     卸载/重开时随 agent 一起销毁，不会泄漏到别的会话。
 *
 * 调用方（`island-host.mjs`）在抓到接管 agent 后传它的 `agent.ctx` 过来。
 *
 * ## 工具集合按方案区分
 *
 *   - 共同部分：观测（snapshot/find/list_windows/get/screenshot）、语义操作、窗口管理、剪贴板、batch
 *   - 仅 mouse 方案：mouse_click / mouse_move / mouse_wheel / drag / double_click
 *
 * @param {object} ctx - **agent 作用域**的上下文（需已 inject `tools`），不是插件根 ctx
 * @param {{ getScheme: () => string }} host - 能读到当前接管方案
 * @returns {void}
 */
export function registerTakeoverTools(ctx, host) {
  if (typeof ctx.tools?.register !== 'function') {
    console.error('dsh-island: tools 服务不可用，跳过接管工具注册');
    return;
  }

  const schemeOf = () => (host?.getScheme?.() === 'mouse' ? 'mouse' : 'uia');

  /** ref_id 这类参数在所有操作里都出现，统一描述。 */
  const refProp = { type: 'string', description: 'Element ref_id from desktop_snapshot or desktop_find.' };
  const winProp = { type: 'string', description: 'Window id from desktop_list_windows (e.g. w-12345).' };

  const defs = [
    // ---- 观测 ----
    ['desktop_list_windows',
      'List visible desktop windows with their ids. Use this first to find the target window.',
      { type: 'object', properties: { app: { type: 'string', description: 'Filter by application name.' } } }],
    ['desktop_snapshot',
      'Capture the accessibility tree of a window as structured JSON with ref_id values. Prefer shallow snapshots (interactive_only + compact + max_depth) over screenshots.',
      { type: 'object', properties: {
        window_id: winProp,
        app: { type: 'string' },
        interactive_only: { type: 'boolean', description: 'Only include interactive elements.' },
        compact: { type: 'boolean', description: 'Collapse single-child unnamed nodes.' },
        max_depth: { type: 'number', description: 'Maximum tree depth. Default 10.' },
        include_bounds: { type: 'boolean', description: 'Include absolute screen bounds.' },
        skeleton: { type: 'boolean', description: 'Shallow overview with children_count.' },
        surface: { type: 'string', description: 'window | focused | menu | menubar | sheet | popover | alert | desktop | taskbar' },
      }, required: ['window_id'] }],
    ['desktop_find',
      'Search elements by role, name, value or text. Faster than a full snapshot when the target text is known.',
      { type: 'object', properties: {
        window_id: winProp,
        role: { type: 'string', description: 'Accessibility role: button, textfield, checkbox, document ...' },
        name: { type: 'string' }, text: { type: 'string' }, value: { type: 'string' },
        description: { type: 'string' }, native_id: { type: 'string' },
        exact: { type: 'boolean' }, limit: { type: 'number' },
      }, required: ['window_id'] }],
    ['desktop_get',
      'Read one element property (text, value, title, bounds, role, states).',
      { type: 'object', properties: { window_id: winProp, ref_id: refProp, property: { type: 'string' } }, required: ['window_id', 'ref_id'] }],
    ['desktop_screenshot',
      'Take a PNG screenshot of a window. Slow and DPI-sensitive: prefer snapshot/find first, only fall back to this when the accessibility tree returns nothing (custom-drawn UI).',
      { type: 'object', properties: { window_id: winProp, app: { type: 'string' }, screen: { type: 'number' } } }],

    // ---- 语义操作 ----
    ['desktop_click',
      'Click an element via the accessibility press action. Does not steal focus.',
      { type: 'object', properties: { window_id: winProp, ref_id: refProp }, required: ['window_id', 'ref_id'] }],
    ['desktop_set_value',
      'Set an element value directly without focus.',
      { type: 'object', properties: { window_id: winProp, ref_id: refProp, value: { type: 'string' } }, required: ['window_id', 'ref_id', 'value'] }],
    ['desktop_type',
      'Type text into a text target.',
      { type: 'object', properties: { window_id: winProp, ref_id: refProp, text: { type: 'string' }, interval_ms: { type: 'number' } }, required: ['text'] }],
    ['desktop_press',
      'Send a key combination: return, escape, ctrl+c, shift+tab ...',
      { type: 'object', properties: { window_id: winProp, app: { type: 'string' }, ref_id: refProp, key: { type: 'string' } }, required: ['key'] }],
    ['desktop_right_click',
      'Open a context menu on an element.',
      { type: 'object', properties: { window_id: winProp, ref_id: refProp }, required: ['window_id', 'ref_id'] }],

    // ---- 窗口 ----
    ['desktop_focus_window',
      'Bring a window to front and confirm OS focus.',
      { type: 'object', properties: { window_id: winProp, app: { type: 'string' }, title: { type: 'string' } }, required: ['window_id'] }],
    ['desktop_restore',
      'Restore a minimized or maximized window.',
      { type: 'object', properties: { window_id: winProp, app: { type: 'string' } }, required: ['window_id'] }],

    // ---- 鼠标（仅 mouse 方案）----
    ['desktop_double_click',
      'Physically double-click an element. Requires the mouse takeover scheme; otherwise use desktop_click.',
      { type: 'object', properties: { window_id: winProp, ref_id: refProp }, required: ['window_id', 'ref_id'] }],
    ['desktop_mouse_click',
      'Click absolute screen coordinates. Requires the mouse takeover scheme.',
      { type: 'object', properties: { xy: { type: 'string', description: 'x,y absolute screen coordinates.' }, count: { type: 'number' }, button: { type: 'string', description: 'left | right | middle' } }, required: ['xy'] }],
    ['desktop_mouse_move',
      'Move the cursor to absolute screen coordinates. Requires the mouse takeover scheme.',
      { type: 'object', properties: { xy: { type: 'string' } }, required: ['xy'] }],
    ['desktop_mouse_wheel',
      'Scroll the mouse wheel at absolute coordinates. Requires the mouse takeover scheme.',
      { type: 'object', properties: { xy: { type: 'string' }, direction: { type: 'string' }, amount: { type: 'number' } }, required: ['xy'] }],
    ['desktop_drag',
      'Drag from one point to another. Requires the mouse takeover scheme.',
      { type: 'object', properties: { from: { type: 'string' }, to: { type: 'string' } }, required: ['from', 'to'] }],

    // ---- 剪贴板 / 批量 / 环境 ----
    ['desktop_clipboard_set',
      'Write text to the clipboard.',
      { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] }],
    ['desktop_clipboard_get', 'Read clipboard contents.', { type: 'object', properties: {} }],
    ['desktop_batch',
      'Execute a bounded, sequential, non-atomic JSON command batch. Use for a run of deterministic actions.',
      { type: 'object', properties: { commands_json: { type: 'string', description: 'JSON array of commands.' }, stop_on_error: { type: 'boolean' } }, required: ['commands_json'] }],
  ];

  let registered = 0;
  for (const [name, description, parameters] of defs) {
    if (!TOOL_SPECS[name]) continue;
    try {
      // 传**函数**而不是值：用户可能在接管进行中切换方案，
      // 工具只在注册时创建一次，scheme 必须每次执行时重新读取。
      ctx.tools.register(makeDesktopTool(name, description, parameters, schemeOf));
      registered += 1;
    } catch (error) {
      console.error(`dsh-island: 注册 ${name} 失败: ${error?.message ?? error}`);
    }
  }
  console.log(`dsh-island: 已注册 ${registered} 个桌面接管工具`);
}
