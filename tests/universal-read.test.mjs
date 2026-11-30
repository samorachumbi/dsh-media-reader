/**
 * Universal reading: content, not extension.
 *
 * The operator's requirement: "make it able to read any file, instead of going through each file and updating it
 * in the future." So an allowlist is the defect this suite pins against: office containers are detected by magic
 * bytes and dispatched by what is INSIDE them; code and unknown text files read as text; binary refuses honestly;
 * and the composer's drop is claimed for every file except the one case the harness itself can honour.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { mkdtemp, writeFile, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { readDocument } from '../lib/documents.js'

const dir = await mkdtemp(join(tmpdir(), 'universal-read-'))

/** The harness subprocess seam, backed by the real binaries — unzip must actually run for these tests to mean it. */
function realContext() {
  const seam = {
    spawn(spec) {
      const child = spawn(spec.argv[0], spec.argv.slice(1), { cwd: spec.cwd, stdio: ['ignore', 'pipe', 'pipe'] })
      let stdout = ''
      let stderr = ''
      child.stdout.on('data', (chunk) => { stdout += chunk })
      child.stderr.on('data', (chunk) => { stderr += chunk })
      if (spec.signal !== undefined) {
        spec.signal.addEventListener('abort', () => child.kill('SIGTERM'), { once: true })
      }
      const done = new Promise((resolve) => {
        child.on('close', (code, signal) => resolve({ exitCode: code, signal: signal ?? null }))
      })
      return {
        pid: child.pid,
        done,
        terminate: () => child.kill('SIGTERM'),
        collected: {
          stdout: { readFrom: () => ({ text: stdout, nextOffset: stdout.length, lossy: false }) },
          stderr: { readFrom: () => ({ text: stderr, nextOffset: stderr.length, lossy: false }) }
        }
      }
    }
  }
  return { get: (name) => (name === 'subprocess' ? seam : undefined) }
}
const ctx = realContext()

function buildZip(entries, outPath) {
  const script = `import zipfile,sys\nz=zipfile.ZipFile(sys.argv[1],'w',zipfile.ZIP_DEFLATED)\nfor n,c in ${JSON.stringify(entries)}:\n z.writestr(n,c)\nz.close()`
  const result = spawnSync('python3', ['-c', script, outPath], { encoding: 'utf8' })
  assert.equal(result.status, 0, `fixture build failed: ${result.stderr}`)
}

const odt = join(dir, 'letter.odt')
buildZip([
  ['mimetype', 'application/vnd.oasis.opendocument.text'],
  ['content.xml', '<office:document-content><office:body><office:text>' +
    '<text:p>Hello Maasai</text:p><text:p>Second line</text:p>' +
    '</office:text></office:body></office:document-content>']
], odt)

const docx = join(dir, 'letter.docx')
buildZip([
  ['word/document.xml', '<w:document><w:body>' +
    '<w:p><w:r><w:t>Dear operator</w:t></w:r></w:p>' +
    '<w:p><w:r><w:t>Second paragraph</w:t></w:r></w:p>' +
    '</w:body></w:document>']
], docx)

const xlsx = join(dir, 'sheet.xlsx')
buildZip([
  ['xl/workbook.xml', '<workbook/>'],
  ['xl/sharedStrings.xml', '<sst><si><t>Name</t></si><si><t>Age</t></si></sst>'],
  ['xl/worksheets/sheet1.xml', '<worksheet><sheetData>' +
    '<row><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c></row>' +
    '<row><c r="A2" t="inlineStr"><is><t>Samora</t></is></c><c r="B2"><v>31</v></c></row>' +
    '</sheetData></worksheet>']
], xlsx)

const pptx = join(dir, 'deck.pptx')
buildZip([
  ['ppt/slides/slide1.xml', '<p:sld><p:spTree><p:sp><p:txBody>' +
    '<a:p><a:r><a:t>Slide one title</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:sld>']
], pptx)

const plainZip = join(dir, 'archive.zip')
buildZip([['note.txt', 'just a note']], plainZip)

const java = join(dir, 'Hello.java')
await writeFile(java, 'public class Hello {\n  public static void main(String[] args) { System.out.println("hi"); }\n}\n')

const renamedOffice = join(dir, 'mystery.bin')
const odtBytes = await readFile(odt)
await writeFile(renamedOffice, odtBytes)

const binary = join(dir, 'blob.bin')
await writeFile(binary, Buffer.from([0x7f, 0x45, 0x4c, 0x46, 0x00, 0x01, 0x02, 0x00, 0x00, 0x00]))

