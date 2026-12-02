/**
 * A claimed drop must also END the drag.
 *
 * 0.1.5 stopped a text-only session from attaching an image it cannot send, by calling `stopPropagation()` on a
 * claimed drop. That event never reaches DSH's own drop handler — which is the only place its drop overlay clears
 * itself. DSH counts `dragenter` in a ref (`dragDepth`) and calls `reset()` from two places: its own `drop` handler,
 * and a `dragend` listener. A drag that begins outside the page (a file manager window) produces **no `dragend` in
 * the page**, so after a claimed drop nothing ever cleared the counter: `dragActive` stayed true, the "Drag images
 * here to add them" backdrop covered the window, and the composer looked frozen. Reported by the operator as
 * "I drag an image and it freezes, it doesn't load".
 *
 * The fix is not to stop claiming — a text-only route still must not attach the file. It is to retire the drag
 * ourselves, through the harness's own recovery path (`dragend` → its `reset`, which ignores its argument).
 *
 * The last test here is deliberately coupled to DSH's internals: the fix depends on that reset path existing, so a
 * DSH upgrade that moves it must fail loudly instead of silently reintroducing a frozen page.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { homedir } from 'node:os'

const client = await readFile(new URL('../lib/client.js', import.meta.url), 'utf8')

function between(source, from, to) {
  const start = source.indexOf(from)
  assert.notEqual(start, -1, `lib/client.js no longer contains "${from}" — this guard needs rewriting, not deleting`)
  const end = source.indexOf(to, start)
  assert.notEqual(end, -1, `lib/client.js no longer contains "${to}" after "${from}"`)
  return source.slice(start, end)
}

const onDrop = between(client, 'const onDrop = (event) =>', 'const filesFromClipboard')
const claimBranch = onDrop.slice(onDrop.indexOf('if (claimsDrop(canSee, list)) {'))

test('a claimed drop tells the harness the drag ended', () => {
  assert.match(
    onDrop,
    /window\.dispatchEvent\(new Event\('dragend'\)\)/u,
    'a claimed drop must still tell the harness the drag ended, or its overlay stays up over the whole page'
  )
})

test('the reset follows the claim it repairs, inside the same branch', () => {
  assert.ok(claimBranch.length > 0, 'the claim branch is gone from onDrop — rewrite this guard, do not delete it')
  assert.match(
    claimBranch,
    /event\.stopPropagation\(\)/u,
    'the claim branch must stop the event reaching the harness drop handler'
  )
  assert.ok(
    claimBranch.indexOf('stopPropagation') < claimBranch.indexOf('dragend'),
    'the dragend reset must come after the stopPropagation it compensates for, and in the same branch as it'
  )
})

test('an unclaimed (confirmed vision) drop is left entirely to the harness', () => {
  // Nothing may stop, and nothing may fake a drag end, outside the claim branch: on a route that can see images the
  // harness raises and clears its own overlay and attaches the real file.
  const outside = onDrop.slice(0, onDrop.indexOf('if (claimsDrop(canSee, list)) {')) +
    onDrop.slice(onDrop.indexOf('const filesFromClipboard'))
  assert.doesNotMatch(outside, /stopPropagation/u, 'the drop must only be stopped inside the claim branch')
  assert.doesNotMatch(outside, /dragend/u, 'only a claimed drop may retire the drag; otherwise the harness owns it')
  assert.match(
    client,
    /function claimsDrop\(canSee, list\) \{[\s\S]*?canSee === true &&[\s\S]*?list\.every\(\(file\) => ATTACHABLE_IMAGE\.test\(String\(file\.name \?\? ''\)\)\)/u,
    'the claim decision must be universal: every drop is claimed unless the route is confirmed vision AND every file is one of the four attachable image types'
  )
  // The route must come from the model directory (the composer selection), not from a stale mount-time snapshot —
  // and the decision itself is taken against the CURRENT route's cached answer.
  assert.match(
    client,
    /const route = routeRef\.current[\s\S]*?const canSee = route === null \? undefined : canSeeByKey\.current\[keyOf\(route\)\]/u,
    'the drop must decide against the route selected when it happens, not one captured at mount'
  )
})

test('the listeners that claim are capture-phase, ahead of the harness document listeners', () => {
  // The harness registers its drag handlers on `document` in the bubble phase. Only a capture listener on `window`
  // can stop the event before it reaches them — that ordering is the whole mechanism, so it is asserted.
  for (const type of ['dragenter', 'dragover', 'dragleave', 'drop']) {
    assert.match(
      client,
      new RegExp(`window\\.addEventListener\\('${type}', \\w+, true\\)`, 'u'),
      `the ${type} listener must stay capture-phase on window, or a claimed drop reaches the harness`
    )
  }
})

test('DSH still clears its drop overlay on dragend — the mechanism this fix relies on', (t) => {
  const candidates = [
    join(homedir(), '.dsh', 'profiles', 'web', 'node_modules', '@deepseek-ai', 'dsh-client-ui-attachment', 'lib', 'client.js'),
    join(homedir(), '.dsh', 'profiles', 'web', 'node_modules', '@deepseek-ai', 'dsh', 'node_modules', '@deepseek-ai', 'dsh-client-ui-attachment', 'lib', 'client.js'),
    join(dirname(process.execPath), '..', 'lib', 'node_modules', '@deepseek-ai', 'dsh', 'node_modules', '@deepseek-ai', 'dsh-client-ui-attachment', 'lib', 'client.js'),
  ]
  const found = candidates.find((path) => existsSync(path))
  if (found === undefined) {
    t.skip('no DSH installation on this machine — nothing to read the overlay mechanism from')
    return
  }
  return readFile(found, 'utf8').then((harness) => {
    assert.match(
      harness,
      /window\.addEventListener\("dragend", reset\)/u,
      `DSH no longer clears its drop overlay on dragend (${found}) — re-derive how a claimed drop is retired: ` +
      'without it the overlay stays up and the composer reads as frozen'
    )
    assert.match(
      harness,
      /const reset = \(\) => \{/u,
      'DSH\'s drag reset now consumes its event, so a synthetic dragend may no longer satisfy it'
    )
    const calls = harness.match(/reset\(\)/gu) ?? []
    assert.ok(
      calls.length >= 2,
      'DSH calls reset() from fewer places than expected — the drop handler may no longer clear the overlay'
    )
  })
})
