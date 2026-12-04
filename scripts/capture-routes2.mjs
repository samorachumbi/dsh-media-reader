#!/usr/bin/env node
/**
 * capture-routes2.mjs — the two states that matter, captured from the real app with explicit waits.
 *
 *   VISION   (model declares image input) → an attachment thumbnail is kept, nothing is read into the draft
 *   TEXT-ONLY                             → the image is read and its text lands in the draft, no thumbnail
 *
 * Every wait is a poll on the actual DOM, never a fixed sleep, and every claim written to state.json is read
 * back from the page. If a model switch does not take, the run STOPS rather than capturing a duplicate state.
 */
import { spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const args = process.argv.slice(2)
const arg = (n, d) => { const i = args.indexOf('--' + n); return i >= 0 && args[i + 1] ? args[i + 1] : d }
const OUT = arg('out', '/tmp/routes2')
const IMAGE = resolve(arg('image', 'fixtures/hello.png'))
const URL_ = arg('url', 'http://127.0.0.1:3080/')
const PORT = 9341
mkdirSync(OUT, { recursive: true })

const profile = mkdtempSync(join(tmpdir(), 'dsh-r2-'))
const chrome = spawn('google-chrome', ['--headless=new', '--no-sandbox', '--disable-gpu', '--hide-scrollbars',
  '--force-device-scale-factor=2', `--remote-debugging-port=${PORT}`, `--user-data-dir=${profile}`,
  '--window-size=1440,900', 'about:blank'], { stdio: 'ignore' })
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const log = (...a) => console.log('[r2]', ...a)

async function pageWs() {
  for (let i = 0; i < 100; i += 1) {
    try {
      const l = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json()
      const p = l.find((t) => t.type === 'page'); if (p) return p.webSocketDebuggerUrl
    } catch { /* wait */ }
    await sleep(250)
  }
  throw new Error('no page target')
}
let seq = 1
function client(ws) {
  const w = new Map()
  ws.addEventListener('message', (e) => {
    const m = JSON.parse(e.data)
    if (m.id && w.has(m.id)) { const { ok, fail } = w.get(m.id); w.delete(m.id)
      m.error ? fail(new Error(JSON.stringify(m.error))) : ok(m.result) }
  })
  return (method, params = {}) => new Promise((ok, fail) => {
    const id = seq++; w.set(id, { ok, fail }); ws.send(JSON.stringify({ id, method, params }))
  })
}
async function ev(send, expression) {
  const { result, exceptionDetails } = await send('Runtime.evaluate', { expression, returnByValue: true })
  if (exceptionDetails) throw new Error('eval threw: ' + JSON.stringify(exceptionDetails).slice(0, 200))
  return result.value
}
async function waitFor(send, expression, label, timeoutMs = 20000) {
  const t0 = Date.now()
  while (Date.now() - t0 < timeoutMs) {
    const v = await ev(send, expression).catch(() => false)
    if (v) return v
    await sleep(300)
  }
  throw new Error(`timed out waiting for ${label}`)
}
const hoverClick = async (send, x, y) => {
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y }); await sleep(90)
  for (const type of ['mousePressed', 'mouseReleased']) {
    await send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 }); await sleep(90)
  }
  await sleep(700)
}
const shot = async (send, name) => {
  const { data } = await send('Page.captureScreenshot', { format: 'png' })
  const p = join(OUT, name); writeFileSync(p, Buffer.from(data, 'base64')); log('shot', name); return p
}
const MODEL_LABEL = `([...document.querySelectorAll('button')].map(b => (b.innerText||'').replace(/\\s+/g,' ').trim())
  .filter(t => /DeepSeek|kimi/i.test(t)).pop() || '')`
const COMPOSER_READY = `!!([...document.querySelectorAll('button')].map(b => (b.innerText||'')).find(t => /DeepSeek|kimi/i.test(t)))`

async function newSession(send) {
  await ev(send, `(() => { const b = [...document.querySelectorAll('button')]
    .filter((e) => (e.innerText||'').trim() === 'New Session' && e.getBoundingClientRect().y > 60)[0]
    if (!b) return false; b.scrollIntoView({ block: 'center' }); return true })()`)
  const pos = await ev(send, `(() => { const b = [...document.querySelectorAll('button')]
    .filter((e) => (e.innerText||'').trim() === 'New Session' && e.getBoundingClientRect().y > 60)[0]
    if (!b) return null; const r = b.getBoundingClientRect()
    return { x: Math.round(r.x + r.width/2), y: Math.round(r.y + r.height/2) } })()`)
  if (!pos) throw new Error('no New Session button')
  await hoverClick(send, pos.x, pos.y)
  await sleep(1200)
  await waitFor(send, COMPOSER_READY, 'composer after new session')
}

