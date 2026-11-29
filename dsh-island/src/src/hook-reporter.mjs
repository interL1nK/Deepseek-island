import { IPC_BASE } from './shared/constants.mjs';

/**
 * 读取 Harness Hook 传入的 JSON stdin，带 120ms 防挂起超时。
 */
async function readStdin() {
  return new Promise((resolve) => {
    let data = '';
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (chunk) => {
      data += chunk;
    });
    process.stdin.on('end', () => resolve(data));
    process.stdin.on('error', () => resolve(''));
    setTimeout(() => resolve(data), 120);
  });
}

/**
 * 轻量异步上报至本地 HTTP 桥（220ms 失败即跳过，绝不阻塞 Harness 主链路）。
 */
async function sendQuick(endpoint, body) {
  try {
    await fetch(`${IPC_BASE}${endpoint}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(220),
    });
  } catch {
    // 灵动岛未运行或忙碌时静默忽略
  }
}

async function main() {
  const raw = await readStdin();
  let payload = {};
  try {
    if (raw.trim()) payload = JSON.parse(raw);
  } catch {
    // 忽略畸形输入
  }

  const eventName = payload.hookEventName || process.argv[2] || '';

  if (eventName === 'SessionStart') {
    await sendQuick('/status', {
      status: 'idle',
      label: 'Deepseek Island',
      detail: '已连接 Harness 会话',
    });
  } else if (eventName === 'PreInvocation') {
    await sendQuick('/status', {
      status: 'thinking',
      label: 'Harness 思考中…',
      detail: payload.lastUserInput
        ? `处理中: ${String(payload.lastUserInput).slice(0, 32)}`
        : '正在推理与规划下一步',
    });
  } else if (eventName === 'PostToolUse') {
    const toolName = payload.toolCall?.name || 'tool';
    if (payload.error) {
      await sendQuick('/status', {
        status: 'error',
        label: `${toolName} 出错`,
        toolName,
        detail: String(payload.error).slice(0, 48),
      });
    } else {
      await sendQuick('/status', {
        status: 'tool',
        label: `完成 ${toolName}`,
        toolName,
        detail: `刚刚执行了 ${toolName}`,
      });
    }
  } else if (eventName === 'Stop') {
    const isErr = payload.terminationReason === 'ERROR' || Boolean(payload.error);
    await sendQuick('/status', {
      status: isErr ? 'error' : 'idle',
      label: isErr ? '执行中断' : 'Deepseek Island',
      detail: isErr ? String(payload.error || '遇到错误').slice(0, 48) : 'Harness 就绪',
    });
    if (!isErr && payload.terminationReason === 'NO_TOOL_CALL') {
      await sendQuick('/notify', {
        title: 'Harness 已完成回复',
        message: '点击灵动岛可一键切回主窗口',
        type: 'success',
        durationMs: 4000,
        action: 'focus-harness',
      });
    }
  }

  // Hook 约定必须向 stdout 输出合法 JSON `{}`（且不干预权限决策）
  process.stdout.write('{}\n');
}

main().catch(() => {
  process.stdout.write('{}\n');
});
