/**
 * @layer 启动器与健康探针（移植时按需调整启动目标）
 * @porting 供 MCP Server 或外部入口探测 `127.0.0.1:47891/health` 并在未启动或旧实例无环境凭证时无声拉起 Sidecar Host。
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { IPC_BASE, WORKSPACE_ROOT, hasAgentApiEnv } from './shared/constants.mjs';

/**
 * 查询正在运行的 Deepseek Island Host 健康状态。
 * @param {number} [timeoutMs=350]
 */
export async function getIslandHealth(timeoutMs = 350) {
  try {
    const res = await fetch(`${IPC_BASE}/health`, {
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) return null;
    const data = await res.json();
    return data && data.ok ? data : null;
  } catch {
    return null;
  }
}

export async function isIslandRunning(timeoutMs = 350) {
  return Boolean(await getIslandHealth(timeoutMs));
}

export async function postIsland(endpoint, body, timeoutMs = 1000) {
  const res = await fetch(`${IPC_BASE}${endpoint}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs),
  });
  return await res.json();
}

/**
 * 确保灵动岛 Host 与 UI Helper 处于运行状态。
 * 若旧实例缺少 agentapi 环境而当前调用方具备完整环境，则触发优雅接管。
 */
export async function ensureIslandRunning() {
  const health = await getIslandHealth(300);
  const callerHasAgentApi = hasAgentApiEnv();

  if (health && health.helperConnected && (health.agentApiReady || !callerHasAgentApi)) {
    return { started: false, running: true, agentApiReady: Boolean(health.agentApiReady) };
  }

  const hostScript = path.join(WORKSPACE_ROOT, 'src', 'sidecar-host.mjs');
  if (!fs.existsSync(hostScript)) {
    throw new Error(`Sidecar host script not found: ${hostScript}`);
  }

  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;

  const child = spawn(process.execPath, [hostScript], {
    cwd: WORKSPACE_ROOT,
    detached: true,
    stdio: 'ignore',
    windowsHide: true,
    env,
  });
  child.unref();

  const deadline = Date.now() + 5500;
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 180));
    const h = await getIslandHealth(300);
    if (h && h.helperConnected) {
      return { started: true, running: true, agentApiReady: Boolean(h.agentApiReady) };
    }
  }

  const finalHealth = await getIslandHealth(300);
  return {
    started: true,
    running: Boolean(finalHealth),
    agentApiReady: Boolean(finalHealth?.agentApiReady),
  };
}
