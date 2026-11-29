/**
 * @layer 外部集成 HTTP 协议层（平台无关）
 * @porting 对外暴露固定回环端点 `http://127.0.0.1:47891`：
 *          `GET /health`、`POST /status`、`POST /notify`、`POST /control`（含 `reload-ui` / `restart-helper` / `quit`），
 *          供目标 Agent Hooks、MCP Server 或外部脚本统一驱动灵动岛状态与弹窗。
 */
import http from 'node:http';
import { IPC_BASE, IPC_HOST, IPC_PORT } from '../shared/constants.mjs';

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', (chunk) => {
      raw += chunk;
      if (raw.length > 1024 * 1024) reject(new Error('Body too large'));
    });
    req.on('end', () => {
      if (!raw.trim()) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch (e) {
        reject(e);
      }
    });
    req.on('error', reject);
  });
}

/**
 * 探测已有 Host HTTP 桥是否存活。
 */
export async function checkExistingHost(timeoutMs = 300) {
  try {
    const res = await fetch(`${IPC_BASE}/health`, {
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  }
}

/**
 * 向已有 Host 发送控制动作（如 `pulse` 或接管前的优雅退出 `quit`）。
 */
export async function sendHostControl(action, timeoutMs = 500) {
  try {
    await fetch(`${IPC_BASE}/control`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action }),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch {
    // 调用方按无响应或已退出处理
  }
}

/**
 * 创建供 Harness Hooks 与 MCP Server 调用的本地 HTTP 桥 (`127.0.0.1:47891`)。
 */
export function createHttpBridge({
  getHealthPayload,
  onStatus,
  onNotify,
  onControl,
  onQuit,
  onGetUpdate,
  onConfigureUpdate,
  onCheckUpdate,
  onApplyUpdate,
}) {
  let server = null;

  function start() {
    return new Promise((resolve, reject) => {
      server = http.createServer(async (req, res) => {
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        try {
          const url = new URL(req.url || '/', IPC_BASE);

          if (req.method === 'GET' && url.pathname === '/health') {
            res.writeHead(200);
            res.end(JSON.stringify(getHealthPayload()));
            return;
          }

          if (req.method === 'GET' && url.pathname === '/update' && typeof onGetUpdate === 'function') {
            res.writeHead(200);
            res.end(JSON.stringify({ ok: true, ...onGetUpdate() }));
            return;
          }

          if (req.method === 'POST' && url.pathname === '/update/config' && typeof onConfigureUpdate === 'function') {
            const body = await readJsonBody(req);
            const state = onConfigureUpdate(body);
            res.writeHead(200);
            res.end(JSON.stringify({ ok: true, ...state }));
            return;
          }

          if (req.method === 'POST' && url.pathname === '/update/check' && typeof onCheckUpdate === 'function') {
            const body = await readJsonBody(req);
            const result = await onCheckUpdate(body);
            res.writeHead(200);
            res.end(JSON.stringify({ ok: true, ...result }));
            return;
          }

          if (req.method === 'POST' && url.pathname === '/update/apply' && typeof onApplyUpdate === 'function') {
            const body = await readJsonBody(req);
            const result = await onApplyUpdate(body);
            res.writeHead(result?.ok === false ? 400 : 200);
            res.end(JSON.stringify(result));
            return;
          }

          if (req.method === 'POST' && url.pathname === '/status') {
            const body = await readJsonBody(req);
            const state = onStatus(body);
            res.writeHead(200);
            res.end(JSON.stringify({ ok: true, state }));
            return;
          }

          if (req.method === 'POST' && url.pathname === '/notify') {
            const body = await readJsonBody(req);
            onNotify(body);
            res.writeHead(200);
            res.end(JSON.stringify({ ok: true }));
            return;
          }

          if (req.method === 'POST' && url.pathname === '/control') {
            const body = await readJsonBody(req);
            const action = body.action;
            if (action === 'quit') {
              res.writeHead(200);
              res.end(JSON.stringify({ ok: true, action: 'quit' }));
              setTimeout(onQuit, 40);
              return;
            }
            onControl(action);
            res.writeHead(200);
            res.end(JSON.stringify({ ok: true, action }));
            return;
          }

          res.writeHead(404);
          res.end(JSON.stringify({ ok: false, error: 'Not found' }));
        } catch (err) {
          res.writeHead(400);
          res.end(JSON.stringify({ ok: false, error: err.message }));
        }
      });

      server.on('error', reject);
      server.listen(IPC_PORT, IPC_HOST, () => resolve());
    });
  }

  function close() {
    if (server) {
      try {
        server.close();
      } catch {}
    }
  }

  return { start, close };
}
