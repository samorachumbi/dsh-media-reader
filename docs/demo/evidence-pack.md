# One real evidence pack — input, output, and the fields it refuses to claim

The acquisition plan's fourth checkpoint (Tue 24 Nov) asks for **one real evidence-pack demonstration**: input →
evidence output → uncertainty labels → install/licence path, with the actual runtime and any semantic or cloud route
stated. This is that artefact. Everything below is verbatim output from `dsh-media-reader` 0.2.3 on this machine,
captured 2026-12-05.

![The evidence pack, rendered](evidence-pack-dark-400ms.png)

## The input, and why this file

```bash
ffmpeg -hide_banner -loglevel error \
  -f lavfi -i "sine=frequency=440:duration=12" \
  -f lavfi -i "sine=frequency=554.37:duration=12" \
  -f lavfi -i "sine=frequency=659.25:duration=12" \
  -filter_complex "[0][1][2]amix=inputs=3:duration=longest:weights=1 0.8 0.6[a]" -map "[a]" \
  -ac 1 -ar 44100 -y fixtures/a-major-triad-12s.wav
```

| | |
|---|---|
| file | `a-major-triad-12s.wav` — 1,058,478 bytes |
| format | 12.0 s · 44.1 kHz · mono |
| sha256 | `ebcb4c67a90d90e4fec1b52b…` |
| rights | **rendered by us from three sines** (A4 · C#5 · E5). Unambiguous, which is exactly why this is the file in the demo |

The plan's rule was "our own or rights-cleared media". This is both.

## The output — verbatim

```
EVIDENCE PACK — 12s · mode replica · profile local
sha256 ebcb4c67a90d90e4…  ·  no generation call was made

MEASURED (computed from the samples)
  key: A major  [MEASURED]
  loudness: -26.3 LUFS (LRA 0 LU, peak -18.1 dBFS)  [MEASURED]
  energy: RMS -25.7 dBFS, dynamic range 0.2 dB  [MEASURED]
  timbre: harmonic/percussive ratio 0.522  [MEASURED]
  onsets: 1 loudness onsets (0.08/s)  [MEASURED]

INFERRED (measured, not decisive — do not quote as fact)
  chords: 1 segments (A major@0s)  [INFERRED]

NOT CLAIMED (no measurement stands behind these)
  tempo: —  [UNVERIFIED] no pulse was measurable in this audio
  regions: 0 novelty regions  [UNVERIFIED]
  instruments: —  [UNVERIFIED] no stem separation and no instrument classifier ran.
                Naming instruments from a mix would be a guess; the assisted profile
                routes this to a native audio model
  genre/vibe: —  [UNVERIFIED] the local profile makes no semantic call.

coverage: 12s of 12s analysed  [MEASURED]

NOT RUN (stated, not silently missing)
  local stems (Demucs): not installed on this machine
  MIDI (Basic Pitch): not installed; the lightweight polyphonic route is planned, not built
  OCR (on-screen text): tesseract is not installed on this machine
  semantic pass: profile "local" makes no model call
  stems (Kie Suno separation): profile "local" uploads nothing
  generation (Kie): this is stage 1: no generation call is made

preserve anchors (7 measured): source, music.key, music.loudness, music.energy,
                                music.timbre, music.onsets, music.analysisWindow
preserve with caution (1 inferred): music.chords
```

Full machine-readable pack: [`evidence-pack.json`](evidence-pack.json).

## What it cost, and what it touched

| | |
|---|---|
| profile | **local** — no model call, **no network call**, nothing uploaded |
| runtime | stage artefacts written between `23:01:33.9` and `23:01:38.1` → **4.2 s** for the analysed stages (the whole tool call also includes process start) |
| whisper | **not involved** — this file is DSP-only, which is why the semantic fields are empty rather than wrong |
| coverage | 12 s of 12 s analysed `[MEASURED]` |

The 4.2 s is measured from the pack's own stage timestamps on disk, not from a stopwatch around a chat turn. It is
the honest number for the pipeline; it is not a benchmark of your machine.

## Install and licence path

```bash
git clone https://github.com/samorachumbi/dsh-media-reader ~/projects/Video_Image_Voice
cp -a ~/projects/Video_Image_Voice ~/.dsh/profiles/web/node_modules/dsh-media-reader
rm -rf ~/.dsh/profiles/web/node_modules/dsh-media-reader/{.git,node_modules,test}
```

`dsh plugin add` is the one thing **not** to do — it duplicates `@deepseek-ai/dsh-*` and kills every tool call with
`Cannot split ... prepare`. Commercial team licence: **$79 one time, 12 months of updates**, at
`store.itikia.co.ke`. Custom features, hosting and an SLA are not included — that is the offer, not a footnote.

## What this demo does not prove

- **Not a benchmark.** One 12 s synthetic triad. It says nothing about a 40-minute podcast, a noisy field recording, or
  a mix where the "key" is genuinely ambiguous.
- **Not accuracy evidence.** A synthetic A-major triad is the easy case; naming the key is a measurement this fixture
  cannot stress. The `[INFERRED]` chord and the four `[UNVERIFIED]` fields are the honest half and they stay honest here.
- **Not the assisted profile.** The semantic/cloud route (Kie) was not run, so nothing here is evidence about it.
- **Not a client workflow.** No rights issue, no client confidentiality, no approval chain — the parts that make a real
  workspace hard.

## Reproduce it

```bash
# make the fixture (command above), then:
media_evidence(path="fixtures/a-major-triad-12s.wav", profile="local", mode="replica", shots=4, lyrics=false)
```