test('an odt is read as ODF text', async () => {
  const result = await readDocument(ctx, { path: odt })
  assert.equal(result.format, 'odf')
  assert.equal(result.unreadable, false)
  assert.match(result.text, /Hello Maasai/u)
  assert.match(result.text, /Second line/u)
})

test('a docx is read as docx text', async () => {
  const result = await readDocument(ctx, { path: docx })
  assert.equal(result.format, 'docx')
  assert.match(result.text, /Dear operator/u)
  assert.match(result.text, /Second paragraph/u)
})

test('an xlsx resolves shared and inline strings into rows', async () => {
  const result = await readDocument(ctx, { path: xlsx })
  assert.equal(result.format, 'xlsx')
  assert.match(result.text, /Name\tAge/u)
  assert.match(result.text, /Samora\t31/u)
})

test('a pptx joins slide text', async () => {
  const result = await readDocument(ctx, { path: pptx })
  assert.equal(result.format, 'pptx')
  assert.match(result.text, /Slide one title/u)
})

test('a renamed office file is read the same way — the content decides, never the extension', async () => {
  const result = await readDocument(ctx, { path: renamedOffice })
  assert.equal(result.format, 'odf', 'the zip dispatch must look inside, so a .bin name cannot hide an ODF document')
  assert.match(result.text, /Hello Maasai/u)
})

test('a plain zip with no office structure refuses honestly, naming the archive', async () => {
  const result = await readDocument(ctx, { path: plainZip })
  assert.equal(result.unreadable, true)
  assert.equal(result.reason, 'unsupported-zip')
  assert.match(result.guidance, /ZIP archive/u)
})

test('a code file reads as text, with no list entry required', async () => {
  const result = await readDocument(ctx, { path: java })
  assert.equal(result.format, 'text')
  assert.match(result.text, /public class Hello/u)
})

test('a binary blob refuses honestly instead of pretending to be text', async () => {
  const result = await readDocument(ctx, { path: binary })
  assert.equal(result.unreadable, true)
  assert.equal(result.reason, 'binary-content')
})

test('the client has no readable-type allowlist left', async () => {
  const client = await readFile(new URL('../lib/client.js', import.meta.url), 'utf8')
  assert.doesNotMatch(client, /isHandledFile/u, 'the extension allowlist that decided which drops are readable must be gone')
  assert.match(client, /function claimsDrop\(canSee, list\)/u, 'the universal claim rule must exist')
  assert.match(client, /ATTACHABLE_IMAGE = \/\\.\(png\|jpe\?g\|webp\|gif\)\$/iu, 'only the four composer-attachable image types may be handed to the harness')
  assert.match(client, /'📎 Drop file'/u, 'the chip must say file, not media — the plugin reads any file now')
})

test('the document reader hands off only media paths, everything else is readable', async () => {
  const { isMediaPath } = await import('../lib/documents.js')
  assert.equal(isMediaPath('photo.png'), true)
  assert.equal(isMediaPath('song.mp3'), true)
  assert.equal(isMediaPath('Hello.java'), false)
  assert.equal(isMediaPath('data.dat'), false)
  assert.equal(isMediaPath('letter.odt'), false)
})

test('ingestUpload routes an unclassified file to the universal reader', async () => {
  const { ingestUpload } = await import('../lib/upload.js')
  const fsStub = {
    resolve: async (requestedPath) => ({ targetKey: requestedPath, displayPath: requestedPath }),
    stat: async () => ({ type: 'file', size: 8 }),
    processPath: (target) => target.targetKey
  }
  const ingestCtx = {
    fs: fsStub,
    get: (name) => (name === 'subprocess' ? ctx.get('subprocess') : undefined)
  }
  // Hello.java is NOT in any list: the media probe must fail to classify it, and the universal reader must take
  // over. A .txt would route by extension and never exercise the fallback.
  const result = await ingestUpload(ingestCtx, { artifactsDir: dir }, { path: java, name: 'Hello.java' })
  assert.equal(result.kind, 'document')
  assert.match(result.text, /public class Hello/u)
})

test('the upload route has no filename allowlist left — an unknown name must reach the reader', async () => {
  const routeSource = await readFile(new URL('../lib/upload-route.js', import.meta.url), 'utf8')
  assert.doesNotMatch(
    routeSource,
    /isSupportedMediaPath\(name\) && !isSupportedDocumentPath\(name\)/u,
    'the filename gate is the allowlist again: an unknown extension must route by content, not be refused by name'
  )
  assert.match(routeSource, /NO extension gate here/u, 'the removal must be documented in the code, not silent')
})
