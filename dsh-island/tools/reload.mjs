/**
 * DeepSeek Harness 热重载工具。
 *
 * 对照原插件的分级热重载，这里只做**能真正做到**的部分，不假装能热换 Host 代码：
 *
 *   ui      只刷新灵动岛渲染层         ~0.5s   改 renderer/**      时用
 *   helper  只重启 Electron helper     ~4s     改 electron/**      时用
 *   auto    按自上次 reload 后的改动自动选档
 *   status  只报告当前状态，不做任何操作
 *   host    只提示「需要重启 DSH」，**不替你 kill**
 *
 * 明确不做的：自动杀掉并重启 DSH。那会中断正在进行的对话，
 * 比手动重启更糟——手动重启至少由你自己掌握时机。
 */
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const bundleRoot = path.resolve(here, '..')
const dataDir = path.join(process.env.USERPROFILE ?? process.env.HOME ?? '.', '.dsh', 'island')
const STAMP_FILE = path.join(dataDir, 'reload.stamp')
const HELPER_LOG = path.join(dataDir, 'helper.log')

const CDP_PORT = 9333

/* ---------------------------------------------------------------- 进程工具 */

/**
 * 列出 Electron helper 主进程。
 * 用 `-like '*main.mjs*'` 而不是正则：经过 PowerShell → Node 两层转义，
 * 反斜杠极易丢，匹配不到就等于「没有进程」，静默失败。
 * @returns {number[]}
 */
function helperPids() {
  return queryPids(
    "Get-CimInstance Win32_Process -Filter \"Name='electron.exe'\" | Where-Object { $_.CommandLine -like '*main.mjs*' -and $_.CommandLine -notlike '*--type=*' } | Select-Object -ExpandProperty ProcessId",
  )
}

/** @returns {number[]} */
function harnessPids() {
  return queryPids("Get-Process -Name 'DeepSeek Harness' -ErrorAction SilentlyContinue | Select-Object -ExpandProperty Id")
}

/**
 * @param {string} psCommand
 * @returns {number[]}
 */
function queryPids(psCommand) {
  try {
    const out = execFileSync('powershell.exe', ['-NoProfile', '-Command', psCommand], { encoding: 'utf8' })
    return out
      .split(/\r?\n/)
      .map((line) => Number(line.trim()))
      .filter((n) => Number.isInteger(n) && n > 0)
  } catch {
    return []
  }
}

/** @param {number[]} pids */
function killAll(pids) {
  for (const pid of pids) {
    try {
      process.kill(pid, 'SIGKILL')
    } catch {
      /* 进程可能已退出 */
    }
  }
}

/** @param {number} ms */
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

/* ---------------------------------------------------------------- CDP 工具 */

/**
 * @param {string} expression
 * @returns {Promise<any>}
 */
async function cdpEvaluate(expression) {
  const list = await new Promise((resolve, reject) => {
    http
      .get(`http://127.0.0.1:${CDP_PORT}/json/list`, (res) => {
        let body = ''
        res.on('data', (chunk) => (body += chunk))
        res.on('end', () => resolve(JSON.parse(body)))
      })
      .on('error', reject)
  })
  const page = list.find((target) => target.type === 'page' && /index\.html/.test(target.url))
  if (!page) throw new Error('灵动岛页面未在 CDP 目标列表里')

  return new Promise((resolve, reject) => {
    const socket = new WebSocket(page.webSocketDebuggerUrl)
    const timer = setTimeout(() => {
      try {
        socket.close()
      } catch {}
      reject(new Error('CDP 超时'))
    }, 8000)
    socket.addEventListener('open', () => {
      socket.send(
        JSON.stringify({
          id: 1,
          method: 'Runtime.evaluate',
          params: { expression, returnByValue: true, awaitPromise: true },
        }),
      )
    })
    socket.addEventListener('message', (event) => {
      const data = JSON.parse(String(event.data))
      if (data.id !== 1) return
      clearTimeout(timer)
      socket.close()
      resolve(data.result?.result?.value)
    })
    socket.addEventListener('error', () => {
      clearTimeout(timer)
      reject(new Error('CDP 连接失败'))
    })
  })
}

/** 等待 CDP 就绪。 */
async function waitForCdp(timeoutMs = 20000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    try {
      await cdpEvaluate('1')
      return true
    } catch {
      await sleep(300)
    }
  }
  return false
}

/* ---------------------------------------------------------------- 各档位 */

/** 只刷新渲染层。 */
async function reloadUi() {
  await cdpEvaluate('window.location.reload()')
  await sleep(400)
  const ready = await waitForCdp(5000)
  console.log(ready ? 'ui: 渲染层已刷新' : 'ui: 刷新指令已发出，CDP 未恢复')
  stamp()
}

/** 只重启 helper，由 Host 的 supervisor 自动拉起。 */
async function reloadHelper() {
  const before = helperPids()
  if (before.length === 0) {
    console.log('helper: 当前没有运行中的 helper。')
    console.log('  它由 DSH 内的 Host 监督进程拉起；若已消失，说明 supervisor 判定连续崩溃后放弃了重试。')
    console.log('  这种情况只能重启 DSH：node tools/reload.mjs host')
    return
  }
  console.log(`helper: 终止 ${before.join(', ')}，等待 supervisor 拉起…`)
  killAll(before)

  const deadline = Date.now() + 20000
  while (Date.now() < deadline) {
    await sleep(400)
    const fresh = helperPids().filter((pid) => !before.includes(pid))
    if (fresh.length > 0) {
      const ready = await waitForCdp(10000)
      console.log(`helper: 已重启 pid=${fresh.join(',')}${ready ? '（CDP 就绪）' : '（CDP 未就绪）'}`)
      stamp()
      return
    }
  }
  console.log('helper: 等待超时，supervisor 没有重新拉起（见 ~/.dsh/island/helper.log）')
  console.log('  这种情况需要重启 DSH：node tools/reload.mjs host')
}

