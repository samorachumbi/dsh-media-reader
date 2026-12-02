#!/usr/bin/env node
/**
 * mutation-probe.mjs — L3: "mutation-test: change a price in one source and require the guard to name the
 * disagreement".
 *
 * The standing rule here is that a guard is only a guard once it has been shown to fail on the exact defect. Doing
 * that by hand works exactly once per session and is remembered by nobody, so the mutations live in this file and are
 * re-run on demand. Each entry reintroduces one defect, and the probe requires that the suite FAILS for the stated
 * reason — a mutation that leaves the suite green is a toothless guard, and the probe exits non-zero to say so.
 *
 * It never touches the working tree: every mutation is applied to a throwaway copy.
 *
 *   node scripts/mutation-probe.mjs              # the storefront guard subset (fast)
 *   node scripts/mutation-probe.mjs --full       # the whole suite per mutation (slower, same verdicts expected)
 *   node scripts/mutation-probe.mjs --list       # show the mutations without running them
 *   node scripts/mutation-probe.mjs --only price # run the mutations whose name matches
 */
import { cp, mkdtemp, readFile, writeFile, rm } from 'node:fs/promises'
import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'

const REPO = fileURLToPath(new URL('..', import.meta.url))
const argv = process.argv.slice(2)
const has = (name) => argv.includes(name)
const valueOf = (name) => {
  const index = argv.indexOf(name)
  return index === -1 ? null : argv[index + 1] ?? null
}

/**
 * Each mutation: the defect to reintroduce, and the words the suite must fail with.
 * `expect` is deliberately specific — a mutation that fails for an unrelated reason proves nothing.
 */
