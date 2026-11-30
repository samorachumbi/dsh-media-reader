/**
 * The upload cap exists in THREE places — the client, the host route default, and the profile config — and the
 * client's over-limit guidance derives its number from the client copy. If any copy drifts, the client can either
 * reject files the host would take, or promise a 512 MB limit while the host caps at 128 MB and the note lies.
 * This guard pins the three copies to one another and to the number the guidance actually prints.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

const repo = new URL('..', import.meta.url)
const read = (rel) => readFile(new URL(rel, repo), 'utf8')
const client = await read('lib/client.js')
const route = await read('lib/upload-route.js')
const index = await read('lib/index.js')

const clientBytes = Number((client.match(/const MAX_BYTES = (\d+) \* 1024 \* 1024/u) ?? [])[1])
const routeBytes = Number((route.match(/const DEFAULT_MAX_BYTES = (\d+) \* 1024 \* 1024/u) ?? [])[1])
const indexBytes = Number((index.match(/maxUploadBytes: (\d+) \* 1024 \* 1024/u) ?? [])[1])

test('the three copies of the cap agree', () => {
  assert.ok(Number.isInteger(clientBytes) && clientBytes > 0, 'client.js no longer declares MAX_BYTES')
  assert.ok(Number.isInteger(routeBytes) && routeBytes > 0, 'upload-route.js no longer declares DEFAULT_MAX_BYTES')
  assert.ok(Number.isInteger(indexBytes) && indexBytes > 0, 'index.js no longer declares maxUploadBytes')
  assert.equal(
    clientBytes, routeBytes,
    `the client cap (${clientBytes} MB) and the host default (${routeBytes} MB) must agree, or one side rejects what the other takes`
  )
  assert.equal(
    clientBytes, indexBytes,
    `the client cap (${clientBytes} MB) and the profile config (${indexBytes} MB) must agree`
  )
})

test('the over-limit guidance prints the client cap it enforces', () => {
  // The note tells the operator "the per-file limit is N MB" — N is derived from MAX_BYTES at render time, so this
  // pins the derivation rather than the digits, and a mutation that changes MAX_BYTES without the others is caught
  // by the agreement test above.
  assert.match(
    client,
    /The per-file limit is \$\{Math\.round\(MAX_BYTES \/ \(1024 \* 1024\)\)\} MB/u,
    'the over-limit note must derive its number from the cap it enforces, not from a second literal'
  )
})

test('the host rejects a declared length above its own cap before buffering it', () => {
  assert.match(
    route,
    /declaredLength > maxBytes/u,
    'the host must check content-length against its cap, so an over-limit upload is refused without being buffered'
  )
})

test('the over-limit 413 carries the code the client switches on', async () => {
  const precheck = route.slice(route.indexOf('const declaredLength'), route.indexOf("const name = safeName"))
  assert.match(
    precheck,
    /code: 'UPLOAD_TOO_LARGE'/u,
    'the content-length precheck must carry UPLOAD_TOO_LARGE like the mid-stream overflow, or the client shows generic re-drop advice for a file that will fail identically'
  )
})