/**
 * 提示需要重启 DSH —— 但不替你重启。
 * 强行 kill 会中断用户正在进行的对话，这比手动重启更糟。
 */
async function reloadHost() {
  const pids = harnessPids()
  console.log('host: Host 侧代码已改动，需要重启 DSH 才能生效。')
  console.log(`  当前 DSH 进程: ${pids.length ? pids.join(', ') : '未运行'}`)
  console.log('  我不会替你 kill 掉 Harness —— 那会中断你正在进行的对话。')
  console.log('')
  console.log('  请在你方便的时候手动重启，重启后运行：')
  console.log('    node tools/reload.mjs status')
}

/** 只报告状态。 */
async function status() {
  const harness = harnessPids()
  const helper = helperPids()
  console.log(`DSH     : ${harness.length ? `运行中 (${harness.join(', ')})` : '未运行'}`)
  console.log(`helper  : ${helper.length ? `运行中 (${helper.join(', ')})` : '未运行'}`)

  if (helper.length) {
    try {
      const ready = await waitForCdp(3000)
      console.log(`CDP     : ${ready ? `就绪 (127.0.0.1:${CDP_PORT})` : '端口不可达'}`)
      if (ready) {
        const mode = await cdpEvaluate('document.getElementById("island")?.dataset?.mode ?? null')
        const sheets = await cdpEvaluate('document.styleSheets.length')
        console.log(`灵动岛  : mode=${mode} 样式表=${sheets}`)
      }
    } catch (error) {
      console.log(`CDP     : ${error?.message ?? error}`)
    }
  }

  try {
    const lines = fs.readFileSync(HELPER_LOG, 'utf8').trim().split(/\r?\n/)
    const probes = lines.filter((line) => line.includes('[probe]')).slice(-2)
    if (probes.length) {
      console.log('最近探针:')
      for (const line of probes) console.log(`  ${line}`)
    }
  } catch {
    /* 没有日志就不报 */
  }
}

/* ---------------------------------------------------------------- 自动选档 */

/** @param {string} file */
function levelFor(file) {
  if (/[\\/]renderer[\\/]/.test(file) || /\.(css|html)$/.test(file)) return 'ui'
  if (/[\\/]electron[\\/]/.test(file)) return 'helper'
  return 'host'
}

/**
 * 找出「上次 reload 之后」改动的源文件。
 *
 * 用时间戳文件而不是「最近 N 分钟」：后者会把早已生效的改动重复计入，
 * 导致每次 auto 都判成最高档位。
 * @returns {string[]}
 */
function changedSinceLastReload() {
  let since = 0
  try {
    since = Number(fs.readFileSync(STAMP_FILE, 'utf8')) || 0
  } catch {
    since = 0
  }
  const out = []
  const walk = (dir) => {
    let entries
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      if (entry.name === 'node_modules' || entry.name === 'captures') continue
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) {
        walk(full)
        continue
      }
      if (!/\.(mjs|cjs|js|css|html)$/.test(entry.name)) continue
      try {
        if (fs.statSync(full).mtimeMs > since) out.push(full)
      } catch {
        /* ignore */
      }
    }
  }
  walk(path.join(bundleRoot, 'plugin'))
  walk(path.join(bundleRoot, 'src', 'src'))
  return out
}

/** 记录本次 reload 的时间，供下一次 auto 作基线。 */
function stamp() {
  try {
    fs.mkdirSync(dataDir, { recursive: true })
    fs.writeFileSync(STAMP_FILE, String(Date.now()), 'utf8')
  } catch {
    /* 记录失败只影响下一次 auto 的精度 */
  }
}

/** @param {string[]} files */
function worstLevel(files) {
  const order = { ui: 0, helper: 1, host: 2 }
  let worst = 'none'
  for (const file of files) {
    const level = levelFor(file)
    if (worst === 'none' || order[level] > order[worst]) worst = level
  }
  return worst
}

/* ---------------------------------------------------------------- 入口 */

const command = (process.argv[2] ?? 'auto').toLowerCase()

if (command === 'ui') {
  await reloadUi()
} else if (command === 'helper') {
  await reloadHelper()
} else if (command === 'host') {
  await reloadHost()
} else if (command === 'status') {
  await status()
} else if (command === 'auto') {
  const files = changedSinceLastReload()
  if (files.length === 0) {
    console.log('auto: 上次 reload 之后没有源文件改动。')
    await status()
    process.exit(0)
  }
  const level = worstLevel(files)
  console.log(`auto: ${files.length} 个文件改动，最高需要 ${level} 档`)
  for (const file of files.slice(0, 8)) console.log(`  ${path.relative(bundleRoot, file)}`)
  if (files.length > 8) console.log(`  …还有 ${files.length - 8} 个`)
  if (level === 'ui') await reloadUi()
  else if (level === 'helper') await reloadHelper()
  else await reloadHost()
} else {
  console.log('用法: node tools/reload.mjs [ui|helper|auto|status|host]')
  process.exit(1)
}
