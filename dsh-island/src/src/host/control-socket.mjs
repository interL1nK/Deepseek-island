import crypto from 'node:crypto';
import net from 'node:net';

const MAX_RECV_BUF = 4 * 1024 * 1024;

/**
 * @layer 进程间通信协议层（平台无关）
 * @porting 任何后端宿主只需复用本模块即可与 Electron UI Helper 建立加密令牌认证与行缓冲 NDJSON 双向通道。
 *
 * 创建仅绑定回环地址（127.0.0.1:0）的令牌鉴权 NDJSON 控制服务器（Host <-> Electron Helper 私有信道）。
 * 32B 随机 Token 仅存在于内存与子进程环境变量，采用 `crypto.timingSafeEqual` 校验与手动分帧防止 TCP `ECONNRESET` 异常弹窗。
 */
export function createControlSocketServer({ getAuthSnapshot, onHelperMessage }) {
  const token = crypto.randomBytes(32).toString('hex');
  let server = null;
  let port = 0;
  let helperSocket = null;

  function sendToHelper(msg) {
    if (!helperSocket || helperSocket.destroyed) return false;
    try {
      helperSocket.write(JSON.stringify(msg) + '\n');
      return true;
    } catch {
      return false;
    }
  }

  function start() {
    return new Promise((resolve, reject) => {
      server = net.createServer((socket) => {
        let authed = false;
        let recvBuf = '';
        const authTimeout = setTimeout(() => {
          if (!authed && !socket.destroyed) socket.destroy();
        }, 3000);

        const cleanupSocket = () => {
          clearTimeout(authTimeout);
          if (helperSocket === socket) helperSocket = null;
        };

        socket.on('data', (chunk) => {
          recvBuf += chunk.toString('utf8');
          if (recvBuf.length > MAX_RECV_BUF) {
            recvBuf = '';
            cleanupSocket();
            socket.destroy();
            return;
          }

          let nlIdx;
          while ((nlIdx = recvBuf.indexOf('\n')) !== -1) {
            const trimmed = recvBuf.slice(0, nlIdx).trim();
            recvBuf = recvBuf.slice(nlIdx + 1);
            if (!trimmed) continue;

            let msg;
            try {
              msg = JSON.parse(trimmed);
            } catch {
              continue;
            }

            if (!authed) {
              if (msg.type === 'auth' && typeof msg.token === 'string') {
                const a = Buffer.from(msg.token);
                const b = Buffer.from(token);
                if (a.length === b.length && crypto.timingSafeEqual(a, b)) {
                  authed = true;
                  clearTimeout(authTimeout);
                  if (helperSocket && helperSocket !== socket && !helperSocket.destroyed) {
                    helperSocket.destroy();
                  }
                  helperSocket = socket;
                  sendToHelper({ type: 'auth_ok', ...getAuthSnapshot() });
                  continue;
                }
              }
              cleanupSocket();
              socket.destroy();
              return;
            }

            onHelperMessage(msg);
          }
        });

        socket.on('close', cleanupSocket);
        socket.on('error', () => {
          cleanupSocket();
          if (!socket.destroyed) {
            try {
              socket.destroy();
            } catch {}
          }
        });
      });

      server.on('error', reject);
      server.listen(0, '127.0.0.1', () => {
        const addr = server.address();
        port = typeof addr === 'object' && addr ? addr.port : 0;
        resolve({ port, token });
      });
    });
  }

  function close() {
    if (helperSocket && !helperSocket.destroyed) {
      try {
        helperSocket.end();
      } catch {}
    }
    if (server) {
      try {
        server.close();
      } catch {}
    }
  }

  return {
    start,
    close,
    sendToHelper,
    getPort: () => port,
    getToken: () => token,
    isHelperConnected: () => Boolean(helperSocket && !helperSocket.destroyed),
  };
}
