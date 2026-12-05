#!/usr/bin/env node
/**
 * dump-page-text.mjs — print a page's visible text, rendered by a real Chrome, to stdout.
 *
 * WHY THIS EXISTS
 *   A help page that answers 403 to curl is not unreadable — it is unreadable *to curl*. X's own help centre blocks
 *   every non-browser User-Agent, which is exactly the class of page where the answer lives (pricing tables, feature
 *   lists, policy text). Rendering it costs a second and removes the guess.
 *
 *   It is also the honest alternative to reading a claim off a screenshot: a screenshot proves what the pixels say,
 *   this prints what the DOM says, and both are needed to state a price with confidence.
 *
 *   node scripts/dump-page-text.mjs --url <url> [--wait 3000] [--max 4000] [--selector body]
 *
 * Prints the text and exits 0. Exit 1 if the page never became ready; the text collected so far is still printed.
 * Chrome is spawned by pid and killed on exit — nothing is found by pattern (census: the `pkill -f` family).
 */
import { spawn } from 'node:child_process'
import { mkdtempSync, writeFileSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const argv = process.argv.slice(2)
const arg = (name, fallback = null) => {
  const i = argv.indexOf(`--${name}`)
  return i === -1 ? fallback : (argv[i + 1] ?? '')
}

const url = arg('url')
const waitMs = Number(arg('wait', '3000'))
const maxChars = Number(arg('max', '0'))
const selector = arg('selector', 'body')

if (!url) {
  console.error('usage: dump-page-text.mjs --url <url> [--wait ms] [--max chars] [--selector css]')
  process.exit(2)
}

const profile = mkdtempSync(join(tmpdir(), 'dump-page-'))
const CHROME_PORT = 9222 + Math.floor(Math.random() * 500)

function findChrome() {
  for (const candidate of ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser']) {
    try {
      const found = spawn('which', [candidate])
      return found
    } catch {
      continue
    }
  }
  return null
}

const which = spawn('bash', ['-lc', 'command -v google-chrome || command -v google-chrome-stable || command -v chromium'])
let chromeBin = ''
which.stdout.on('data', (chunk) => { chromeBin += chunk.toString() })

which.on('close', () => {
  chromeBin = chromeBin.trim()
  if (!chromeBin) {
    console.error('no Chrome/Chromium found — run: command -v google-chrome')
    process.exit(1)
  }
  run()
})

async function run() {
  mkdirSync(profile, { recursive: true })
  const child = spawn(chromeBin, [
    '--headless=new',
    `--remote-debugging-port=${CHROME_PORT}`,
    `--user-data-dir=${profile}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-gpu',
    '--window-size=1400,1000',
    'about:blank',
  ], { stdio: 'ignore' })

  const kill = () => {
    try { child.kill('SIGKILL') } catch { /* already gone */ }
  }
  process.on('exit', kill)
  process.on('SIGINT', () => { kill(); process.exit(130) })

  // Wait for the DevTools endpoint, then drive it over the websocket-free HTTP + CDP JSON protocol.
  let target = null
  const deadline = Date.now() + 15000
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`http://127.0.0.1:${CHROME_PORT}/json/list`)
      const list = await res.json()
      target = list.find((t) => t.type === 'page')
      if (target?.webSocketDebuggerUrl) break
    } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 200))
  }
  if (!target) {
    console.error('Chrome DevTools endpoint never came up')
    kill()
    process.exit(1)
  }

  const ws = new WebSocket(target.webSocketDebuggerUrl)
  let nextId = 1
  const pending = new Map()
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const id = nextId++
    pending.set(id, { resolve, reject })
    ws.send(JSON.stringify({ id, method, params }))
  })

  ws.addEventListener('message', (event) => {
    const message = JSON.parse(event.data)
    const slot = pending.get(message.id)
    if (!slot) return
    pending.delete(message.id)
    if (message.error) slot.reject(new Error(message.error.message))
    else slot.resolve(message.result)
  })

  await new Promise((resolve) => ws.addEventListener('open', resolve))
  await send('Page.enable')
  await send('Page.navigate', { url })
  await new Promise((r) => setTimeout(r, waitMs))

  const expression = `(() => {
    const node = document.querySelector(${JSON.stringify(selector)}) || document.body;
    if (!node) return '';
    return node.innerText.replace(/\\n{3,}/g, '\\n\\n');
  })()`
  const result = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
  let text = result?.result?.value ?? ''
  if (maxChars > 0 && text.length > maxChars) text = text.slice(0, maxChars) + `\n…(${text.length - maxChars} more characters)`

  const ready = await send('Runtime.evaluate', { expression: 'document.readyState', returnByValue: true })
  process.stdout.write(text + '\n')
  ws.close()
  kill()
  process.exit(ready?.result?.value === 'complete' ? 0 : 1)
}