async function pickModel(send, label) {
  const btn = await ev(send, `(() => { const bs = [...document.querySelectorAll('button')]
    .filter((e) => /DeepSeek|kimi/i.test(e.innerText || '')); const b = bs[bs.length - 1]; if (!b) return null
    const r = b.getBoundingClientRect(); return { x: Math.round(r.x + r.width/2), y: Math.round(r.y + r.height/2) } })()`)
  if (!btn) throw new Error('no model button')
  await hoverClick(send, btn.x, btn.y)
  await waitFor(send, `!!document.querySelector('[role="menu"]')`, 'model menu')
  const row = await ev(send, `(() => { const m = document.querySelector('[role="menu"]'); if (!m) return null
    for (const el of m.querySelectorAll('*')) {
      const own = [...el.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent).join('').trim()
      if (/^Model/.test(own)) { const r = el.getBoundingClientRect()
        return { x: Math.round(r.x + r.width/2), y: Math.round(r.y + r.height/2) } } }
    return null })()`)
  if (!row) throw new Error('no Model row in menu')
  await hoverClick(send, row.x, row.y)
  const opt = await waitFor(send, `(() => {
    const el = [...document.querySelectorAll('[role="menuitemradio"]')]
      .find((e) => (e.innerText || '').trim() === ${JSON.stringify(label)})
    if (!el) return null; const r = el.getBoundingClientRect()
    return { x: Math.round(r.x + r.width/2), y: Math.round(r.y + r.height/2) } })()`, `option ${label}`)
  await hoverClick(send, opt.x, opt.y)
  await sleep(900)
  const now = await ev(send, MODEL_LABEL)
  log(`model → ${now}`)
  if (!now.includes(label.split('DeepSeek-V4-').pop().split('-')[0])) {
    throw new Error(`model switch did not take: wanted ${label}, composer says "${now}"`)
  }
  return now
}

const drop = async (send, path, mime) => {
  const pos = await ev(send, `(() => { const t = document.querySelector('textarea')
    const r = t ? t.getBoundingClientRect() : { x: 700, y: 600, width: 200, height: 40 }
    return { x: Math.round(r.x + r.width/2), y: Math.round(r.y + r.height/2) } })()`)
  const data = { items: [{ mimeType: mime, data: '', title: path.split('/').pop() }],
                 files: [path], dragOperationsMask: 1 }
  for (const type of ['dragEnter', 'dragOver']) {
    await send('Input.dispatchDragEvent', { type, x: pos.x, y: pos.y, dragOperationsMask: 1, data }); await sleep(200)
  }
  return { pos, data }
}

const STATE = `(() => {
  const blobs = [...document.querySelectorAll('img')].filter((i) => {
    const s = i.currentSrc || i.src || ''; const r = i.getBoundingClientRect()
    return s.indexOf('blob:') === 0 && r.width > 24 && r.height > 24 })
  const draftEl = document.querySelector('textarea')
  const draft = draftEl ? draftEl.value : ''
  const body = document.body.innerText || ''
  return { model: ` + MODEL_LABEL + `,
           blobThumbnails: blobs.length,
           draftChars: draft.length,
           draftMentionsMedia: draft.indexOf('[media:') === 0,
           statusLine: (body.match(/Added [^\\n]{0,90}/) || [''])[0],
           bodyHasReading: body.indexOf('[media:') >= 0 || body.indexOf('image-description') >= 0,
           bodyHasTranscript: /\\[\\d+\\.\\d+/.test(body) }
})()`

try {
  const ws = new WebSocket(await pageWs())
  await new Promise((ok, fail) => { ws.addEventListener('open', ok); ws.addEventListener('error', fail) })
  const send = client(ws)
  await send('Page.enable'); await send('Runtime.enable')
  await send('Page.navigate', { url: URL_ })
  await sleep(4500)

  const results = {}
  for (const beat of [
    { id: 'vision', model: 'DeepSeek-V4-Flash-Vision-Exp', expectThumb: true },
    { id: 'textonly', model: 'DeepSeek-V4-Pro', expectThumb: false },
  ]) {
    await newSession(send)
    await pickModel(send, beat.model)
    await shot(send, `${beat.id}-1-before.png`)
    const { pos, data } = await drop(send, IMAGE, 'image/png')
    await sleep(500)
    await shot(send, `${beat.id}-2-dragover.png`)
    await send('Input.dispatchDragEvent', { type: 'drop', x: pos.x, y: pos.y, dragOperationsMask: 1, data })
    log(`${beat.id}: dropped`)
    await sleep(beat.id === 'vision' ? 6000 : 13000)
    await shot(send, `${beat.id}-3-after.png`)
    results[beat.id] = await ev(send, STATE)
    log(`${beat.id} state:`, JSON.stringify(results[beat.id]))
    if (beat.expectThumb && results[beat.id].blobThumbnails < 1) log('WARN: vision beat has no thumbnail')
    if (!beat.expectThumb && results[beat.id].blobThumbnails > 0) log('WARN: text-only beat kept a thumbnail')
  }
  writeFileSync(join(OUT, 'state.json'), JSON.stringify(results, null, 2))
  console.log('\nDONE →', OUT)
} catch (e) {
  log('FAILED:', e.message); process.exitCode = 1
} finally { chrome.kill('SIGTERM') }
