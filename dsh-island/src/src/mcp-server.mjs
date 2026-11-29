/**
 * Deepseek Island Harness MCP Server。
 * 通过 stdio 向 Harness IDE 暴露 `island_launch`、`island_notify`、`island_set_status` 与 `island_control` 工具。
 */
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from '@modelcontextprotocol/sdk/types.js';
import { ensureIslandRunning, isIslandRunning, postIsland } from './launcher.mjs';

const server = new Server(
  {
    name: 'dsh-island',
    version: '1.0.0',
  },
  {
    capabilities: {
      tools: {},
    },
  }
);

server.setRequestHandler(ListToolsRequestSchema, async () => {
  return {
    tools: [
      {
        name: 'island_launch',
        description:
          'Launch or verify the Deepseek Island floating Dynamic Island window at the top-center of Windows.',
        inputSchema: {
          type: 'object',
          properties: {},
        },
      },
      {
        name: 'island_notify',
        description:
          'Pop out a Dynamic Island toast notification bubble at the top-center of the screen with spring physics.',
        inputSchema: {
          type: 'object',
          properties: {
            title: {
              type: 'string',
              description: 'Short notification title (e.g., "任务完成" or "Build Passed").',
            },
            message: {
              type: 'string',
              description: 'Concise subtitle message displayed inside the pill.',
            },
            type: {
              type: 'string',
              enum: ['info', 'success', 'warning', 'error'],
              description: 'Visual accent style of the notification.',
            },
            durationMs: {
              type: 'number',
              description: 'Auto-retract duration in milliseconds (default 4000).',
            },
          },
          required: ['title', 'message'],
        },
      },
      {
        name: 'island_set_status',
        description:
          'Update the live activity status shown on the Dynamic Island compact pill and expanded header.',
        inputSchema: {
          type: 'object',
          properties: {
            status: {
              type: 'string',
              enum: ['idle', 'thinking', 'tool', 'success', 'error'],
              description: 'Current agent activity state.',
            },
            label: {
              type: 'string',
              description: 'Short label shown in the compact pill.',
            },
            detail: {
              type: 'string',
              description: 'Subtitle shown in the expanded menu header.',
            },
            toolName: {
              type: 'string',
              description: 'Optional active tool name when status is "tool".',
            },
          },
          required: ['status'],
        },
      },
      {
        name: 'island_control',
        description:
          'Control the Dynamic Island window visibility, expansion state, or pin state.',
        inputSchema: {
          type: 'object',
          properties: {
            action: {
              type: 'string',
              enum: [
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
              ],
              description: 'Control action to send to the floating island.',
            },
          },
          required: ['action'],
        },
      },
    ],
  };
});

server.setRequestHandler(CallToolRequestSchema, async (request) => {
  const { name, arguments: args = {} } = request.params;

  try {
    if (name === 'island_launch') {
      const res = await ensureIslandRunning();
      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify({ ok: true, ...res }),
          },
        ],
      };
    }

    if (!(await isIslandRunning(250))) {
      await ensureIslandRunning();
    }

    if (name === 'island_notify') {
      const res = await postIsland('/notify', {
        title: args.title || 'Harness',
        message: args.message || '',
        type: args.type || 'info',
        durationMs: args.durationMs || 4000,
      });
      return {
        content: [{ type: 'text', text: JSON.stringify(res) }],
      };
    }

    if (name === 'island_set_status') {
      const res = await postIsland('/status', {
        status: args.status || 'idle',
        label: args.label,
        detail: args.detail,
        toolName: args.toolName,
      });
      return {
        content: [{ type: 'text', text: JSON.stringify(res) }],
      };
    }

    if (name === 'island_control') {
      const res = await postIsland('/control', {
        action: args.action,
      });
      return {
        content: [{ type: 'text', text: JSON.stringify(res) }],
      };
    }

    return {
      isError: true,
      content: [{ type: 'text', text: `Unknown tool: ${name}` }],
    };
  } catch (err) {
    return {
      isError: true,
      content: [{ type: 'text', text: `Deepseek Island error: ${err.message}` }],
    };
  }
});

// Auto-launch the floating island when the Harness plugin's MCP server boots
ensureIslandRunning().catch((err) => {
  console.error('[dsh-island MCP] Auto-launch warning:', err.message);
});

const transport = new StdioServerTransport();
await server.connect(transport);
