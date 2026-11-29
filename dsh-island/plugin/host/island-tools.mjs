/**
 * @layer Host 工具（对模型暴露「控制灵动岛」的能力）
 * @porting 对应原工程 `src/mcp-server.mjs` 暴露的四个 MCP 工具。
 *
 * 原版走的是「独立 MCP 进程 → HTTP 桥(47891) → sidecar-host」三段链路。
 * 移植版没有 HTTP 桥，也不需要再起一个进程：DSH 的插件本身就能注册工具，
 * 直接把同样的四个能力注册进 `ctx.tools`，由 Host 经控制通道发给 Helper。
 *
 * 工具名、参数语义、枚举值全部与原版保持一致，便于沿用原有的使用习惯。
 */
import { appendFileSync } from 'node:fs';
import path from 'node:path';

import { dataDir } from './paths.mjs';

/** 状态枚举，与原版 `island_set_status` 一致。 */
const STATUS_ENUM = ['idle', 'thinking', 'tool', 'success', 'error'];

/** 控制动作枚举，与 Helper 的 `handleControlAction` 支持范围一致。 */
const CONTROL_ENUM = [
  'expand',
  'collapse',
  'toggle',
  'show',
  'hide',
  'pin',
  'unpin',
  'pulse',
  'summon',
  'screen-sense',
  'open-planner',
];

/** 通知类型枚举。 */
const NOTIFY_ENUM = ['info', 'success', 'warning', 'error'];

/**
 * 把一轮工具调用写进 helper.log，便于事后排查「谁在什么时候动了岛」。
 * @param {string} message
 */
function log(message) {
  try {
    appendFileSync(path.join(dataDir(), 'helper.log'), `${new Date().toISOString()} [tool] ${message}\n`);
  } catch {
    /* 日志失败不影响工具本身 */
  }
}

/**
 * 构造一个「输出固定为一个 JSON 对象」的工具定义。
 *
 * 不引入 `@deepseek-ai/dsh-tools` 的 `defineTool`：
 * 它只做两件事——把 author-schema 编译成标准 JSON Schema、给 execute 包一层参数校验——
 * 而 `ctx.tools.register()` 本身只要求 `{ name, description, parameters, output:{schema,render}, execute }`。
 * 手写标准 JSON Schema 可以避免依赖 DSH 内部包的模块解析。
 *
 * @param {object} spec
 * @param {string} spec.name
 * @param {string} spec.description
 * @param {object} spec.parameters - 标准 JSON Schema
 * @param {(args: object, exec: object) => Promise<object>} spec.execute
 * @returns {object}
 */
function makeTool({ name, description, parameters, execute }) {
  return {
    name,
    description,
    parameters,
    output: {
      schema: {
        type: 'object',
        properties: {
          ok: { type: 'boolean', description: 'Whether the operation succeeded.' },
          detail: { type: 'string', description: 'Human-readable outcome, or the failure reason.' },
        },
        required: ['ok'],
      },
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
    },
    async execute(args, exec) {
      try {
        return await execute(args ?? {}, exec);
      } catch (error) {
        const detail = String(error?.message ?? error);
        log(`${name} 失败: ${detail}`);
        return { ok: false, detail };
      }
    },
  };
}

/**
 * 向 DSH 注册四个灵动岛控制工具。
 *
 * @param {object} ctx - 插件上下文（需已 inject `tools`）
 * @param {object} host - `IslandHost` 实例
 * @returns {void}
 */
