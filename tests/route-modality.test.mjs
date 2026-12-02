/**
 * Route-aware claiming — the fix for "the image is read, but pressing Enter fails".
 *
 * The client half must decide, synchronously, whether to CLAIM a dropped file. Claiming costs a vision route its
 * native image block (cosmetic: the reading is still inserted). Not claiming on a text-only route makes the message
 * UNSENDABLE, because the harness attaches the image and the adapter answers "The current model does not support
 * image". So unknown must claim, and only a confirmed `true` may propagate.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { resolveRouteModality } from '../lib/route.js'

const repo = new URL('..', import.meta.url)
const client = await readFile(new URL('lib/client.js', repo), 'utf8')

const ctxWith = (llm) => ({ get: (name) => (name === 'llm' ? llm : undefined) })

test('a text-only route reports canSeeImages false', async () => {
  const verdict = await resolveRouteModality(ctxWith({ resolveModelInfo: async () => ({ inputModalities: ['text'] }) }), 'deepseek-official', 'deepseek-v4-flash')
  assert.equal(verdict.canSeeImages, false)
  assert.deepEqual(verdict.inputModalities, ['text'])
})

test('a vision route reports canSeeImages true', async () => {
  const verdict = await resolveRouteModality(ctxWith({ resolveModelInfo: async () => ({ inputModalities: ['text', 'image'] }) }), 'deepseek-official', 'deepseek-v4-flash-vision-exp')
  assert.equal(verdict.canSeeImages, true)
})

test('an unresolvable route is null, never a guessed boolean', async () => {
  assert.equal((await resolveRouteModality(ctxWith({ resolveModelInfo: async () => { throw new Error('no such model') } }), 'p', 'm')).canSeeImages, null)
  assert.equal((await resolveRouteModality(ctxWith(undefined), 'p', 'm')).canSeeImages, null)
  assert.equal((await resolveRouteModality(ctxWith({ resolveModelInfo: async () => ({ inputModalities: ['text'] }) }), '', '')).canSeeImages, null)
  assert.equal((await resolveRouteModality(ctxWith({ resolveModelInfo: async () => ({}) }), 'p', 'm')).canSeeImages, false,
    'a model that declares no modalities cannot see images — that is a fact, not an unknown')
})

test('the client claims unless the route is CONFIRMED capable', () => {
  // The rule is one line and it is load-bearing; a mutation that flips it must fail this test.
  assert.match(client, /function shouldClaim\(canSee\) \{\s*return canSee !== true;?\s*\}/u,
    'shouldClaim must treat null and false alike: only a confirmed true may let the harness attach the file')
  assert.match(
    client,
    /const canSee = route === null \? undefined : canSeeByKey\.current\[keyOf\(route\)\][\s\S]*?if \(claimsDrop\(canSee, list\)\) \{[\s\S]*?event\.stopPropagation\(\)/u,
    'the drop handler must consult the universal claim rule — which itself consults the route — before deciding'
  )
})

test('the client asks the host once per selected model and treats a failed ask as unknown', () => {
  assert.match(client, /\/media-reader\/route\?provider=/u, 'the client must ask the host, which owns the modality data')
  // The cache is keyed per provider/model, so switching models cannot inherit the previous answer; an unknown key
  // is undefined, and claimsDrop(undefined, ...) claims — the safe direction.
  assert.match(client, /keyOf = \(route\) => \(route === null \? null : route\.provider \+ '\/' \+ route\.model\)/u,
    'the modality cache must be keyed by provider/model, or a model switch inherits the old answer')
  assert.match(client, /pendingKeys\.current\[key\] === true/u, 'an ask already in flight must not be duplicated on every tick')
  assert.match(client, /catch\(\(\) => \{ \/\* stays unknown, which claims \*\/ \}\)/u,
    'a failed request must stay unknown rather than assume the route is capable')
})

test('a claimed media drop says so, instead of looking like a normal attachment', () => {
  assert.match(client, /read on this route, no image attachment sent/u,
    'the status must say when the attachment was deliberately withheld, or the behaviour looks like a bug')
})
