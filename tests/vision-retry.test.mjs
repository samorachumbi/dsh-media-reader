/**
 * An empty answer from the vision route is intermittent, so it must be retried — and a claimed drop that fails
 * must never leave the draft empty.
 *
 * Measured 2026-11-29: the same image bytes posted to `/media-reader/ingest` twice returned HTTP 200 and then
 * HTTP 422 `VISION_EMPTY`. One attempt was therefore throwing away readable images, and because a text-only route
 * claims the drop (no attachment is created), the operator was left with neither the reading nor the image.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { describeImageAttachment } from '../lib/describe.js'

const route = { provider: 'deepseek-official', model: 'deepseek-v4-flash-vision-exp' }
const attachment = { id: 'attachment-1', kind: 'image', mimeType: 'image/png', byteLength: 169 }
const ctxWith = (llm) => ({ get: (name) => (name === 'llm' ? llm : undefined) })

/** A turn that returns no answer text — what the flaky route does: it reasons, then stops. */
const emptyTurn = async function* () {
  yield { type: 'reasoning-delta', index: 0, text: 'considering the image' }
  yield { type: 'finish', reason: { kind: 'normal' } }
}

const textTurn = (text) => async function* () {
  yield { type: 'text-delta', index: 1, text }
  yield { type: 'finish', reason: { kind: 'normal' } }
}

const scripted = (turns) => {
  const calls = []
  return {
    calls,
    stream(request) {
      calls.push(request)
      const turn = turns[Math.min(calls.length - 1, turns.length - 1)]
      return turn(request)
    }
  }
}

test('one empty answer is retried instead of being treated as a verdict', async () => {
  const llm = scripted([emptyTurn, textTurn('A red square with a thin black border.')])
  const result = await describeImageAttachment(ctxWith(llm), attachment, route)
  assert.equal(llm.calls.length, 2, 'the first empty answer must be retried, not treated as a verdict')
  assert.equal(result.attempts, 2)
  assert.match(result.text, /red square/u)
})

test('persistent emptiness fails loudly, naming every attempt and what came back', async () => {
  const llm = scripted([emptyTurn])
  await assert.rejects(
    () => describeImageAttachment(ctxWith(llm), attachment, route, { timeoutMs: 5000 }),
    (error) => {
      assert.equal(error.code, 'VISION_EMPTY')
      assert.match(error.message, /3 consecutive attempts/u, 'the error must say how many attempts were made')
      assert.match(error.message, /reasoning/u, 'the error must say what the attempts actually returned')
      assert.match(error.message, /refusing to invent/u)
      return true
    }
  )
  assert.equal(llm.calls.length, 3, 'the default is three attempts')
})

test('a transport failure is reported at once, not retried', async () => {
  const llm = {
    calls: 0,
    stream() {
      this.calls += 1
      throw new Error('socket hang up')
    }
  }
  await assert.rejects(
    () => describeImageAttachment(ctxWith(llm), attachment, route),
    (error) => {
      assert.equal(error.code, 'VISION_FAILED')
      assert.match(error.message, /socket hang up/u)
      return true
    }
  )
  assert.equal(llm.calls, 1, 'retrying a hard failure would only multiply the wait')
})

test('a caller abort is not retried', async () => {
  const controller = new AbortController()
  controller.abort()
  const llm = scripted([emptyTurn, emptyTurn, emptyTurn])
  await assert.rejects(
    () => describeImageAttachment(ctxWith(llm), attachment, route, { signal: controller.signal }),
    (error) => {
      assert.equal(error.code, 'VISION_ABORTED')
      return true
    }
  )
})

test('the attempt count is configurable', async () => {
  const llm = scripted([emptyTurn])
  await assert.rejects(
    () => describeImageAttachment(ctxWith(llm), attachment, route, { attempts: 2 }),
    (error) => {
      assert.match(error.message, /2 consecutive attempts/u)
      return true
    }
  )
  assert.equal(llm.calls.length, 2)
})

