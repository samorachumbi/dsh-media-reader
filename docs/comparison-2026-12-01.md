# Free vision plugins vs dsh-media-reader — a measured comparison (2026-12-01)

> **17-second demo of the plugin itself:** [`docs/media/explainer-9x16.mp4`](media/explainer-9x16.mp4) —
> a drop on a text-only model lands the reading in the draft; the same drop on a vision model keeps a thumbnail;
> a video drop returns a timestamped transcript. Captured from the running app, not illustrated.
>
> **Need a plugin built for your own workflow?** <https://store.itikia.co.ke/plugin-services.html> ·
> samora@itikia.co.ke

This is a hands-on comparison, not a opinions piece. Two free DSH plugins were vetted, installed from
their published artifacts, and run against the same four fixtures as `dsh-media-reader`. Every claim
below has a version, a command or a log behind it. Where a free plugin wins, it is written down.

**Environment:** Ubuntu, Node v24.20.0, Python 3.12.3, ffmpeg present. Installed harness
`@deepseek-ai/dsh@0.1.1-rc.2`; current release line `@deepseek-ai/dsh@0.2.2-rc.5` (npm `latest`).
All image runs used one provider and one model — `deepseek-v4-flash-vision-exp` at
`api.deepseek.com` — so image quality differences are the client, not the model.

## The contenders

| | `dsh-media-reader` 0.2.3 (this repo) | [`dsh-media-skills`](https://github.com/MJorgin/dsh-media-skills) 0.7.1 | [`dsh-vision-complete`](https://github.com/Yts1919/dsh-vision-complete) |
|---|---|---|---|
| Licence | Commercial, $79 / KSh 10,000 per team, 12 months updates | MIT, free | MIT, free |
| Package | npm-style tarball + skills (copy-restore install) | npm plugin | skills + scripts repo, **no npm package** |
| Maintained | 2026-12-02 | 2026-11-06 | **2026-08-16 (stale)** |
| Install on Ubuntu | copy-restore into profile `node_modules` | README says `dsh plugin add` | PowerShell/BAT installer (Windows-first) |

## Fixture 1 — image (`hello.png`, 640×360, "HELLO MEDIA")

| Client | Result |
|---|---|
| `dsh-media-reader` — `media_image` via the harness route | correct, **1.68 s**, no separate key |
| `dsh-media-skills` — `vision-review` | correct, exit 0; six-engine failover chain logs each engine (GLM skipped without a key, DeepSeek used). `--structured` (summary / OCR lines / layout regions / uncertainty) **failed once, then passed on retry** |
| `dsh-vision-complete` — `vision.py chat` | correct, exit 0, any OpenAI-compatible endpoint |

## Fixture 2 — spoken video (`talking.mp4`, 7.3 s, h264 + aac)

| Client | Result |
|---|---|
| `dsh-media-reader` — `media_video` | **timestamped transcript**, local faster-whisper, no upload |
| `dsh-media-skills` | **unhandled crash** — `PIL.UnidentifiedImageError: cannot identify image file` |
| `dsh-vision-complete` | video lives in its `qwen-mm-plugins` MCP half (Windows + `uvx` + DashScope); the shipped `vision.py` gets a provider **400** on a video file |

## Fixture 3 — speech audio (`speech.wav`, 7.3 s mono)

| Client | Result |
|---|---|
| `dsh-media-reader` — `media_audio` | transcript + JSON + SRT, local faster-whisper base int8, **realTimeFactor 0.88**, language en p=0.96 |
| both free plugins | **no audio tool exists** — both CLIs accept image paths only |

## Fixture 4 — music / evidence pack (`synth-chords.wav`, 12 s, synthetic A-major triad)

| Client | Result |
|---|---|
| `dsh-media-reader` — `media_evidence` (local profile) | 12 s pack: key, loudness, energy, timbre, onsets tagged **MEASURED**; tempo, instruments, semantics tagged **UNVERIFIED / NOT RUN** by name; no generation call; 7 preserve anchors |
| both free plugins | nothing — no audio analysis in either |

Honest note on our own column: the synthetic ground truth is A major and the pack reported **C# minor**
(relative-key ambiguity). It stays in this comparison as a measured disagreement.

## Platform support (the axis that actually decides installs)

| | 0.1.1-rc.2 (installed here) | 0.2.2-rc.5 (current `latest`) |
|---|---|---|
| `dsh-media-reader` | runs live | **host half + all tools PASS** in a real model turn |
| `dsh-media-skills` | **fails activation** — `pending (waiting for service: skills)`, bundle declares a v0.1.6+ runtime | PASS — Images page mounts, keyless Flux generation produced an image |
| `dsh-vision-complete` | `vision.py` runs anywhere; install path is Windows-first | same |

Skills surface in 0.2.x is the **`/` composer menu**: media-skills registers `/vision-review` and
`/media-tools`; media-reader registers its media skills (e.g. `/media-reading-discipline`).

## Where the free plugins win

- **A DIY pipeline is real, too.** A DSH plugin author I interviewed built the same thing himself — a local
  small multimodal model describing the image, then handing text to the larger model — and says it works well
  for his workflow. Writing it costs about a day and re-derivation on every harness release; what it does not
  cost is a licence. That is the real alternative this comparison is measured against.
- **Price.** Free, MIT, no strings. For image-only needs they are the correct choice.
- **Image generation.** `dsh-media-skills` generates images — keyless Flux via Pollinations, plus
  BYO providers — with a proper Images page on 0.2.1+.
- **Provider breadth.** media-skills runs a six-engine failover chain; `vision.py` presets span
  OpenAI / GLM / Kimi / Qwen / SiliconFlow / Ollama.
- **Structured visual QA.** media-skills' `--structured` JSON contract (OCR, layout, uncertainty).

## Where this plugin wins

- **Audio, video and documents** — neither free plugin reads them, at all.
- **Local transcription** — whisper on this machine; audio/video never uploaded.
- **The evidence pack** — DSP measurements with explicit MEASURED / INFERRED / UNVERIFIED / NOT RUN
  labels, so an uncertain field is named instead of guessed.
- **A licensed, hash-verified build with a person accountable** — for teams whose procurement or
  security review asks who owns the dependency.

## What this comparison does not establish

- media-skills' GLM-4V-Flash primary engine was not exercised (no GLM key in the test environment);
  only its DeepSeek fallback engine ran.
- `dsh-vision-complete`'s video MCP path was not installed (Windows + `uvx` + DashScope gated).
- No real (non-synthetic) music track; per-call cost/credits were not priced.
- The 0.2.x composer chip for media-reader was the one defect found and FIXED (0.2.2 declared the
  inject list; 0.2.3 reads the selected model from the composer's model directory); re-verified on
  0.1.1-rc.2 and 0.2.2-rc.5 — chip renders, drop reads, and vision vs text-only routes behave
  differently BY DESIGN, which no free competitor does.

## Reproduce

```bash
# fixture set: hello.png, talking.mp4, speech.wav, and a 12 s A-major triad rendered with ffmpeg
npm install --prefix /tmp/dsh-022 @deepseek-ai/dsh@0.2.2-rc.5      # scratch prefix, never global
DSH_HOME=/tmp/dsh-022-home dsh web --port 3097                    # copy-restore the plugin, never `dsh plugin add`
```

Commercial licence: **<https://store.itikia.co.ke>** — $79 / KSh 10,000 per team, one time, 12 months
of updates. If you only need to read images, use the free plugins above; they are good.

Need a plugin built for your own workflow? **<https://store.itikia.co.ke/plugin-services.html>** ·
samora@itikia.co.ke
