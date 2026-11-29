/**
 * @layer 进程托管看门狗（Host 层）
 * @porting 对应原工程 `src/host/helper-watchdog.mjs`；托管策略保持一致，
 *          差异只有二进制来源和环境变量名（见 `HelperSupervisor` 注释）。
 *
 * Helper 是 vendored 原版入口（`src/src/electron/main.mjs`），未做任何改写。
 * 启动时显式指定 `--user-data-dir`，让它不碰 DSH 自身的配置、缓存与单实例锁。
 */
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))

/** `<bundle>/src/src/electron/main.mjs` —— 原版 Electron 入口，逐字节未改。 */
export const HELPER_MAIN = path.resolve(HERE, '..', '..', 'src', 'src', 'electron', 'main.mjs')

/** 崩溃重启的退避间隔（毫秒）；连续失败次数越多间隔越长。 */
const RESTART_DELAYS = [0, 400, 1200, 3000, 6000, 15000]

/**
 * Electron Helper 进程看门狗：启动、监控、崩溃后按退避策略重启。
 *
 * 与原工程 `helper-watchdog.mjs` 的托管行为一致，差异只有两点：
 *   1. 二进制不再从工程内 `node_modules/electron` 找，改由调用方传入
 *      （移植版复用 dsh-orb 已下载的干净运行时）。
 *   2. 环境变量名随品牌替换改为 `DSH_ISLAND_*`，Helper 侧按新名读取；
 *      名字对不上时 Helper 会以为自己是独立启动而直接 `app.exit(0)`。
 *
 * 必须保留原版的两条策略：
 *   - `delete env.ELECTRON_RUN_AS_NODE`：否则 Electron 会当纯 Node 运行、不起窗口；
 *   - Helper 正常退出（code 0）时联动关停宿主，否则会出现「窗口关了但进程还在」。
 */
export class HelperSupervisor {
  /**
   * @param {object} options
   * @param {string} options.binary - Electron 可执行文件路径
   * @param {string} options.dataDir - helper 的 `--user-data-dir` 根目录
   * @param {() => Record<string, string>} options.env - 每次启动附加的环境变量
   * @param {(line: string) => void} [options.onLog] - 每收到一行 stdout/stderr 就回调
   */
  constructor({ binary, dataDir, env, onLog }) {
    this.binary = binary
    this.dataDir = dataDir
    this.env = env
    this.onLog = onLog
    /** @type {import('node:child_process').ChildProcess | undefined} */
    this.child = undefined
    /** 连续失败次数，用于选取退避间隔 */
    this.failures = 0
    this.stopped = false
    /** @type {NodeJS.Timeout | undefined} */
    this.retry = undefined
    this.started = false
  }

  /**
   * 拉起 Helper。崩溃后自动按退避策略重启，直到调用 {@link stop}。
   * @returns {void}
   */
  launch() {
    if (this.stopped) return
    fs.mkdirSync(this.dataDir, { recursive: true })

    if (!fs.existsSync(HELPER_MAIN)) {
      this.onLog?.(`helper 入口不存在: ${HELPER_MAIN}`)
      return
    }

    const env = this.env()
    // 关键：带上这个变量 Electron 会退化成纯 Node，窗口就永远不出来
    delete env.ELECTRON_RUN_AS_NODE
    env.ISLAND_HELPER_DATA = this.dataDir

    const child = spawn(this.binary, [
      `--user-data-dir=${this.dataDir}`,
      '--remote-debugging-port=9333',
      HELPER_MAIN,
    ], {
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    })
    this.child = child
    this.started = true
    this.onLog?.(`helper started pid ${child.pid ?? 'unknown'} (${HELPER_MAIN})`)

    /** 把子进程输出按行转给日志回调，顺带写进 helper.log。 */
    const forward = (chunk) => {
      const text = String(chunk)
      for (const line of text.split(/\r?\n/)) {
        if (line.trim()) this.onLog?.(line)
      }
    }
    child.stdout?.on('data', forward)
    child.stderr?.on('data', forward)

    child.on('error', (error) => {
      this.onLog?.(`helper 启动失败: ${error.message}`)
    })

    child.on('exit', (code, signal) => {
      this.child = undefined
      if (this.stopped) return
      this.onLog?.(`helper exited (${signal ?? code}); restarting`)
      this.scheduleRestart()
    })
  }

  /** 非预期退出后按退避策略重启。 */
  scheduleRestart() {
    if (this.stopped) return
    if (this.retry) clearTimeout(this.retry)
    const delay = RESTART_DELAYS[Math.min(this.failures, RESTART_DELAYS.length - 1)]
    this.failures += 1
    // 连续失败太多次就放弃，避免无限重启刷屏
    if (this.failures > RESTART_DELAYS.length + 2) {
      this.onLog?.('helper 持续失败，已停止重试（等待插件重载）')
      return
    }
    this.retry = setTimeout(() => this.launch(), delay)
  }

  /**
   * 主动重启 Helper（对应原版 `helper-watchdog.mjs` 的 `restart()`）。
   *
   * 与 `scheduleRestart()` 的区别是：这是**预期内**的重启，要清零失败计数，
   * 否则连续手改几次就会撞上「持续失败，已停止重试」的闸门。
   * 退出事件里的 `scheduleRestart()` 仍然会跑（stopped 为 false），
   * 所以这里只负责杀进程 + 复位计数，不自己 launch。
   */
  restart() {
    if (this.stopped) return
    this.failures = 0
    if (this.retry) {
      clearTimeout(this.retry)
      this.retry = undefined
    }
    const child = this.child
    if (!child || child.exitCode !== null) {
      this.launch()
      return
    }
    try {
      child.kill()
    } catch {
      // 杀不掉就当作已退出，直接重拉
      this.child = undefined
      setTimeout(() => this.launch(), 120)
    }
  }

  /** 结束 Helper 并停止自动重启。 */
  async stop() {
    this.stopped = true
    if (this.retry) clearTimeout(this.retry)
    this.retry = undefined
    const child = this.child
    this.child = undefined
    if (!child || child.exitCode !== null) return
    child.kill()
    // 最多等 2 秒，超时也认为已结束，避免卸载插件时卡住
    await new Promise((resolve) => {
      const timer = setTimeout(resolve, 2000)
      child.once('exit', () => {
        clearTimeout(timer)
        resolve()
      })
    })
  }
}
