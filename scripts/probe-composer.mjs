#!/usr/bin/env node
/**
 * probe-composer.mjs — find the selectors needed to drive the REAL DSH composer by CDP.
 *
 * No guessing: it launches its own Chrome against the running harness (127.0.0.1:3080), dumps the
 * composer's interactive elements (textbox, model selector, buttons) with their accessible text, and
 * exits. Nothing is typed, nothing is dropped, no session is touched beyond the app rendering.
 *
 *   node scripts/probe-composer.mjs [--url http://127.0.0.1:3080/] [--out /tmp/composer-probe.json]
 */
import { spawn } from 'node:child_process'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const args = process.argv.slice(2)
const arg = (name, dflt) => {
  const i = args.indexOf('--' + name)
  return i >= 0 && args[i + 1] ? args[i + 1] : dflt
}
const URL_ = arg('url', 'http://127.0.0.1:3080/')
const OUT = arg('out', '/tmp/composer-probe.json')
const PORT = 9333

const profile = mkdtempSync(join(tmpdir(), 'dsh-probe-'))
const chrome = spawn('google-chrome', [
  '--headless=new', '--no-sandbox', '--disable-gpu', '--hide-scrollbars',
  `--remote-debugging-port=${PORT}`, `--user-data-dir=${profile}`,
  '--window-size=1280,900', 'about:blank',
], { stdio: 'ignore' })

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

async function cdpTarget() {
  for (let i = 0; i < 60; i += 1) {
    try {
      const res = await fetch(`http://127.0.0.1:${PORT}/json/list`)
      const list = await res.json()
      const page = list.find((t) => t.type === 'page')
      if (page) return page.webSocketDebuggerUrl
    } catch { /* not up yet */ }
    await sleep(250)
  }
  throw new Error('chrome never exposed a page target')
}

let nextId = 1
function makeClient(ws) {
  const pending = new Map()
  ws.addEventListener('message', (ev) => {
    const msg = JSON.parse(ev.data)
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id)
      pending.delete(msg.id)
      msg.error ? reject(new Error(JSON.stringify(msg.error))) : resolve(msg.result)
    }
  })
  return (method, params = {}) => new Promise((resolve, reject) => {
    const id = nextId++
    pending.set(id, { resolve, reject })
    ws.send(JSON.stringify({ id, method, params }))
  })
}

const DUMP = `(() => {
  const txt = (el) => (el.innerText || el.textContent || '').trim().replace(/\\s+/g, ' ').slice(0, 80)
  const vis = (el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 }
  const buttons = [...document.querySelectorAll('button, [role="button"], [aria-haspopup]')]
    .filter(vis).map((el) => ({
      tag: el.tagName.toLowerCase(),
      text: txt(el),
      aria: el.getAttribute('aria-label') || '',
      haspopup: el.getAttribute('aria-haspopup') || '',
      cls: (el.className || '').toString().slice(0, 60),
      testid: el.getAttribute('data-testid') || '',
    })).filter((b) => b.text || b.aria)
  const inputs = [...document.querySelectorAll('textarea, [contenteditable="true"], input[type="text"]')]
    .filter(vis).map((el) => ({
      tag: el.tagName.toLowerCase(),
      ph: el.getAttribute('placeholder') || el.getAttribute('aria-label') || '',
      testid: el.getAttribute('data-testid') || '',
      cls: (el.className || '').toString().slice(0, 60),
    }))
  const modelish = [...document.querySelectorAll('*')]
    .filter((el) => vis(el) && el.children.length === 0 && /deepseek/i.test(el.textContent || ''))
    .map((el) => ({ text: txt(el), cls: (el.className || '').toString().slice(0, 60) }))
  return { title: document.title, url: location.href, buttons, inputs, modelish }
})()`

try {
  const wsUrl = await cdpTarget()
  const ws = new WebSocket(wsUrl)
  await new Promise((res, rej) => { ws.addEventListener('open', res); ws.addEventListener('error', rej) })
  const send = makeClient(ws)
  await send('Page.enable')
  await send('Runtime.enable')
  await send('Page.navigate', { url: URL_ })
  await sleep(4000)
  const { result } = await send('Runtime.evaluate', { expression: DUMP, returnByValue: true })
  writeFileSync(OUT, JSON.stringify(result.value, null, 2))
  const v = result.value
  console.log('title:', v.title)
  console.log('url  :', v.url)
  console.log('\ninputs (composer candidates):')
  for (const i of v.inputs) console.log('  ', JSON.stringify(i))
  console.log('\nbuttons (model selector lives here):')
  for (const b of v.buttons.slice(0, 25)) console.log('  ', JSON.stringify(b))
  console.log('\nmodel-ish text nodes:')
  for (const m of v.modelish.slice(0, 10)) console.log('  ', JSON.stringify(m))
  console.log('\nfull dump →', OUT)
} finally {
  chrome.kill('SIGTERM')
}
