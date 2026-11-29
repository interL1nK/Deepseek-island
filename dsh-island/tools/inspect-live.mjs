/**
 * Inspect the live island renderer through the DevTools protocol.
 *
 * The helper runs with `--remote-debugging-port`, so this reads the real computed
 * styles of the running window instead of guessing from screenshots. Uses the
 * global WebSocket that ships with Node 22+, so there is no dependency.
 *
 * Run: node tools/inspect-live.mjs [port]
 */
const port = Number(process.argv[2] ?? 9333)

const EXPRESSION = `(function () {
  var island = document.getElementById('island')
  var cs = island ? getComputedStyle(island) : null
  return {
    sheets: document.styleSheets.length,
    sheetNames: Array.from(document.styleSheets).map(function (s) {
      return (s.href || 'inline').split('/').pop() + ':' + (s.cssRules ? s.cssRules.length : -1)
    }),
    islandExists: !!island,
    mode: island ? island.dataset.mode : null,
    width: island ? island.style.width : null,
    height: island ? island.style.height : null,
    radius: island ? island.style.borderRadius : null,
    transform: cs ? cs.transform : null,
    opacity: cs ? cs.opacity : null,
    background: cs ? cs.backgroundImage.slice(0, 60) : null,
    bodyChildren: document.body.children.length,
    text: (document.body.innerText || '').replace(/\\s+/g, ' ').slice(0, 160)
  }
})()`

function evaluate(wsUrl, expression) {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(wsUrl)
    const timer = setTimeout(() => {
      try {
        socket.close()
      } catch {}
      reject(new Error('timeout'))
    }, 8000)
    socket.addEventListener('open', () => {
      socket.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression, returnByValue: true } }))
    })
    socket.addEventListener('message', (event) => {
      const data = JSON.parse(String(event.data))
      if (data.id !== 1) return
      clearTimeout(timer)
      socket.close()
      if (data.result?.exceptionDetails) reject(new Error(data.result.exceptionDetails.text))
      else resolve(data.result?.result?.value)
    })
    socket.addEventListener('error', () => {
      clearTimeout(timer)
      reject(new Error('websocket error'))
    })
  })
}

try {
  const response = await fetch(`http://127.0.0.1:${port}/json/list`)
  const targets = await response.json()
  const page = targets.find((t) => t.type === 'page' && /index\.html/.test(t.url))
  if (!page) {
    console.log('no island page target. targets:')
    for (const t of targets) console.log(`  ${t.type}  ${t.url}`)
    process.exit(1)
  }
  console.log('target:', page.url.split('/').slice(-1)[0])
  console.log(JSON.stringify(await evaluate(page.webSocketDebuggerUrl, EXPRESSION), null, 1))
} catch (error) {
  console.log('inspect failed:', error?.message ?? error)
  process.exit(1)
}