const MUTATIONS = [
  {
    name: 'price-usd-drift',
    what: 'the configured USD price moves and the Product does not follow',
    file: 'store/index.html',
    replace: ['"usd": 79', '"usd": 89'],
    expect: /disagrees with #pay-config price\.usd/,
  },
  {
    name: 'cny-offer-currency',
    what: 'a China offer is relabelled as a currency the processor cannot charge',
    file: 'store/pricing.html',
    replace: ['"priceCurrency": "CNY"', '"priceCurrency": "KES"'],
    expect: /publishes a KES Offer but no live rail charges shillings|a CNY offer is required/,
  },
  {
    name: 'refund-window-drift',
    what: 'the refund page promises a longer window than the structured policy',
    // The visible sentence, not the meta description: the first version of this mutation edited a literal that only
    // appeared inside the meta tag, which the guards strip, so it changed nothing any guard reads and "survived".
    file: 'store/refund.html',
    replace: ['within <strong>14 days of purchase</strong>', 'within <strong>30 days of purchase</strong>'],
    expect: /refund\.html says 30 days but #pay-config says 14|disagrees with the refund page/,
  },
  {
    name: 'refund-meta-drift',
    what: 'the refund window changes only in the sentence a search result shows',
    file: 'store/refund.html',
    replace: ['Refunds within 14 days of purchase', 'Refunds within 30 days of purchase'],
    expect: /meta description says 30 days but #pay-config says 14/,
  },
  {
    name: 'canonical-removed',
    what: 'the homepage loses its canonical URL',
    file: 'store/index.html',
    replace: ['  <link rel="canonical" href="https://store.itikia.co.ke/">\n', ''],
    expect: /exactly one canonical|must declare exactly one canonical/,
  },
  {
    name: 'contact-swapped',
    what: 'the machine-readable contact reverts to the issuer personal address',
    file: 'store/index.html',
    replace: ['"email": "hello@itikia.co.ke"', '"email": "samora@itikia.co.ke"'],
    expect: /canonical published address/,
  },
  {
    name: 'updates-months-drift',
    what: 'llms.txt promises a longer update period than the licence gives',
    file: 'store/llms.txt',
    replace: ['12 months of updates', '24 months of updates'],
    expect: /llms\.txt says 24 months of updates but #pay-config says 12/,
  },
  {
    name: 'product-months-drift',
    what: 'the structured Product states a different update period from the config',
    file: 'store/pricing.html',
    replace: ['12 months of updates', '6 months of updates'],
    expect: /must state 12 months of updates/,
  },
  {
    name: 'bundle-file-tampered',
    what: 'a shipped file no longer matches the hash its manifest publishes',
    // The builder keeps exactly ONE staged bundle (the current version), so this anchor follows the release
    // through `{version}` instead of being re-pointed by hand every time (0.1.3 → 0.1.6 → … both went stale).
    file: 'dist-tools/bundle/dsh-media-reader-{version}/LICENSE',
    replace: [null, '\n'],
    expect: /do not match their manifest hash/,
  },
  {
    name: 'file-count-claim',
    what: 'the sales page claims a file count the manifest contradicts',
    file: 'store/index.html',
    replace: ['<b>81 files</b>', '<b>76 files</b>'],
    expect: /must claim 81 files/,
  },
  {
    name: 'whitelist-drops-robots',
    what: 'robots.txt is left off the deploy whitelist, so it never ships',
    file: 'tools/deploy-store.sh',
    replace: [' llms.txt robots.txt assets)', ' llms.txt assets)'],
    expect: /would never ship/,
  },
  {
    name: 'cors-scope-leaks-to-licences',
    what: 'a licence document becomes cross-origin readable',
    file: 'worker/licence/src/index.js',
    // Anchored on an inner string with no leading whitespace: three separate mutations in this session failed
    // because the anchor assumed an indentation the file did not have.
    replace: ["headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...extra },",
              "headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'access-control-allow-origin': '*', ...extra },"],
    expect: /must not become readable/,
  },
  {
    name: 'a-rail-de-emphasised',
    what: 'a payment option is styled as a secondary button',
    file: 'store/index.html',
    replace: ["control.className = 'btn';", "control.className = 'btn secondary';"],
    expect: /must not be styled as secondary/,
  },
  {
    name: 'no-cors-preflight',
    what: 'the browser preflight is not answered, so the storefront can never call the checkout',
    file: 'worker/licence/src/index.js',
    replace: ["    if (request.method === 'OPTIONS' && url.pathname === '/paystack/init') {", "    if (false) {"],
    expect: /preflight must be answered with 204/,
  },
  {
    name: 'amount-sent-in-major-units',
    what: 'the Worker charges 10000 instead of 1000000 minor units — a 100x underpricing',
    file: 'worker/licence/src/index.js',
    replace: ['const PAYSTACK_AMOUNT_MINOR_DEFAULT = 1000000;', 'const PAYSTACK_AMOUNT_MINOR_DEFAULT = 10000;'],
    expect: /sells the licence for one hundredth/,
  },
  {
    name: 'trusts-the-callback-amount',
    what: 'the Worker stops re-reading the amount from Paystack and believes the webhook body',
    file: 'worker/licence/src/index.js',
    replace: ['if (Number(txn.amount) !== expected) {', 'if (false) {'],
    expect: /must not issue a KSh 10,000 licence/,
  },
  {
    name: 'webhook-signature-not-checked',
    what: 'the webhook handler accepts any body instead of verifying the signature',
    file: 'worker/licence/src/index.js',
    replace: ["  if (!check.ok) {\n    console.warn('rejected paystack webhook:', check.reason);", "  if (false) {\n    console.warn('rejected paystack webhook:', check.reason);"],
    expect: /must be refused with 401|must not even trigger a verify call/,
  },
  {
    name: 'no-user-agent-on-paystack-calls',
    what: 'Paystack calls go out without a User-Agent, which Cloudflare answers with 403/1010',
    file: 'worker/licence/src/index.js',
    replace: ["      'user-agent': 'dsh-media-reader-licence/1.0 (+https://store.itikia.co.ke)',\n", ''],
    expect: /Cloudflare's bot filter with 403 error 1010/,
  },
  {
    name: 'kes-hedge-removed',
    // Re-pointed 2026-11-24: the hedge is now correctly absent because a live rail charges KES, so the defect
    // to inject is the stale caveat coming BACK — which is exactly what a forgotten prose edit would do.
    what: 'a stale "not chargeable yet" caveat survives after the Kenya rail went live',
    file: 'store/llms.txt',
    replace: ['charged in shillings', 'charged in shillings, and no rail charges shillings today'],
    expect: /still says no rail charges shillings/,
  },
  {
    name: 'kes-offer-without-a-live-rail',
    // Re-pointed 2026-11-24: the KES Offer is correct now that a rail charges KES, so the defect is the rail
    // going dark (its `verified` date removed) while the Offer stays published.
    what: 'the Kenya rail loses its verification while a KES Offer stays published',
    file: 'store/index.html',
    // The date moved to the first real settlement (2026-11-30); a stale anchor reports PROBE ERROR, not a pass.
    replace: ['"verified": "2026-11-30" }', '"verified": "" }'],
    expect: /publishes a KES Offer but no live rail charges shillings/,
  },
  {
    name: 'rail-charges-undeclared',
    what: 'a rail stops declaring the currency it charges',
    file: 'store/index.html',
    replace: ['"charges": "KES",', ''],
    expect: /must declare the currency it charges in/,
  },
  {
    name: 'whitelist-drops-a-verifier-page',
    what: 'a page the live verifier checks stops being published',
    file: 'tools/deploy-store.sh',
    replace: [' privacy.html', ''],
    expect: /the verifier fetches paths the deploy never publishes/,
  },
  {
    name: 'preflight-narrowed',
    what: 'the pre-deploy gate runs one guard file instead of the suite',
    file: 'tools/deploy-store.sh',
    replace: ['node --test tests/storefront-*.test.mjs', 'node --test tests/storefront-rails.test.mjs'],
    expect: /single guard file is not the storefront guard set/,
  },
  {
    name: 'whitelist-names-missing-file',
    what: 'the deploy whitelist lists a file the site does not have',
    file: 'tools/deploy-store.sh',
    replace: [' llms.txt robots.txt assets)', ' llms.txt robots.txt missing-page.html assets)'],
    expect: /names files that do not exist/,
  },
  {
    name: 'llms-cny-drift',
    what: 'the agent facts file states a China price the page does not charge',
    file: 'store/llms.txt',
    replace: ['\u00a5560', '\u00a5580'],
    expect: /llms\.txt says \u00a5580/,
  },
  {
    name: 'llms-merchant-drift',
    what: 'the agent facts file names a different merchant of record',
    file: 'store/llms.txt',
    replace: ['Merchant of record:** Paddle', 'Merchant of record:** Stripe'],
    expect: /llms\.txt names Stripe but #pay-config says Paddle/,
  },
  {
    name: 'llms-contact-drift',
    what: 'the agent facts file gives a different contact address from the storefront',
    file: 'store/llms.txt',
    replace: ['hello@itikia.co.ke', 'samora@itikia.co.ke'],
    expect: /llms\.txt says samora@itikia\.co\.ke/,
  },
  {
    name: 'llms-drops-a-promised-fact',
    what: 'the agent facts file stops stating what the licence covers',
    file: 'store/llms.txt',
    replace: ['one team, one time, and ', ''],
    expect: /omits what the licence covers/,
  },
  {
    name: 'licence-url-broken',
    what: 'the Product links a licence page the site does not publish',
    file: 'store/pricing.html',
    replace: ['"license": "https://store.itikia.co.ke/terms"', '"license": "https://store.itikia.co.ke/warranty"'],
    expect: /store\/warranty\.html does not exist/,
  },
  {
    name: 'legal-name-drift',
    what: 'the seller legal name in the structured data stops matching the policy pages',
    file: 'store/index.html',
    replace: ['"legalName": "Itikia Digital Solutions"', '"legalName": "Itikia Ltd"'],
    expect: /must name the seller Itikia Ltd/,
  },
  {
    name: 'paystack-channels-omitted',
    what: 'the checkout stops being told which channels to offer, leaving the promise to the account settings',
    file: 'worker/licence/src/index.js',
    replace: ['      channels: PAYSTACK_CHANNELS,\n', ''],
    expect: /must be asked for a card channel and M-Pesa/,
  },
  {
    name: 'card-promised-not-requested',
    what: 'the button promises a card option the Worker stops asking Paystack for',
    file: 'worker/licence/src/index.js',
    replace: ["const PAYSTACK_CHANNELS = Object.freeze(['card', 'mobile_money']);", "const PAYSTACK_CHANNELS = Object.freeze(['mobile_money']);"],
    expect: /promises card but the Worker never asks|must be asked for a card channel/,
  },
  {
    name: 'channel-the-page-never-mentions',
    what: 'an extra channel is requested that the button and note do not describe',
    file: 'worker/licence/src/index.js',
    replace: ["const PAYSTACK_CHANNELS = Object.freeze(['card', 'mobile_money']);", "const PAYSTACK_CHANNELS = Object.freeze(['card', 'mobile_money', 'bank_transfer']);"],
    expect: /asks for bank_transfer but the button and note never mention it|must be asked for a card channel/,
  },
  // ---- documents (0.1.3) ----
  // A reader that invents content is worse than one that refuses: each of these reintroduces a way to look
  // successful while having read nothing.
  {
    name: 'document-empty-pdf-looks-read',
    what: 'a scanned PDF returns an empty body instead of document-unreadable, so the model summarises nothing',
    file: 'lib/documents.js',
    replace: ["    if (trimmed.length === 0) {\n      // A scan", "    if (false) {\n      // A scan"],
    expect: /scanned PDF reports no-text-layer/,
  },
  {
    name: 'document-truncation-silent',
    what: 'a long document is cut without saying so, and the agent believes it read the whole file',
    file: 'lib/documents.js',
    replace: ["  lines.push(`<truncated>${truncated}</truncated>`)", "  lines.push('<truncated>false</truncated>')"],
    expect: /truncation is stated, never silent/,
  },
  {
    name: 'document-binary-passed-as-text',
    what: 'binary bytes with a text extension are returned as if they were text',
    file: 'lib/documents.js',
    replace: ["  if (sample.includes('\\u0000') || nonPrintable / sample.length > 0.1) {", "  if (false) {"],
    expect: /binary file says so/,
  },
  {
    name: 'document-descriptor-path',
    what: 'the tool passes the fs descriptor instead of the process path, so stat() fails with "[object Object]"',
    file: 'lib/index.js',
    replace: ['          path: resolved.processPath,', '          path: resolved.target,'],
    expect: /object Object|reads the resolved process path/,
  },
  {
    name: 'unconfirmed-route-attaches',
    what: 'a drop on an UNCONFIRMED route is let through, so a text-only session attaches an image the adapter refuses and the message cannot be sent',
    file: 'lib/client.js',
    replace: ['      return canSee !== true', '      return false'],
    expect: /shouldClaim must treat null and false alike/,
  },
  {
    name: 'paste-reads-only-files',
    what: 'a pasted screenshot is ignored again, so a text-only route gets an attachment placeholder and the model asks for a vision model',
    file: 'lib/client.js',
    replace: ["          const items = clipboard.items !== undefined && clipboard.items !== null ? [...clipboard.items] : []\n", ""],
    expect: /clipboard\.items|must read clipboardData\.items/,
  },
  // The skill guard reads the PUBLISHED TARBALL, and a tarball cannot be string-mutated here, so its bite was
  // proved by hand instead: extract 0.1.4, delete the placeholder sentence from the shipped SKILL.md, re-tar,
  // run tests/text-only-route.test.mjs — it fails naming the missing quote. Recorded in the commit and the
  // journal; do not add a fake mutation to this list for it.
  {
    name: 'client-entry-inject-deleted',
    what: 'the client entry stops declaring the slots service, so on 0.2.x the chip never mounts and nothing says why',
    file: 'lib/client.js',
    replace: ["exports.inject = ['slots', 'modelDirectories']", "exports.inject = ['slots']"],
    expect: /must declare modelDirectories|exports\.inject must exist|must declare slots/,
  },
  {
    name: 'universal-claim-reverted',
    what: 'the universal claim reverts to letting every drop reach the composer, so an xlsx/odt/java drop gets "file type is not supported" again',
    file: 'lib/client.js',
    replace: ['      return !native', '      return false'],
    expect: /claimsDrop must hand a drop to the harness only when the route is confirmed vision AND every file is attachable/,
  },
  {
    name: 'zip-detection-by-extension',
    what: 'office detection falls back to the extension, so a renamed or future zip document is refused as binary again',
    file: 'lib/documents.js',
    replace: ['  if (isZipBuffer(buffer)) {', '  if (false && isZipBuffer(buffer)) {'],
    expect: /the zip dispatch must look inside/,
  },
  {
    name: 'filename-gate-reintroduced',
    what: 'the upload route refuses an unknown filename again, so the next new file type is refused before the reader ever sees it',
    file: 'lib/upload-route.js',
    replace: ['  // NO extension gate here: the reader routes by content', '  if (!isSupportedMediaPath(name) && !isSupportedDocumentPath(name)) throw new MediaError(\'UNSUPPORTED_MEDIA\', \'"\"\' + name + \'" is not a supported media or document filename\')\n  // NO extension gate here: the reader routes by content'],
    expect: /the filename gate is the allowlist again/,
  },
  {
    name: 'ingest-universal-fallback-removed',
    what: 'a file the media probe cannot classify throws instead of falling through to the universal reader, so unknown extensions are unreadable again',
    file: 'lib/upload.js',
    replace: ['    probe = undefined', '    throw error'],
    expect: /routes an unclassified file to the universal reader/,
  },
  {
    name: 'reasoning-fallback-removed',
    what: 'a reasoning-only route throws instead of returning the labelled answer, so every read fails again on the current provider behaviour',
    file: 'lib/describe.js',
    replace: ['  if (lastReasoning !== null && lastReasoning.length >= MIN_REASONING_CHARS) {', '  if (false && lastReasoning !== null && lastReasoning.length >= MIN_REASONING_CHARS) {'],
    expect: /no answer text on 3 consecutive attempts|VISION_EMPTY/,
  },
  {
    name: 'budget-escalation-removed',
    what: 'a max-tokens finish reruns at the same budget, so a reasoning model can never finish its answer',
    file: 'lib/describe.js',
    replace: ['    if (finish?.kind === \'max-tokens\') budget = Math.min(budget * 2, MAX_ESCALATED_TOKENS)', ''],
    expect: /must double the next budget/,
  },
  {
    name: 'vision-single-attempt',
    what: 'one empty answer from the vision route is treated as a verdict, so a readable image is thrown away on a transient empty response',
    file: 'lib/describe.js',
    replace: ['const DEFAULT_ATTEMPTS = 3', 'const DEFAULT_ATTEMPTS = 1'],
    expect: /no answer text on 1 consecutive attempts/,
  },
  {
    name: 'over-limit-413-without-code',
    what: 'the host refuses an over-limit upload without its code, so the client gives re-drop advice that fails identically',
    file: 'lib/upload-route.js',
    replace: ["{ ok: false, code: 'UPLOAD_TOO_LARGE', error: `upload exceeds", '{ ok: false, error: `upload exceeds'],
    expect: /the content-length precheck must carry UPLOAD_TOO_LARGE/,
  },
  {
    name: 'upload-cap-drift',
    what: 'one copy of the 512 MB cap falls back to 128 MB, so the client rejects files the host would take — or worse, the reverse',
    file: 'lib/upload-route.js',
    replace: ['const DEFAULT_MAX_BYTES = 512 * 1024 * 1024', 'const DEFAULT_MAX_BYTES = 128 * 1024 * 1024'],
    expect: /the client cap \(512 MB\) and the host default \(128 MB\) must agree/,
  },
  {
    name: 'over-limit-advice-reverts',
    what: 'an over-limit file is again told to re-drop itself, advice that fails identically every time',
    file: 'lib/client.js',
    replace: ["over.code = 'UPLOAD_TOO_LARGE'", 'over.code = undefined'],
    expect: /the over-limit error must carry the host code/,
  },
  {
    name: 'client-no-transient-retry',
    what: 'the client gives up on the first empty answer, so a transient miss loses the image even when a second request would have read it',
    file: 'lib/client.js',
    replace: ['const UPLOAD_ATTEMPTS = 2', 'const UPLOAD_ATTEMPTS = 1'],
    expect: /the client must make more than one upload attempt/,
  },
  {
    name: 'ingest-failure-silent',
    what: 'a failed read on a claimed drop leaves no trace in the draft, so the operator is left with no reading and no image',
    file: 'lib/client.js',
    replace: [' \u2014 NOT READ]', ']'],
    expect: /must say plainly that nothing was read/,
  },
  {
    name: 'drop-without-dragend-reset',
    what: 'a claimed drop never retires the drag, so DSH\'s overlay keeps covering the window and the composer reads as frozen',
    file: 'lib/client.js',
    replace: ["window.dispatchEvent(new Event('dragend'))", 'void 0'],
    expect: /a claimed drop must still tell the harness the drag ended/,
  },
  {
    name: 'drop-claim-without-stop',
    what: 'a claimed drop is not stopped, so a text-only route attaches a file the adapter refuses and the message cannot be sent',
    file: 'lib/client.js',
    replace: ['            event.stopPropagation()\n            // A claimed drop', '            // A claimed drop'],
    expect: /the claim branch must stop the event reaching the harness drop handler/,
  },
  // ---- the contact form (2026-11-25) ----
  // An endpoint that mails a human on behalf of any caller: an open relay, a bot loop, a silently dropped
  // message and a reply button pointing at a robot are all one-line defects away.
  {
    name: 'contact-honeypot-ignored',
    what: 'the honeypot is not checked, so every bot that fills the hidden field sends mail',
    file: 'worker/licence/src/index.js',
    replace: ["  if (String(payload?.website ?? '').trim() !== '') {\n    return json({ ok: true }, 200, 'POST', cors);\n  }\n", ''],
    expect: /honeypot drops a bot silently/,
  },
  {
    name: 'contact-open-relay',
    what: 'the origin check is dropped, so any website can send mail through the Worker',
    file: 'worker/licence/src/index.js',
    replace: ["  if (origin !== storeOrigin) {", '  if (false) {'],
    expect: /cannot use this Worker as a mail relay|no origin is refused/,
  },
  {
    name: 'contact-rate-limit-removed',
    what: 'the per-connection limit is gone, so one caller can loop the form',
    file: 'worker/licence/src/index.js',
    replace: ["    const recent = await env.LICENCES.get(minuteKey);", '    const recent = null;'],
    expect: /second message from the same connection inside a minute is refused/,
  },
  {
    name: 'contact-reply-to-dropped',
    what: 'the operator gets the enquiry but replying would go back to the service, not the sender',
    file: 'worker/licence/src/index.js',
    replace: ['    await env.EMAIL.send({ to, from: env.FROM_EMAIL, replyTo: email, subject, text, html });',
              '    await env.EMAIL.send({ to, from: env.FROM_EMAIL, subject, text, html });'],
    expect: /Reply must reach the sender/,
  },
  {
    name: 'contact-echoes-the-message',
    what: 'the endpoint answers with a copy of what was written, putting it in every log in between',
    file: 'worker/licence/src/index.js',
    replace: ["  return json({ ok: true }, 200, 'POST', cors);\n}\n\n/**\n * CORS for the checkout endpoint only.",
              "  return json({ ok: true, message }, 200, 'POST', cors);\n}\n\n/**\n * CORS for the checkout endpoint only."],
    expect: /never echoes what the sender wrote/,
  },
  {
    name: 'contact-form-honeypot-visible',
    what: 'the honeypot is a normal visible field, so real visitors fill it and lose their message',
    file: 'store/index.html',
    replace: ['      <div class="contact-hp" aria-hidden="true">', '      <div class="contact-hp">'],
    expect: /honeypot is hidden from sight/,
  },
  {
    name: 'contact-form-endpoint-wrong',
    what: 'the page posts to an endpoint the Worker does not serve, so the button does nothing',
    file: 'store/index.html',
    replace: ["  var ENDPOINT = 'https://dsh-licence.itikia.workers.dev/contact';",
              "  var ENDPOINT = 'https://dsh-licence.itikia.workers.dev/enquiries';"],
    expect: /must name the contact endpoint|posts to the endpoint the Worker actually serves/,
  },
  {
    name: 'privacy-silent-about-the-form',
    what: 'the policy keeps denying that the site collects anything while a form collects it',
    file: 'store/privacy.html',
    replace: ['  <h2>2. What the contact form sends</h2>', '  <h2>2. What this site does not collect</h2>'],
    // Both assertions name it: the phrase "contact form" survives elsewhere on the page, so the section
    // heading is what proves the disclosure cannot be buried in another paragraph.
    expect: /must be its own numbered section|policy must mention the form/,
  },
  {
    name: 'live-check-count-overstated',
    what: 'the storefront promises more live checks than the smoke probe runs',
    file: 'store/llms.txt',
    replace: ['18/18 checks passed', '19/19 checks passed'],
    expect: /llms\.txt promises 19 live checks but probe\/smoke\.mjs declares 18/,
  },
  {
    name: 'live-check-count-understated',
    what: 'the smoke probe gains a check and the page keeps advertising the old figure',
    file: 'probe/smoke.mjs',
    replace: [
      "  check('silence is reported as no speech'",
      "  check('an extra check nobody told the storefront about', true, '')\n  check('silence is reported as no speech'",
    ],
    expect: /promises 18 live checks but probe\/smoke\.mjs declares 19/,
  },
  // ---- the hero walkthrough (2026-11-24) ----------------------------------------------------------------
  // Each of these is a defect this page could plausibly ship: an animation nobody can stop, one that runs
  // off screen, one that clips instead of trimming, and one whose text was retyped rather than replayed.
  {
    name: 'walkthrough-autoplay-repeats',
    what: 'coming back into view restarts a finished walkthrough, so it loops instead of playing once',
    file: 'store/index.html',
    replace: ['          if (!playedOnce) { playedOnce = true; play(); } else { resumeOnscreen(); }', '          play();'],
    expect: /autoplay is once/,
  },
  {
    name: 'walkthrough-ignores-the-viewport',
    what: 'the walkthrough keeps animating after it leaves the screen',
    file: 'store/index.html',
    replace: [
      "      if (!playedOnce || done || userPaused) return;\n      if (timer) { clearTimeout(timer); timer = null; }\n      offscreen = true;\n      setPaused(true);",
      '      return;',
    ],
    expect: /leaving the viewport pauses it/,
  },
  {
    name: 'walkthrough-clips',
    what: 'the stage silently hides the lines that do not fit instead of dropping them by measurement',
    file: 'store/index.html',
    replace: ['      trimToFit();\n', ''],
    expect: /the tight stage must drop lines/,
  },
  {
    name: 'walkthrough-retypes-its-output',
    what: 'the walkthrough shows prose of its own instead of the captured body it claims to replay',
    file: 'store/index.html',
    replace: [
      '        s.textContent = lines[i];   // verbatim captured text: nothing here is re-worded',
      "        s.textContent = 'analysed in 2.0 s';",
    ],
    expect: /may only show captured output/,
  },
  {
    name: 'walkthrough-hidden-does-not-hide',
    what: 'the hidden attribute loses to the 900px display rule, so the figure shows at every width with an empty stage',
    file: 'store/index.html',
    replace: ['  .walkthrough[hidden] { display: none; }\n', ''],
    expect: /the hidden attribute must beat the 900px/,
  },
  {
    name: 'walkthrough-ignores-reduced-motion',
    what: 'prefers-reduced-motion gets the moving animation anyway',
    file: 'store/index.html',
    replace: ['      if (reduced) {\n        pauseBtn.hidden = true;', '      if (false) {\n        pauseBtn.hidden = true;'],
    // either assertion names it: with the animated path armed, the still frame is gone before the clock is checked
    expect: /a still frame is not a paused animation|no timers at all under prefers-reduced-motion/,
  },
  {
    name: 'walkthrough-never-rearms',
    what: 'a window that is narrow at load keeps the figure hidden after it widens',
    file: 'store/index.html',
    replace: ['        if (!armed) { arm(); return; }\n', ''],
    // the figure does unhide on resize, so the named failure is that it unhid unarmed — an empty stage on screen
    expect: /armed on the resize|widening must reveal it/,
  },
  {
    name: 'undeclared-store-file',
    what: 'a new file appears in the publish directory and nobody decides whether it ships',
    create: { file: 'store/mystery-page.html', body: '<!doctype html><title>mystery</title>\n' },
    expect: /neither published nor declared non-public/,
  },
]