test('the client puts a failed read into the draft, where it cannot be missed', async () => {
  const client = await readFile(new URL('../lib/client.js', import.meta.url), 'utf8')
  const failure = client.slice(client.indexOf('} catch (error) {', client.indexOf('async function processFiles')))
  const branch = failure.slice(0, failure.indexOf('} finally'))

  assert.match(
    branch,
    /appendToDraft\(/u,
    'a failed read on a claimed drop must write into the draft, not only into a status line'
  )
  assert.match(branch, /NOT READ/u, 'the draft entry must say plainly that nothing was read')
  assert.match(
    branch,
    /not attached/u,
    'the draft entry must say the file was not attached, so the operator knows why there is no image'
  )
  assert.doesNotMatch(
    branch,
    /result\.text/u,
    'the failure path must never write reading text — there is none, and inventing one is the whole prohibition'
  )
})

test('the client retries the transient code itself, so a stale host half still recovers', async () => {
  const client = await readFile(new URL('../lib/client.js', import.meta.url), 'utf8')
  assert.match(
    client,
    /const TRANSIENT_CODES = \['VISION_EMPTY'\]/u,
    "the client must name VISION_EMPTY as transient — it is the one failure measured to be intermittent"
  )
  assert.match(client, /const UPLOAD_ATTEMPTS = 2/u, 'the client must make more than one upload attempt')
  const uploadOne = client.slice(client.indexOf('async function uploadOne'), client.indexOf('function appendToDraft'))
  assert.match(
    uploadOne,
    /if \(!TRANSIENT_CODES\.includes\(error\?\.code\)\) throw error/u,
    'a hard failure must be reported at once, not retried'
  )
  assert.match(uploadOne, /return await uploadOnce\(file\)/u, 'the retry loop must call the single-attempt upload')
  assert.match(
    client,
    /error\.code = typeof payload\.code === 'string'/u,
    'the thrown error must carry the host code, or nothing can decide what is transient'
  )
})

test('over-limit guidance names the limit instead of advising a re-drop that fails identically', async () => {
  const client = await readFile(new URL('../lib/client.js', import.meta.url), 'utf8')
  const uploadOne = client.slice(client.indexOf('async function uploadOne'), client.indexOf('function appendToDraft'))
  assert.match(
    uploadOne,
    /over\.code = 'UPLOAD_TOO_LARGE'/u,
    'the over-limit error must carry the host code, or the guidance cannot know which advice is true'
  )
  const catchBlock = client.slice(client.indexOf('} catch (error) {', client.indexOf('async function processFiles')))
  assert.match(catchBlock, /overLimit = error\?\.code === 'UPLOAD_TOO_LARGE'/u, 'the guidance must switch on the code')
  assert.match(
    catchBlock,
    /The per-file limit is/u,
    'an over-limit file must be told the limit — "re-drop it" promises an action that fails identically'
  )
  assert.ok(
    catchBlock.indexOf('Re-drop it') > catchBlock.indexOf('overLimit'),
    'the generic re-drop advice may only appear as the alternative branch, never for the over-limit case'
  )
})

const reasoningTurn = (text) => async function* () {
  yield { type: 'reasoning-delta', index: 0, text }
  yield { type: 'finish', reason: { kind: 'normal' } }
}

test('a budget consumed by reasoning escalates the next attempt instead of failing', async () => {
  const first = async function* () {
    yield { type: 'reasoning-delta', index: 0, text: 'analysing the image in detail' }
    yield { type: 'finish', reason: { kind: 'max-tokens' } }
  }
  const llm = scripted([first, textTurn('A red square with a thin black border.')])
  const result = await describeImageAttachment(ctxWith(llm), attachment, route)
  assert.equal(result.attempts, 2)
  assert.equal(llm.calls[0].maxTokens, 2000, 'the first attempt uses the configured budget')
  assert.equal(llm.calls[1].maxTokens, 4000, 'a max-tokens finish must double the next budget, not rerun the same one')
  assert.match(result.text, /red square/u)
})

test('a route that answers in reasoning-only mode is used, clearly labelled', async () => {
  const long = 'The image shows a red square with a thin black border. ' + 'detail '.repeat(30)
  const llm = scripted([reasoningTurn(long)])
  const result = await describeImageAttachment(ctxWith(llm), attachment, route)
  assert.match(result.text, /red square/u)
  assert.equal(result.derivedFrom, 'reasoning-block', 'the output must be labelled, never passed off as a regular answer')
})

test('short reasoning noise is not an answer', async () => {
  const llm = scripted([reasoningTurn('hmm')])
  await assert.rejects(
    () => describeImageAttachment(ctxWith(llm), attachment, route, { timeoutMs: 5000 }),
    (error) => {
      assert.equal(error.code, 'VISION_EMPTY')
      assert.match(error.message, /finish normal/u, 'the error must say the finish kind, so a systematic empty is not mistaken for the intermittent one')
      return true
    }
  )
})
