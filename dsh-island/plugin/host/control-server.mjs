/**
 * @layer 进程间通信协议层（Host ↔ Electron Helper）
 * @porting 协议与原工程 `src/host/control-socket.mjs` 完全一致：32B 随机令牌鉴权、
 *          行缓冲 NDJSON、只绑回环地址。差异只有「消息里带哪些字段」由调用方决定。
 *
 * 这里手写行缓冲而不用 `readline`：Node 22+ 里 socket 上的 readline 会把
 * ECONNRESET 当作未捕获异常抛出，足以把整个 DSH 进程带崩。
 * 每个 socket 也都单独绑了 `error` 处理器，道理相同。
 */
import net from 'node:net'
import { timingSafeEqual } from 'node:crypto'

/** 单帧上限，超过即断开，防止对端塞爆内存。 */
const MAX_LINE_BYTES = 4 * 1024 * 1024
/** 第一帧必须在这个时间内到达，否则断开（防止空连接占位）。 */
const AUTH_TIMEOUT_MS = 5000

/**
 * 恒定时间比对令牌，避免时序侧信道。
 * @param {Buffer} expected - 32 字节令牌
 * @param {string} presented - Helper 传来的十六进制字符串
 */
function tokenMatches(expected, presented) {
  if (typeof presented !== 'string' || presented.length !== expected.toString('hex').length) return false
  const given = Buffer.from(presented, 'hex')
  if (given.length !== expected.length) return false
  return timingSafeEqual(given, expected)
}

/**
 * 在临时回环端口上启动控制服务器。
 *
 * @param {object} options
 * @param {Buffer} options.token - 共享密钥，通过环境变量交给 Helper
 * @param {(message: object) => void} options.onMessage - 已鉴权的消息帧
 * @param {() => void} [options.onConnect] - 某个 Helper 通过鉴权
 * @param {() => void} [options.onDisconnect] - 所有 Helper 连接都已断开
 * @returns {Promise<{ port: number, broadcast: (message: object) => void, connected: () => boolean, close: () => Promise<void> }>}
 */
export function startControlServer({ token, onMessage, onConnect, onDisconnect }) {
  /** @type {Set<import('node:net').Socket>} */
  const clients = new Set()

  const server = net.createServer((socket) => {
    let buffer = ''
    let authorized = false
    // 连上后迟迟不发 auth 的连接会被主动掐掉
    const authTimer = setTimeout(() => {
      if (!authorized) socket.destroy()
    }, AUTH_TIMEOUT_MS)

    socket.setNoDelay(true)
    socket.setEncoding('utf8')

    const send = (message) => {
      if (socket.destroyed) return
      try {
        socket.write(`${JSON.stringify(message)}\n`)
      } catch {
        /* 对端已消失，交给 close 处理器收尾 */
      }
    }

    socket.on('data', (chunk) => {
      buffer += chunk
      if (buffer.length > MAX_LINE_BYTES) {
        buffer = ''
        socket.destroy()
        return
      }
      // 按换行切帧；剩下的半截留在 buffer 里等下一个 chunk
      let index = buffer.indexOf('\n')
      while (index >= 0) {
        const line = buffer.slice(0, index).trim()
        buffer = buffer.slice(index + 1)
        index = buffer.indexOf('\n')
        if (!line) continue
        let message
        try {
          message = JSON.parse(line)
        } catch {
          continue
        }
        if (!authorized) {
          // 第一帧必须是合法 auth，否则直接断开
          if (message?.type !== 'auth' || !tokenMatches(token, message.token)) {
            socket.destroy()
            return
          }
          authorized = true
          clearTimeout(authTimer)
          clients.add(socket)
          onConnect?.()
          continue
        }
        try {
          onMessage(message)
        } catch (error) {
          console.error(`dsh-island: 消息处理器抛错: ${error?.message ?? error}`)
        }
      }
    })

    socket.on('error', () => {
      /* Helper 重启时 ECONNRESET 属正常情况，不应冒泡 */
    })

    socket.on('close', () => {
      clearTimeout(authTimer)
      if (clients.delete(socket)) {
        if (clients.size === 0) onDisconnect?.()
      }
    })

    void send
  })

  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject)
      const address = server.address()
      if (address === null || typeof address === 'string') {
        reject(new Error('dsh-island: 控制通道未能取得端口'))
        return
      }
      resolve({
        port: address.port,
        /** 向所有已鉴权的 Helper 广播一帧。 */
        broadcast(message) {
          const line = `${JSON.stringify(message)}\n`
          for (const socket of clients) {
            if (socket.destroyed) continue
            // 单个 socket 的 write 同步抛错不能让整轮广播中断，
            // 更不能把异常冒泡进 DSH 主进程（那会让一次工具调用整体失败）。
            // 抛错的 socket 直接摘掉，留给 close 处理器收尾。
            try {
              socket.write(line)
            } catch {
              clients.delete(socket)
            }
          }
        },
        /** 是否已有 Helper 连上。 */
        connected: () => clients.size > 0,
        /** 断开所有连接并关闭服务器。 */
        close: () =>
          new Promise((done) => {
            for (const socket of clients) socket.destroy()
            clients.clear()
            server.close(() => done())
          }),
      })
    })
  })
}
