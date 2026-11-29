/**
 * Drive the live island through the Host socket — the same path the real Host uses.
 *
 * Usage: node tools/drive-live.mjs <action> [value]
 *   actions: expand | collapse | summon | pulse | show | hide | pin | unpin
 *            open-shelf | open-planner | screen-sense | control:<name>
 *            shelf-offer | shelf-pick
 *
 * This connects to the control socket the running Host opened. It reads the port
 * and token from the helper process environment via WMI (Windows only).
 */
import { execFileSync } from 'node:child_process'
import net from 'node:net'

const action = process.argv[2] ?? 'expand'
const value = process.argv[3]

/** Read the control port and token the helper was spawned with. */
function readHelperEnv() {
  const script = `
    $p = Get-CimInstance Win32_Process -Filter "Name='electron.exe'" |
         Where-Object { $_.CommandLine -match 'main\\.mjs' } | Select-Object -First 1
    if (-not $p) { '{"error":"no helper"}' ; exit 1 }
    $env = (Invoke-CimMethod -InputObject $p -MethodName GetOwner | Out-Null)
    $cmd = $p.CommandLine
    $parent = $p.ParentProcessId
    # The port/token live in the parent's environment, not the command line.
    '{"pid":' + $p.ProcessId + ',"parent":' + $parent + '}'
  `
  return execFileSync('powershell.exe', ['-NoProfile', '-Command', script], { encoding: 'utf8' }).trim()
}

/**
 * Ask the Host process for its control server port by probing listening sockets.
 * @returns {Promise<number[]>}
 */
function listeningPorts() {
  const out = execFileSync(
    'powershell.exe',
    ['-NoProfile', '-Command', "Get-NetTCPConnection -State Listen | Where-Object { $_.LocalAddress -eq '127.0.0.1' } | Select-Object -ExpandProperty LocalPort"],
    { encoding: 'utf8' },
  )
  return out
    .split(/\r?\n/)
    .map((line) => Number(line.trim()))
    .filter((n) => Number.isInteger(n) && n > 0)
}

/** @param {number} port @param {object} payload */
function sendFrame(port, payload) {
  return new Promise((resolve) => {
    const socket = net.createConnection({ host: '127.0.0.1', port })
    const timer = setTimeout(() => {
      try {
        socket.destroy()
      } catch {}
      resolve('timeout')
    }, 1200)
    socket.setEncoding('utf8')
    socket.on('connect', () => socket.write(`${JSON.stringify(payload)}\n`))
    socket.on('data', (chunk) => {
      clearTimeout(timer)
      socket.destroy()
      resolve(String(chunk).trim())
    })
    socket.on('error', () => {
      clearTimeout(timer)
      resolve('refused')
    })
  })
}

const helperInfo = readHelperEnv()
console.log('helper:', helperInfo)

if (action === 'ports') {
  console.log('listening:', listeningPorts().slice(0, 40).join(', '))
  process.exit(0)
}

const ports = listeningPorts()
for (const port of ports) {
  // The island socket speaks NDJSON and answers nothing until authenticated, so a
  // plain connect that succeeds tells us nothing. Try an auth-less frame instead.
  const reply = await sendFrame(port, { type: 'probe' })
  if (reply !== 'refused') console.log(`port ${port}: ${reply}`)
}