function list() {
  console.log(`${MUTATIONS.length} mutations:\n`)
  for (const mutation of MUTATIONS) {
    const target = mutation.file ?? mutation.create.file
    console.log(`  ${mutation.name.padEnd(24)} ${target}`)
    console.log(`    ${mutation.what}`)
    console.log(`    must fail with: ${mutation.expect}\n`)
  }
  return 0
}

/**
 * A throwaway copy of everything the suite reads.
 *
 * NOT a copy of the repository: this tree holds `replication/` (548 MB) and `models/` (605 MB) of unrelated
 * material, so `rsync -a` of the whole thing is 1.9 GB per mutation — the first version of this probe copied that
 * twelve times and had to be killed at ten minutes having produced no output at all. The tracked set plus the
 * working files under the directories the tests read is 225 files and 11 MB, which copies in under a second.
 */
let fileList = null
function copySet() {
  if (fileList) return fileList
  const listed = spawnSync('git', ['-C', REPO, 'ls-files'], { encoding: 'utf8' })
  if (listed.status !== 0) throw new Error('git ls-files failed — this probe needs a git work tree')
  const extra = spawnSync('find', ['tests', 'scripts', 'store', 'tools', 'fixtures', '-type', 'f'],
    { cwd: REPO, encoding: 'utf8' })
  // Untracked working files under those paths matter: the newest guards are not committed yet when this first runs.
  const files = new Set([...listed.stdout.split('\n'), ...(extra.stdout ?? '').split('\n')].filter(Boolean))
  fileList = `${tmpdir()}/mutation-probe-files.txt`
  spawnSync('tee', [fileList], { input: [...files].sort().join('\n') + '\n', encoding: 'utf8' })
  return fileList
}

