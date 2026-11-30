# Committed images — read, not just scanned

Census B11: a lexical scan cannot read a PNG. Every committed image below was opened with the plugin's own
vision route on 2026-11-30 and read for what it COMPOSES — specifically whether it renders private material:
personal names, account handles, home paths, business figures, customer data.

## Verdict

**None of the 14 unique images composes private material.** The only identity strings present are public
business facts: "ITIKIA Digital Solutions, Nairobi, Kenya", the business email `hello@itikia.co.ke`, the
public repository `github.com/samorachumbi/dsh-media-reader`, model names, and sample readings of the
`hello.png` fixture. That is exactly what the storefront is meant to show.

## What each image composes

| file (unique hash) | composes | private material |
|---|---|---|
| `store/evidence/page-1440.png` | placeholder-brand storefront draft (ITHACA DIGITAL SOLUTIONS), $79 card, old stats | none |
| `store/evidence/page-1440-dark.png` | placeholder-brand dark draft (HTMX DIGITAL SOLUTIONS), $79, old stats | none |
| `store/evidence/page-768.png` | placeholder-brand draft (Hexa Digital Solutions), $79 + $5/mo, old stats | none |
| `store/evidence/page-390.png` | placeholder-brand draft (AETHRA DIGITAL SOLUTIONS), $79 | none |
| `store/evidence/page-320.png` (3 segments) | ITIKIA storefront, 0.1.2-era: 18/18, 107/107, 76 files, `sha256sum … 0.1.2` | none |
| `store/evidence/page-320-dark.png` (3 segments) | ITIKIA storefront dark, 0.1.2-era, "5 tools", checkout-not-open copy | none |
| `fixtures/hello.png` (×3 paths) | "HELLO MEDIA" white text on dark blue, 640×360 | none |
| `fixtures/fake.png` | 64×64 solid red JPEG wearing a `.png` name — the deliberate IMAGE_TYPE_MISMATCH fixture | none |
| `fixtures/huge.png` | solid blue field, 2048×1536 | none |
| `docs/images/drag-over.png` = `store/assets/drag-over.png` | composer with highlighted drop chip, OLD label "Drop media" | none |
| `docs/images/drop-analysis.png` = `store/assets/drop-analysis.png` | hello.png reading in the draft, OLD chip label | none |
| `docs/images/dual-drop.png` | hello.png reading, old chip label, "Select model" | none |
| `store/assets/favicon-32.png` | blue "i" glyph on white | none |
| `store/assets/apple-touch-icon.png` | blue "i" glyph on black | none |

## Staleness found by the read (not by the scan)

Six `store/evidence/*.png` captures and the two store assets predate the current release: they show 0.1.2-era
stats (107/107, 76 files, "5 tools") and the old chip label "Drop media", while the live page says 266/266,
81 files, 6 tools, "Drop file". Two of them (`store/assets/drag-over.png`, `drop-analysis.png`) are embedded in
the deployed storefront. Refreshed on 2026-11-30 from the live page and a live session; see the re-read below.

## Re-read after refresh (2026-11-30)

| file | composes | private material |
|---|---|---|
| `store/assets/drag-over.png` | live composer, chip "📎 Drop file" highlighted | none |
| `store/assets/drop-analysis.png` | live drop of hello.png: reading in draft, "Drop file" | none |
| `store/evidence/page-320.png` | live storefront at 320px, 0.2.1 copy | none |
| `store/evidence/page-390.png` | live storefront at 390px | none |
| `store/evidence/page-768.png` | live storefront at 768px | none |
| `store/evidence/page-1440.png` | live storefront at 1440px | none |
| `store/evidence/page-1440-dark.png` | live storefront at 1440px, dark | none |

Method: captured with `scripts/capture.mjs` against `https://store.itikia.co.ke` (storefront) and a live
session on the running harness (composer), then read through `media_image` on the text-only route.