export function registerIslandTools(ctx, host) {
  const tools = ctx.get('tools');
  if (!tools || typeof tools.register !== 'function') {
    console.error('dsh-island: tools 服务不可用，跳过工具注册');
    return;
  }

  /** 当前控制通道是否可用（Helper 是否连上）。 */
  const connected = () => Boolean(host?.server?.connected?.());

  /**
   * 等 helper 连上，最多等 `timeoutMs`。
   *
   * 直接「没连上就报错」太脆：helper 从 spawn 到完成握手需要约 100–200ms，
   * 这段时间里模型恰好调工具（尤其刚重启完辅助进程）就会得到一个假失败。
   * 这里短暂轮询，连上就走，超时才真正报错。
   *
   * @param {number} [timeoutMs]
   * @returns {Promise<void>}
   */
  async function waitConnected(timeoutMs = 800) {
    if (connected()) return;
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 40));
      if (connected()) return;
    }
    throw new Error('灵动岛尚未连接（Helper 未就绪）');
  }

  /**
   * 统一的发送出口：把消息经控制通道交给 Helper。
   *
   * 注意：这里是**异步**的（要等连接），所有调用方都必须 await。
   */
  const send = async (message) => {
    await waitConnected();
    host.server.broadcast(message);
    return message;
  };

  // ---- 1. island_launch：检查岛是否在运行 ----
  ctx.tools.register(
    makeTool({
      name: 'island_launch',
      description:
        'Check whether the floating Dynamic Island is running. The island starts together with the plugin, so this reports its current state rather than launching a second copy.',
      parameters: { type: 'object', properties: {} },
      async execute() {
        const running = connected();
        const visible = host?.lastUiState?.visible;
        return {
          ok: true,
          detail: running
            ? `灵动岛正在运行${visible === undefined ? '' : visible ? '（窗口可见）' : '（窗口已隐藏）'}`
            : '灵动岛未连接：Helper 尚未就绪',
        };
      },
    }),
  );

  // ---- 2. island_notify：弹通知 ----
  ctx.tools.register(
    makeTool({
      name: 'island_notify',
      description:
        'Pop a toast notification on the Dynamic Island at the top-center of the screen.',
      parameters: {
        type: 'object',
        properties: {
          title: { type: 'string', description: 'Short notification title.' },
          message: { type: 'string', description: 'Concise subtitle shown inside the pill.' },
          type: {
            type: 'string',
            enum: NOTIFY_ENUM,
            description: 'Visual accent style.',
          },
          durationMs: {
            type: 'number',
            description: 'Auto-retract duration in milliseconds. Defaults to 4000.',
          },
        },
        required: ['title', 'message'],
      },
      async execute(args) {
        const payload = {
          title: String(args.title ?? ''),
          message: String(args.message ?? ''),
          type: NOTIFY_ENUM.includes(args.type) ? args.type : 'info',
          durationMs: Number.isFinite(args.durationMs) ? args.durationMs : 4000,
        };
        await send({ type: 'notify', payload });
        log(`island_notify ${payload.title}`);
        return { ok: true, detail: `已弹出通知：${payload.title}` };
      },
    }),
  );

  // ---- 3. island_set_status：设置胶囊状态 ----
  ctx.tools.register(
    makeTool({
      name: 'island_set_status',
      description:
        'Update the live activity status shown on the Dynamic Island compact pill and expanded header.',
      parameters: {
        type: 'object',
        properties: {
          status: {
            type: 'string',
            enum: STATUS_ENUM,
            description: 'Current activity state.',
          },
          label: { type: 'string', description: 'Short label shown in the compact pill.' },
          detail: { type: 'string', description: 'Subtitle shown in the expanded header.' },
          toolName: {
            type: 'string',
            description: 'Optional active tool name when status is "tool".',
          },
        },
        required: ['status'],
      },
      async execute(args) {
        const status = STATUS_ENUM.includes(args.status) ? args.status : 'idle';
        const payload = { status };
        if (args.label !== undefined) payload.label = String(args.label);
        if (args.detail !== undefined) payload.detail = String(args.detail);
        if (args.toolName !== undefined) payload.toolName = String(args.toolName);
        await send({ type: 'status', payload });
        log(`island_set_status ${status}`);
        return { ok: true, detail: `状态已更新为 ${status}` };
      },
    }),
  );

  // ---- 4. island_control：控制显示/展开/固定 ----
  ctx.tools.register(
    makeTool({
      name: 'island_control',
      description:
        'Control the Dynamic Island window: visibility, expansion, pin state, or trigger its actions.',
      parameters: {
        type: 'object',
        properties: {
          action: {
            type: 'string',
            enum: CONTROL_ENUM,
            description: 'Control action to send to the floating island.',
          },
        },
        required: ['action'],
      },
      async execute(args) {
        const action = String(args.action ?? '');
        if (!CONTROL_ENUM.includes(action)) {
          return { ok: false, detail: `不支持的动作：${action}` };
        }
        await send({ type: 'control', payload: { action } });
        log(`island_control ${action}`);
        return { ok: true, detail: `已执行动作：${action}` };
      },
    }),
  );
}
