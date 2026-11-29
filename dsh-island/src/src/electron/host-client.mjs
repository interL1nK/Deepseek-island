import net from 'node:net';

const MAX_RECV_BUF = 4 * 1024 * 1024;

/**
 * Electron Helper 侧的 NDJSON 控制客户端。
 * 连接到 Host 的回环随机端口并完成 Token 握手；一旦 Host 断开（如 Harness 退出），立即触发 Watchdog 退出。
 * 直接基于 `socket.on('data')` 解析帧，避免 Node `readline` 在 TCP ECONNRESET 时产生未捕获异常弹窗。
 */
export function createHostClient({ port, token, getInitialUiState, handlers }) {
  let socket = null;

  function send(msg) {
    if (!socket || socket.destroyed || !socket.writable) return false;
    try {
      socket.write(JSON.stringify(msg) + '\n');
      return true;
    } catch {
      // 忽略瞬时写错误，socket close/error 事件会接管退出
      return false;
    }
  }

  function connect() {
    if (!port || !token) return;

    let disconnected = false;
    let recvBuf = '';

    const triggerDisconnect = () => {
      if (disconnected) return;
      disconnected = true;
      handlers.onDisconnect();
    };

    const currentSocket = net.createConnection({ host: '127.0.0.1', port }, () => {
      send({ type: 'auth', token });
      send({ type: 'ui_state', state: getInitialUiState() });
    });
    socket = currentSocket;

    currentSocket.on('data', (chunk) => {
      recvBuf += chunk.toString('utf8');
      if (recvBuf.length > MAX_RECV_BUF) {
        recvBuf = '';
        return;
      }
      let nlIdx;
      while ((nlIdx = recvBuf.indexOf('\n')) !== -1) {
        const line = recvBuf.slice(0, nlIdx).trim();
        recvBuf = recvBuf.slice(nlIdx + 1);
        if (!line) continue;
        let msg;
        try {
          msg = JSON.parse(line);
        } catch {
          continue;
        }
        handlers.onMessage(msg);
      }
    });

    // 双向看门狗：宿主断开即表明 Harness 或 Host 已退出，Helper 随之清理退出
    currentSocket.on('close', triggerDisconnect);
    currentSocket.on('error', () => {
      try {
        currentSocket.destroy();
      } catch {}
      triggerDisconnect();
    });
  }

  function close() {
    if (socket && !socket.destroyed) {
      try {
        socket.end();
      } catch {}
    }
  }

  return { connect, send, close };
}
