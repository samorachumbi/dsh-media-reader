/**
 * Text-only routes — the plugin's entire reason for existing, guarded at the shipped artifact.
 *
 * On a model route that cannot accept images, an image attached through the composer never reaches the model.
 * The harness substitutes: `[image omitted because this model accepts text only; attachment sha256:<8>]`. The
 * model then typically tells the user to switch to a vision model — which is the dead end this plugin removes,
 * and it removes it through a SKILL that ships inside the bundle. A skill is only shipped if it is in the
 * tarball, so these assertions read the tarball.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { readFileSync } from 'node:fs'

const repo = new URL('..', import.meta.url)
const pkg = JSON.parse(readFileSync(new URL('package.json', repo), 'utf8'))
const artifact = fileURLToPath(new URL(`dist/${pkg.name}-${pkg.version}.tar.gz`, repo))
const listing = execFileSync('tar', ['tzf', artifact], { encoding: 'utf8' })
const skillPath = listing.split('\n').find((line) => /skills\/media-reading-discipline\/SKILL\.md$/u.test(line))
assert.ok(skillPath, `the bundle must ship the media-reading-discipline skill; found: ${listing.split('\n').filter((l) => l.includes('skills/')).slice(0, 6).join(', ')}`)
const skill = execFileSync('tar', ['-xzOf', artifact, skillPath], { encoding: 'utf8' })

test('the shipped skill names the exact placeholder the harness substitutes', () => {
  assert.match(skill, /\[image omitted because this model accepts text only/u,
    'the skill must quote the placeholder, or a model reading it will not recognise its own situation')
  assert.match(skill, /attachment sha256:/u, 'and the handle it carries, so it is not mistaken for a path')
})

test('the shipped skill forbids sending the user to a vision model', () => {
  for (const phrase of ['switch to a model with vision', "I can't see images", 'multimodal']) {
    assert.ok(skill.toLowerCase().includes(phrase.toLowerCase()),
      `the skill must name the forbidden answer "${phrase}" so it is refused explicitly, not left to judgement`)
  }
  assert.match(skill, /not necessary/iu, 'and tell the model it is unnecessary when the user offers to switch')
})

test('the shipped skill gives a recovery route that does not require the user to change tools', () => {
  assert.match(skill, /Drop media/u, 'the drop target is the transport that bypasses the attachment path')
  assert.match(skill, /Look in the draft first/iu, 'a [media: …] block already in the draft means it was read')
  assert.match(skill, /the path to the file/iu, 'and the one question worth asking is for the path')
})

test('the reader and the document tool are both named, so the skill cannot describe a plugin without them', () => {
  for (const tool of ['media_image', 'media_audio', 'media_video', 'media_probe']) {
    assert.ok(skill.includes(tool), `the shipped skill must name ${tool}`)
  }
})
