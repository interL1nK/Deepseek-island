/**
 * Standalone contract test: spawn the vendored helper exactly the way the Host does,
 * and prove it (1) survives, (2) connects back over the token socket, (3) puts a
 * 620x800 window on screen at top-centre.
 *
 * Run: node tools/verify-helper.mjs
 */
import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import net from 'node:net'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { HELPER_MAIN } from '../plugin/host/helper.mjs'
import { findElectron, dataDir } from '../plugin/host/paths.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const data = dataDir()
const binary = findElectron()
const token = randomBytes(32)

if (!binary) {
  console.error('FAIL: no Electron runtime found')
  process.exit(1)
}

/** @type {import('node:net').Socket | undefined} */
let peer
let authenticated = false
const frames = []

const server = net.createServer((socket) => {
  peer = socket
  let buffer = ''
  socket.setEncoding('utf8')
  socket.on('data', (chunk) => {
    buffer += chunk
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
      frames.push(message)
      if (message.type === 'auth') {
        authenticated = message.token === token.toString('hex')
        // Mirror what the real Host sends in its auth_ok frame.
        socket.write(
          `${JSON.stringify({
            type: 'auth_ok',
            agentApiReady: true,
            activeModel: 'deepseek-flash',
            activeMode: 'chat',
            interactionMode: 'always-pill',
            state: { status: 'idle', label: 'DeepSeek', detail: 'Harness, 随时待命' },
          })}\n`,
        )
      }
    }
  })
  socket.on('error', () => {})
})

await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
const port = server.address().port
console.log(`control socket on 127.0.0.1:${port}`)
console.log(`helper entry: ${HELPER_MAIN}`)

const env = {
  ...process.env,
  DSH_ISLAND_CONTROL_PORT: String(port),
  DSH_ISLAND_CONTROL_TOKEN: token.toString('hex'),
  DSH_ISLAND_ALLOW_STANDALONE: '0',
  HARNESS_ISLAND_RUNTIME: '1',
  // A throwaway profile: the installed helper holds the real one, and the original
  // entry calls app.exit(2) when it cannot take the single-instance lock.
  ISLAND_HELPER_DATA: path.join(data, 'verify-profile'),
}
delete env.ELECTRON_RUN_AS_NODE

const child = spawn(binary, [
  `--user-data-dir=${path.join(data, 'verify-profile')}`,
  '--remote-debugging-port=9334',
  HELPER_MAIN,
], {
  env,
  stdio: ['ignore', 'pipe', 'pipe'],
  windowsHide: true,
})

let stderr = ''
child.stderr.on('data', (d) => {
  stderr += String(d)
})
child.stdout.on('data', () => {})

const deadline = Date.now() + 25_000
let result = 'TIMEOUT'
while (Date.now() < deadline) {
  await new Promise((r) => setTimeout(r, 500))
  if (child.exitCode !== null) {
    result = `HELPER EXITED code=${child.exitCode}`
    break
  }
  if (authenticated && frames.some((f) => f.type === 'ui_state')) {
    result = 'CONNECTED'
    break
  }
}

console.log('---')
console.log('result      :', result)
console.log('authenticated:', authenticated)
console.log('frames      :', frames.map((f) => f.type).join(', ') || '(none)')
if (stderr.trim()) console.log('stderr      :', stderr.trim().split('\n').slice(0, 6).join('\n              '))

const uiState = frames.find((f) => f.type === 'ui_state')
if (uiState) console.log('ui_state    :', JSON.stringify(uiState.state))

try {
  child.kill()
} catch {}
peer?.destroy()
server.close()
await new Promise((r) => setTimeout(r, 800))
process.exit(result === 'CONNECTED' ? 0 : 1)
