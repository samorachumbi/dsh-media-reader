#!/usr/bin/env node
/**
 * drive-drop-demo.mjs — capture the REAL drop interaction: workspace → model → drop → screenshot.
 *
 * Why this exists: the explainer must show what the product does, not a drawing of it. This drives the
 * running harness through the DevTools Protocol — a genuine file drop (`Input.dispatchDragEvent` with real
 * file paths), a genuine model selection, and screenshots of each state. Nothing is mocked.
 *
 *   node scripts/drive-drop-demo.mjs --file fixtures/hello.png --out /srv/explainer/live [--model Vision]
 *
 * It logs every step so a partial run names exactly where it stopped. It never sends a message.
 */
import { spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const args = process.argv.slice(2)
const arg = (n, d) => { const i = args.indexOf('--' + n); return i >= 0 && args[i + 1] ? args[i + 1] : d }
const URL_ = arg('url', 'http://127.0.0.1:3080/')
const FILE = resolve(arg('file', 'fixtures/hello.png'))
const OUT = arg('out', '/tmp/drop-demo')
const PREFER = arg('model', 'Vision')          // substring match on the model menu label
const WORKSPACE = arg('workspace', 'Video_Image_Voice')
const PORT = Number(arg('port', '9334'))

mkdirSync(OUT, { recursive: true })
const profile = mkdtempSync(join(tmpdir(), 'dsh-demo-'))
const chrome = spawn('google-chrome', [
  '--headless=new', '--no-sandbox', '--disable-gpu', '--hide-scrollbars', '--force-device-scale-factor=2',
  `--remote-debugging-port=${PORT}`, `--user-data-dir=${profile}`,
  '--window-size=1440,900', 'about:blank',
], { stdio: 'ignore' })
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const log = (...a) => console.log('[demo]', ...a)

async function pageWs() {
  for (let i = 0; i < 80; i += 1) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json()
      const p = list.find((t) => t.type === 'page')
      if (p) return p.webSocketDebuggerUrl
    } catch { /* not up */ }
    await sleep(250)
  }
  throw new Error('no page target')
}

let id = 1
function client(ws) {
  const waiting = new Map()
  ws.addEventListener('message', (ev) => {
    const m = JSON.parse(ev.data)
    if (m.id && waiting.has(m.id)) {
      const { ok, fail } = waiting.get(m.id); waiting.delete(m.id)
      m.error ? fail(new Error(JSON.stringify(m.error))) : ok(m.result)
    }
  })
  return (method, params = {}) => new Promise((ok, fail) => {
    const n = id++; waiting.set(n, { ok, fail }); ws.send(JSON.stringify({ id: n, method, params }))
  })
}

const TEXT_OF = (sel) => `(() => {
  const el = [...document.querySelectorAll(${JSON.stringify('button,[role="button"],[role="menuitem"],textarea,input')})]
    .filter((e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 })
    .find((e) => (e.innerText || e.textContent || e.getAttribute('aria-label') || '').includes(${JSON.stringify(sel)}))
  if (!el) return null
  const r = el.getBoundingClientRect()
  return { x: r.x + r.width / 2, y: r.y + r.height / 2, text: (el.innerText || el.textContent || '').trim().slice(0, 60) }
})()`

async function clickText(send, needle, label) {
  const { result } = await send('Runtime.evaluate', { expression: TEXT_OF(needle), returnByValue: true })
  if (!result.value) { log(`SKIP ${label}: no element containing "${needle}"`); return false }
  const { x, y, text } = result.value
  log(`${label}: clicking "${text}" at ${Math.round(x)},${Math.round(y)}`)
  for (const type of ['mousePressed', 'mouseReleased']) {
    await send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 })
    await sleep(60)
  }
  await sleep(900)
  return true
}

async function shot(send, name) {
  const { data } = await send('Page.captureScreenshot', { format: 'png' })
  const path = join(OUT, name)
  writeFileSync(path, Buffer.from(data, 'base64'))
  log('shot →', path)
  return path
}

