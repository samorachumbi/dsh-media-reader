#!/usr/bin/env node
/**
 * drive-routes.mjs — capture the SAME drop on both routes, and a non-image file, from the real app.
 *
 * Beat A: vision chat  (model declares image input)  → expect an attachment thumbnail, no reading
 * Beat B: text-only chat                             → expect the reading in the draft, no thumbnail
 * Beat C: text-only chat + a video file              → expect a transcript
 *
 * Every state is read back from the DOM and written to state-N.json, so the claim in the video is the
 * claim the app made, not the claim this script wanted.
 */
import { spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const args = process.argv.slice(2)
const arg = (n, d) => { const i = args.indexOf('--' + n); return i >= 0 && args[i + 1] ? args[i + 1] : d }
const URL_ = arg('url', 'http://127.0.0.1:3080/')
const OUT = arg('out', '/tmp/routes')
const IMAGE = resolve(arg('image', 'fixtures/hello.png'))
const VIDEO = resolve(arg('video', 'fixtures/talking.mp4'))
const PORT = Number(arg('port', '9335'))
mkdirSync(OUT, { recursive: true })

const profile = mkdtempSync(join(tmpdir(), 'dsh-routes-'))
const chrome = spawn('google-chrome', [
  '--headless=new', '--no-sandbox', '--disable-gpu', '--hide-scrollbars', '--force-device-scale-factor=2',
  `--remote-debugging-port=${PORT}`, `--user-data-dir=${profile}`, '--window-size=1440,900', 'about:blank',
], { stdio: 'ignore' })
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const log = (...a) => console.log('[routes]', ...a)

async function pageWs() {
  for (let i = 0; i < 80; i += 1) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json()
      const p = list.find((t) => t.type === 'page'); if (p) return p.webSocketDebuggerUrl
    } catch { /* wait */ }
    await sleep(250)
  }
  throw new Error('no page target')
}
let seq = 1
function client(ws) {
  const wait = new Map()
  ws.addEventListener('message', (ev) => {
    const m = JSON.parse(ev.data)
    if (m.id && wait.has(m.id)) {
      const { ok, fail } = wait.get(m.id); wait.delete(m.id)
      m.error ? fail(new Error(JSON.stringify(m.error))) : ok(m.result)
    }
  })
  return (method, params = {}) => new Promise((ok, fail) => {
    const n = seq++; wait.set(n, { ok, fail }); ws.send(JSON.stringify({ id: n, method, params }))
  })
}
async function evaluate(send, expression) {
  const { result } = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
  return result.value
}
const CENTER = (needle, selector = 'button,[role="button"],[role="menuitem"],[role="option"],li,div') => `(() => {
  const ok = [...document.querySelectorAll(${JSON.stringify(selector)})].filter((e) => {
    const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 })
  const el = ok.find((e) => ((e.innerText || e.textContent || '') + ' ' + (e.getAttribute('aria-label') || ''))
    .match(${needle}))
  if (!el) return null
  const r = el.getBoundingClientRect()
  return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2),
           text: ((el.innerText || el.textContent || '').trim().slice(0, 70)) }
})()`
async function click(send, needle, label, selector) {
  const hit = await evaluate(send, CENTER(needle, selector))
  if (!hit) { log(`SKIP ${label} (/${needle}/)`); return false }
  log(`${label}: "${hit.text}" @ ${hit.x},${hit.y}`)
  for (const type of ['mousePressed', 'mouseReleased']) {
    await send('Input.dispatchMouseEvent', { type, x: hit.x, y: hit.y, button: 'left', clickCount: 1 })
    await sleep(70)
  }
  await sleep(900); return true
}
async function shot(send, name) {
  const { data } = await send('Page.captureScreenshot', { format: 'png' })
  const p = join(OUT, name); writeFileSync(p, Buffer.from(data, 'base64')); log('shot →', p); return p
}
async function dropFile(send, path, mime) {
  const pos = await evaluate(send, `(() => { const t = document.querySelector('textarea'); const r = t
    ? t.getBoundingClientRect() : { x: 700, y: 600, width: 200, height: 40 }
    return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) } })()`)
  const data = { items: [{ mimeType: mime, data: '', title: path.split('/').pop() }],
                 files: [path], dragOperationsMask: 1 }
  for (const type of ['dragEnter', 'dragOver']) {
    await send('Input.dispatchDragEvent', { type, x: pos.x, y: pos.y, dragOperationsMask: 1, data })
    await sleep(150)
  }
  await sleep(500)
  await shot(send, `dragover-${path.split('/').pop()}.png`)
  await send('Input.dispatchDragEvent', { type: 'drop', x: pos.x, y: pos.y, dragOperationsMask: 1, data })
  log('dropped', path.split('/').pop())
}
const STATE = `(() => {
  const txt = document.body.innerText || ''
  // An attachment thumbnail is a BLOB-backed image (a dropped file rendered locally). UI icons are not.
  const blobs = [...document.querySelectorAll('img')].filter((i) => {
    const src = i.currentSrc || i.src || ''
    const r = i.getBoundingClientRect()
    return /^blob:/i.test(src) && r.width > 24 && r.height > 24
  })
  const draft = document.querySelector('textarea')?.value || ''
  const model = ([...document.querySelectorAll('button')].map((b) => (b.innerText || '').replace(/\s+/g, ' ').trim())
    .filter((t) => /DeepSeek|kimi/i.test(t)).pop() || '')
  return {
    model,
    attachmentThumbnails: blobs.length,
    thumbnails: blobs.map((i) => Math.round(i.getBoundingClientRect().width) + 'x' +
      Math.round(i.getBoundingClientRect().height)),
    draftLen: draft.length,
    draftHead: draft.slice(0, 80).replace(/\n/g, ' \u23ce '),
    statusLine: (txt.match(/(Added|NOT READ)[^\n]{0,90}/) || [''])[0],
    hasReading: /\[media:/.test(txt),
    transcriptish: /\[\d+\.\d+[\u2013-]\d+\.\d+\]|realTimeFactor/.test(txt),
  }
})()`