async function freshCopy() {
  const dir = await mkdtemp(join(tmpdir(), 'mutation-probe-'))
  const result = spawnSync('rsync', ['-a', `--files-from=${copySet()}`, `${REPO}/`, `${dir}/`], { encoding: 'utf8' })
  if (result.status !== 0) throw new Error(`rsync failed: ${result.stderr?.trim() ?? result.status}`)
  // The copied tree must be able to import exactly what the real tree can. `node_modules` is gitignored, so it is
  // not in the file list — and without it `lib/index.js` cannot resolve @deepseek-ai/dsh-tools, which made every
  // test that imports the plugin fail in the copy for a reason that had nothing to do with the mutation.
  const modules = join(REPO, 'node_modules')
  if (existsSync(modules)) {
    spawnSync('ln', ['-s', modules, join(dir, 'node_modules')], { encoding: 'utf8' })
  }
  // Same for the python venv the evidence pack spawns (446 MB — symlinked, not copied). Without it the pack tests
  // fail in the copy with `.venv-stt/bin/python ENOENT`, which made the baseline REFUSE for a reason that had
  // nothing to do with any mutation. The venv resolves through the symlink because its pyvenv.cfg is absolute.
  const venv = join(REPO, '.venv-stt')
  if (existsSync(venv)) {
    spawnSync('ln', ['-s', venv, join(dir, '.venv-stt')], { encoding: 'utf8' })
  }
  return dir
}