async function drag(send, phase) {
  const { result } = await send('Runtime.evaluate', {
    expression: `(() => { const t = document.querySelector('textarea'); const r = t ? t.getBoundingClientRect()
      : { x: 600, y: 700, width: 300, height: 40 }
      return { x: r.x + r.width / 2, y: r.y + r.height / 2 } })()`, returnByValue: true })
  const { x, y } = result.value
  await send('Input.dispatchDragEvent', {
    type: phase, x, y, dragOperationsMask: 1,
    data: { items: [{ mimeType: 'image/png', data: '', title: FILE.split('/').pop() }],
            files: [FILE], dragOperationsMask: 1 },
  })
  log(`drag ${phase} at ${Math.round(x)},${Math.round(y)} with ${FILE}`)
}

const STATE = `(() => {
  const txt = document.body.innerText || ''
  const thumbs = [...document.querySelectorAll('img')].filter((i) => i.getBoundingClientRect().width > 8).length
  const draft = document.querySelector('textarea')?.value || ''
  const added = (txt.match(/Added [^\\n]{0,80}/) || [''])[0]
  const mediaBlock = /\\[media:/.test(txt)
  return { thumbs, draftLen: draft.length, draftHead: draft.slice(0, 120), added, mediaBlock }
})()`

try {
  const ws = new WebSocket(await pageWs())
  await new Promise((ok, fail) => { ws.addEventListener('open', ok); ws.addEventListener('error', fail) })
  const send = client(ws)
  await send('Page.enable'); await send('Runtime.enable')
  await send('Page.navigate', { url: URL_ })
  await sleep(4500)
  await shot(send, '01-app.png')

  // 1. a new session, then a workspace (the composer refuses to take input before a workspace exists)
  await clickText(send, 'New Session', 'new session')
  await sleep(800)
  if (!(await clickText(send, 'Choose workspace', 'workspace picker'))) {
    await clickText(send, WORKSPACE, 'workspace (direct)')
  }
  await sleep(600)
  await clickText(send, WORKSPACE, `workspace "${WORKSPACE}"`)
  await sleep(1500)
  await shot(send, '02-composer.png')

  // 2. pick the vision model
  const { result: modelBtn } = await send('Runtime.evaluate', {
    expression: `(() => { const b = [...document.querySelectorAll('button')].find((e) =>
      /DeepSeek/i.test(e.innerText || '')); if (!b) return null
      const r = b.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2, text: b.innerText } })()`,
    returnByValue: true })
  if (modelBtn.value) {
    log('model selector:', modelBtn.value.text)
    for (const type of ['mousePressed', 'mouseReleased']) {
      await send('Input.dispatchMouseEvent', { type, x: modelBtn.value.x, y: modelBtn.value.y, button: 'left', clickCount: 1 })
      await sleep(80)
    }
    await sleep(900)
    await shot(send, '03-model-menu.png')
    await clickText(send, PREFER, `model "${PREFER}"`)
    await sleep(1200)
    await shot(send, '04-model-set.png')
  } else {
    log('SKIP model selection: no DeepSeek model button found')
  }

  // 3. the drop itself: enter → over (screenshot the affordance) → drop
  await drag(send, 'dragEnter')
  await drag(send, 'dragOver')
  await sleep(400)
  await shot(send, '05-dragover.png')
  await drag(send, 'drop')
  await sleep(12000)                     // let the plugin read the file
  await shot(send, '06-after-drop.png')
  const { result: state } = await send('Runtime.evaluate', { expression: STATE, returnByValue: true })
  log('state after drop:', JSON.stringify(state.value))
  writeFileSync(join(OUT, 'state.json'), JSON.stringify(state.value, null, 2))
  console.log('\nDONE — inspect the shots in', OUT)
} catch (error) {
  log('FAILED:', error.message)
  process.exitCode = 1
} finally {
  chrome.kill('SIGTERM')
}