async function newSession(send) {
  const hit = await evaluate(send, `(() => { const b = [...document.querySelectorAll('button')]
    .filter((e) => (e.innerText || '').trim() === 'New Session' && e.getBoundingClientRect().y > 60)[0]
    if (!b) return null; const r = b.getBoundingClientRect()
    return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) } })()`)
  if (!hit) { log('SKIP new session'); return }
  for (const type of ['mousePressed', 'mouseReleased']) {
    await send('Input.dispatchMouseEvent', { type, x: hit.x, y: hit.y, button: 'left', clickCount: 1 })
    await sleep(70)
  }
  await sleep(2000)
}
async function mouseClick(send, x, y) {
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y })   // menus need the hover first
  await sleep(80)
  for (const type of ['mousePressed', 'mouseReleased']) {
    await send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 })
    await sleep(70)
  }
  await sleep(700)
}

async function modelLabel(send) {
  return evaluate(send, `([...document.querySelectorAll('button')].map((b) => b.innerText || '')
    .find((t) => /DeepSeek|kimi/i.test(t)) || '').replace(/\\s+/g, ' ')`)
}

async function setModel(send, exactLabel) {
  // 1. open the composer's model picker (the compact button in the composer row)
  const btn = await evaluate(send, `(() => { const bs = [...document.querySelectorAll('button')]
    .filter((e) => /DeepSeek|kimi/i.test(e.innerText || ''))
    const b = bs[bs.length - 1]; if (!b) return null
    const r = b.getBoundingClientRect(); return { x: Math.round(r.x + r.width / 2),
      y: Math.round(r.y + r.height / 2) } })()`)
  if (!btn) { log('SKIP setModel: no model button'); return false }
  await mouseClick(send, btn.x, btn.y)

  // 2. the "Model" row inside the menu panel (its own text node starts with Model)
  const row = await evaluate(send, `(() => { const menu = document.querySelector('[role="menu"]')
    if (!menu) return null
    for (const el of menu.querySelectorAll('*')) {
      const own = [...el.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent).join('').trim()
      if (/^Model\\b/.test(own)) { const r = el.getBoundingClientRect()
        return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) } }
    }
    return null })()`)
  if (!row) { log('SKIP setModel: no Model row'); return false }
  await mouseClick(send, row.x, row.y)

  // 3. the model itself is a menuitemradio
  const opt = await evaluate(send, `(() => { const el = [...document.querySelectorAll('[role="menuitemradio"]')]
    .find((e) => (e.innerText || '').trim() === ${JSON.stringify(exactLabel)})
    if (!el) return null; const r = el.getBoundingClientRect()
    return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) } })()`)
  if (!opt) { log('SKIP setModel: option not found:', exactLabel); return false }
  await mouseClick(send, opt.x, opt.y)
  await sleep(1400)
  const now = await modelLabel(send)
  log('model now:', now)
  if (!now.includes(exactLabel.replace('DeepSeek-V4-', '').split('-')[0]) && !now.includes(exactLabel)) {
    log(`WARN: model label "${now}" does not look like ${exactLabel}`)
  }
  return now.includes('Vision') || now.includes(exactLabel.split('-').pop())
}

try {
  const ws = new WebSocket(await pageWs())
  await new Promise((ok, fail) => { ws.addEventListener('open', ok); ws.addEventListener('error', fail) })
  const send = client(ws)
  await send('Page.enable'); await send('Runtime.enable')
  await send('Page.navigate', { url: URL_ }); await sleep(4500)

  // ---- Beat A: vision chat, image drop
  await newSession(send)
  const aOk = await setModel(send, 'DeepSeek-V4-Flash-Vision-Exp')
  log('A model set:', aOk)
  await shot(send, 'A1-vision-composer.png')
  await dropFile(send, IMAGE, 'image/png')
  await sleep(9000)
  await shot(send, 'A2-vision-after-drop.png')
  writeFileSync(join(OUT, 'state-A.json'), JSON.stringify(await evaluate(send, STATE), null, 2))
  log('A state:', JSON.stringify(await evaluate(send, STATE)))

  // ---- Beat B: text-only chat, same image
  await newSession(send)
  await setModel(send, 'DeepSeek-V4-Pro')
  await shot(send, 'B1-textonly-composer.png')
  await dropFile(send, IMAGE, 'image/png')
  await sleep(12000)
  await shot(send, 'B2-textonly-after-drop.png')
  writeFileSync(join(OUT, 'state-B.json'), JSON.stringify(await evaluate(send, STATE), null, 2))
  log('B state:', JSON.stringify(await evaluate(send, STATE)))

  // ---- Beat C: text-only chat, a video file
  await newSession(send)
  await setModel(send, 'DeepSeek-V4-Pro')
  await shot(send, 'C1-video-composer.png')
  await dropFile(send, VIDEO, 'video/mp4')
  await sleep(45000)
  await shot(send, 'C2-video-after-drop.png')
  writeFileSync(join(OUT, 'state-C.json'), JSON.stringify(await evaluate(send, STATE), null, 2))
  log('C state:', JSON.stringify(await evaluate(send, STATE)))
  console.log('\nDONE →', OUT)
} catch (e) {
  log('FAILED:', e.message); process.exitCode = 1
} finally { chrome.kill('SIGTERM') }