function suite(dir, full) {
  // The Worker tests are included in the fast subset: they execute the real handler, so they are where the
  // money arithmetic is guarded, and a mutation to the amount must be able to fail something.
  // The document/plugin tests execute real code (the reader, the client predicates), so they belong in the fast
  // subset for the same reason the Worker tests do: a mutation in lib/documents.js must have something to fail.
  // `document.test.mjs` is here because it executes lib/documents.js and lib/client.js, so a mutation in either has
  // something to fail. `plugin.test.mjs` deliberately is NOT: it imports @deepseek-ai/dsh-tools, which is not part
  // of the copied set, so it can only run in the real tree (the `--full` path does not use the copy either).
  const globs = full
    ? ['tests/*.test.mjs']
    : ['tests/storefront-*.test.mjs', 'tests/worker-*.test.mjs', 'tests/document.test.mjs', 'tests/route-modality.test.mjs', 'tests/plugin.test.mjs']
  const result = spawnSync('node', ['--test', ...globs], { cwd: dir, encoding: 'utf8' })
  return { status: result.status, output: `${result.stdout ?? ''}${result.stderr ?? ''}` }
}

async function apply(mutation, dir) {
  if (mutation.create) {
    const target = join(dir, mutation.create.file)
    await writeFile(target, mutation.create.body)
    return
  }
  // `{version}` is resolved from the copy's package.json: the builder keeps exactly ONE staged bundle, so a
  // hard-coded version here goes stale at the next release and reports PROBE ERROR instead of biting.
  const version = JSON.parse(await readFile(join(dir, 'package.json'), 'utf8')).version
  const target = join(dir, mutation.file.replace('{version}', version))
  if (!existsSync(target)) throw new Error(`mutation target missing from the copy: ${mutation.file}`)
  const original = await readFile(target, 'utf8')
  const [find, replacement] = mutation.replace
  // A `[null, text]` entry means append, for mutations that corrupt a file without editing its text.
  const mutated = find === null ? original + replacement : original.split(find).join(replacement)
  if (mutated === original) {
    throw new Error(`mutation "${mutation.name}" changed nothing — the anchor no longer matches ${mutation.file}`)
  }
  await writeFile(target, mutated)
}

