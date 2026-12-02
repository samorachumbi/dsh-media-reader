/**
 * The client entry must DECLARE the services it reads and never fail silently.
 *
 * Measured 2026-12-01 on DSH 0.2.2-rc.5: host routes answered, tools worked in a real turn, and the composer drop
 * chip never rendered — with no console error. The 0.2.x client runtime wires services through the entry's
 * declared `inject` list; our entry used a bare `ctx.get('slots')` with a silent `return`, so `apply()` no-opped.
 * This guard loads the real client module through its module-loader seam and asserts the declaration, the mount,
 * and the loud failure — so a mutation that deletes `exports.inject` must fail here, not in a browser.
 */
import test from 'node:test'
import assert from 'node:assert/strict'

async function loadClient() {
  let spec = null
  globalThis.window = {
    __ModuleLoader__: {
      load: (loaded) => { spec = loaded }
    }
  }
  const url = new URL('../lib/client.js', import.meta.url).href + '?t=' + Date.now()
  await import(url)
  assert.ok(spec !== null, 'lib/client.js must register through window.__ModuleLoader__.load')
  const requireStub = (name) => (name === 'react' ? { createElement: () => null } : {})
  const exports = spec.factory(requireStub)
  return exports
}

/** A recording double for the slots service, and a ctx whose effect runs synchronously so the mount is observable. */
function ctxWith(options) {
  const recorded = []
  const slots = {
    inject: (slot, fn) => { recorded.push(slot); fn() },
    register: (meta, component) => { recorded.push(meta); return () => {} }
  }
  const ctx = {
    effect: (fn) => { fn(); return () => {} },
    get: (name) => (name === 'slots' ? options?.slotsViaGet : undefined),
    ...options?.extra
  }
  if (options?.slotsProp) ctx.slots = slots
  if (options?.injectFn) ctx.inject = (deps, cb) => { recorded.push(deps); cb({ slots }) }
  return { ctx, recorded }
}

test('the entry declares inject: [slots] — the declaration is what the 0.2.x runtime reads', async () => {
  const exports = await loadClient()
  assert.ok(Array.isArray(exports.inject), 'exports.inject must exist')
  assert.ok(exports.inject.includes('slots'), 'exports.inject must declare slots, or 0.2.x never wires the service and the chip never mounts')
  assert.ok(exports.inject.includes('modelDirectories'), 'exports.inject must declare modelDirectories, or the client cannot see the selected model and claims every drop')
  assert.equal(typeof exports.apply, 'function', 'exports.apply must remain the entry point')
})

test('a ctx with ctx.slots mounts into conversation.input.left', async () => {
  const exports = await loadClient()
  const { ctx, recorded } = ctxWith({ slotsProp: true })
  exports.apply(ctx)
  assert.ok(recorded.includes('conversation.input.left'), 'the mount must inject into conversation.input.left')
})

test('a 0.2.x ctx that defers services through ctx.inject mounts when the scope resolves', async () => {
  const exports = await loadClient()
  const { ctx, recorded } = ctxWith({ injectFn: true })
  exports.apply(ctx)
  assert.deepEqual(recorded[0], ['slots'], 'the deferral path must request exactly the slots service')
  assert.ok(recorded.includes('conversation.input.left'), 'the resolved scope must mount the slot')
})

test('the 0.1.x ctx.get path still mounts — the installed harness keeps working', async () => {
  const exports = await loadClient()
  const { ctx, recorded } = ctxWith({ slotsViaGet: { inject: (slot, fn) => { recorded.push(slot); fn() }, register: (m) => { recorded.push(m); return () => {} } } })
  exports.apply(ctx)
  assert.ok(recorded.includes('conversation.input.left'), 'the legacy ctx.get mount must be preserved byte-for-byte')
})

test('a ctx with no slots anywhere warns — never a silent return', async () => {
  const exports = await loadClient()
  const warnings = []
  const originalWarn = console.warn
  console.warn = (message) => { warnings.push(String(message)) }
  try {
    const { ctx } = ctxWith({})
    exports.apply(ctx)
  } finally {
    console.warn = originalWarn
  }
  assert.ok(warnings.length > 0, 'a missing slots service must warn loudly')
  assert.match(warnings[0], /slots service unavailable/u, 'the warning must name the missing service')
})

test('when both ctx.get and ctx.slots exist, the legacy get path wins — 0.1.1 exposes a decoy ctx.slots', async () => {
  const exports = await loadClient()
  const legacy = []
  const decoy = []
  const real = { inject: (slot, fn) => { legacy.push(slot); fn() }, register: (m) => { legacy.push(m); return () => {} } }
  const decoySlots = { inject: (slot, fn) => { decoy.push(slot); fn() }, register: (m) => { decoy.push(m); return () => {} } }
  const ctx = {
    effect: (fn) => { fn(); return () => {} },
    get: (name) => (name === 'slots' ? real : undefined),
    slots: decoySlots
  }
  exports.apply(ctx)
  assert.ok(legacy.includes('conversation.input.left'), 'the mount must go through ctx.get on a host that provides it')
  assert.equal(decoy.length, 0, 'ctx.slots on 0.1.1 is a different object from the real service — mounting the decoy renders no chip')
})

test('the route is read from the model directory, synchronously, at drop time', async () => {
  const { readFile } = await import('node:fs/promises')
  const client = await readFile(new URL('../lib/client.js', import.meta.url), 'utf8')
  assert.match(
    client,
    /directories\.directoryFor\(props\.sessionId\)[\s\S]*?store\.getSnapshot\(\)/u,
    'the selected model must be read from the modelDirectories service — the session object carries no provider/model (measured 2026-12-02)'
  )
  assert.match(
    client,
    /const canSee = route === null \? undefined : canSeeByKey\.current\[keyOf\(route\)\]/u,
    'the drop decision must look up the modality of the CURRENT route, cached per provider/model'
  )
  assert.match(
    client,
    /setInterval\(tick, 1000\)/u,
    'the cache must be kept warm across mid-session model switches, or the first drop after a switch claims'
  )
  assert.doesNotMatch(
    client,
    /if \(typeof provider !== 'string' \|\| typeof model !== 'string'\) return/u,
    'the old silent early-return on a missing header must be gone: it is what made every drop claim'
  )
})