async function main() {
  if (has('--list')) return list()

  const only = valueOf('--only')
  const selected = only ? MUTATIONS.filter((m) => m.name.includes(only)) : MUTATIONS
  if (selected.length === 0) {
    console.error(`no mutation matches "${only}"`)
    return 1
  }

  // Baseline first: if the copy is not green before any mutation, every verdict below is noise.
  const baselineDir = await freshCopy()
  const baseline = suite(baselineDir, has('--full'))
  await rm(baselineDir, { recursive: true, force: true })
  if (baseline.status !== 0) {
    console.error('REFUSING: the unmutated copy is not green, so a failure below could not be attributed.')
    console.error(baseline.output.split('\n').filter((line) => /^not ok|✖|ℹ (tests|pass|fail)/.test(line)).slice(0, 12).join('\n'))
    return 1
  }
  console.log(`baseline: the unmutated copy passes ${has('--full') ? 'the full suite' : 'the storefront guards'}\n`)

  const rows = []
  for (const mutation of selected) {
    const dir = await freshCopy()
    let row
    try {
      await apply(mutation, dir)
      const run = suite(dir, has('--full'))
      const named = mutation.expect.test(run.output)
      if (run.status === 0) {
        row = { mutation, verdict: 'SURVIVED', detail: 'the suite stayed green — this guard does not bite' }
      } else if (!named) {
        const first = run.output.split('\n').find((line) => /AssertionError|✖/.test(line)) ?? '(no assertion line)'
        row = {
          mutation,
          verdict: 'WRONG REASON',
          detail: `failed, but not with ${mutation.expect} — first line: ${first.trim().slice(0, 160)}`,
        }
      } else {
        const line = run.output.split('\n').find((l) => mutation.expect.test(l)) ?? ''
        row = { mutation, verdict: 'CAUGHT', detail: line.trim().slice(0, 160) }
      }
    } catch (error) {
      row = { mutation, verdict: 'PROBE ERROR', detail: error.message }
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
    rows.push(row)
    const mark = row.verdict === 'CAUGHT' ? 'CAUGHT      ' : row.verdict.padEnd(12)
    console.log(`  ${mark} ${row.mutation.name}`)
    if (row.verdict !== 'CAUGHT') console.log(`               ${row.detail}`)
  }

  const bad = rows.filter((row) => row.verdict !== 'CAUGHT')
  console.log('')
  console.log(`${rows.length - bad.length}/${rows.length} mutations caught by a guard that named the defect`)
  if (bad.length > 0) {
    console.log(`\nNOT ALL GUARDS BITE — ${bad.length} mutation(s) were not caught for the stated reason:`)
    for (const row of bad) console.log(`  - ${row.mutation.name}: ${row.verdict} — ${row.detail}`)
    return 1
  }
  return 0
}

process.exitCode = (await main().catch((error) => {
  console.error(`probe error: ${error.message ?? error}`)
  return 1
})) ?? 0
