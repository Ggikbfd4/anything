# Project status — single ClipAnything interface

## Free/Pro plans, Paddle Billing and rewarded downloads (2026-12-05)

- **One source of truth for the plan.** `server/app/billing.py` stores a
  subscription row per user and resolves Pro only while the Paddle status
  grants access: active/trialing until the paid period ends, cancelled until
  the period end, and past-due through a three-day grace window. The API, the
  retention scan and the interface all read that same decision.
- **Backend enforcement, not just hidden buttons.** Free requests are limited
  to 3 or 5 clips and the Hormozi, Creator Pop and TikTok Hype caption styles;
  Pro may request 3, 5, 8 or 10 and every style. Caption editing, trimming and
  re-rendering endpoints are Pro-only. Clip and ZIP downloads consume one
  rewarded-ad grant per clip on Free; Pro downloads consume none.
- **Paddle Billing.** The server creates the checkout transaction (secret API
  key never reaches the browser), returns only the public client token and
  price, and verifies every webhook's `Paddle-Signature` HMAC over the exact
  raw body with a five-minute timestamp tolerance. Events are processed once
  by event id. Subscription activation, cancellation, pause and payment
  failure update the plan; nothing in the browser can grant Pro.
- **Rewarded ads without a fake timer.** A Free download opens an ad session
  bound to the user, job and clip. The provider's server-to-server callback
  (`POST /api/ads/ssv`) must present the shared server key and the session
  token before the session becomes rewarded; only then can the download
  endpoint consume it. If no provider or ad tag is configured, the gate says
  so and offers Pro instead of simulating an ad.
- **Plan-based retention.** Completed projects keep the existing persisted
  deadline and cleanup thread, but the effective deadline is now 30 minutes on
  Free and 24 hours on Pro (`PRO_PROJECT_TTL_MINUTES`), resolved from the
  owner's current plan. Processing jobs are still never deleted.
- **Interface.** The studio and My Projects show a Free/Pro pill, locked 8/10
  clip choices, locked caption styles with the three Free styles first, a
  Pro-locked Reel editor, an Upgrade/Manage-plan dialog with Paddle checkout
  and the customer portal, and the rewarded-ad download gate.
- **Verified here:** `npm run build`, `npm run lint` (zero warnings), `npm test`
  (136/136) pass; server `python -m unittest discover -s tests` passes 122/122,
  including new plan rules, webhook signature/tamper/replay, event
  idempotency, cancellation, payment failure, ad SSV/grant consumption,
  download bypass attempts, ZIP all-or-nothing grants and plan retention.
- **Not verifiable here:** a live Paddle Sandbox checkout/webhook round trip,
  a real rewarded-ad provider callback, and browser QA of the new dialogs
  need the owner's Paddle account, ad tag and a browser. They are documented
  as open unknowns rather than claimed as tested.

## Automatic 30-minute project expiration (2026-12-05)

- **Deadline persisted with the job.** When processing reaches `done`,
  `server/app/main.py` records `completed_at` and `expires_at` (30 minutes by
  default, `PROJECT_TTL_MINUTES`) in the job JSON stored in SQLite. Later edits,
  caption renders or restarts never extend the deadline. Jobs completed before
  this feature get a deadline from their last saved update on load.
- **Background cleanup.** A daemon thread started by the FastAPI startup hook
  wakes every 60 seconds (`PROJECT_CLEANUP_INTERVAL_SECONDS`) with an event wait,
  scans the in-memory registry and permanently deletes expired completed
  projects: the whole job folder (source video, Reels, ZIP, posters, previews,
  captions, transcript, analysis JSON, temporary files), the in-memory entry and
  the `jobs` database row. It runs once at startup, so a deadline that passed
  while the server was stopped is settled immediately.
- **Processing is never deleted.** Only `step == "done"` jobs can expire. A
  caption re-render that is still writing files is cancelled and deferred to the
  next pass instead of having its folder removed mid-FFmpeg.
- **Ownership and interface.** Expired projects are filtered from
  `GET /api/jobs`, rejected by the job/clip/download endpoints, and the new
  owner-checked `DELETE /api/jobs/{id}/project` permanently deletes a finished
  project. My Projects shows a live per-project countdown, removes a project at
  zero, refreshes while countdowns exist, closes an expired preview, and offers
  a confirmed Delete action for finished or stopped projects.
- **Database handles.** The jobs SQLite connection now really closes at the end
  of each `with` block (the stdlib context manager only commits), which prevents
  a leaked handle from keeping `jobs.db` locked on Windows.
- **Verified:** `npm run build`, `npm run lint` and `npm test` (132/132) pass;
  `python -m unittest discover -s tests` passes 92/92, including new tests for
  the one-time deadline, full folder/database/memory deletion, active-job
  safety, busy-render deferral, the real background loop, app startup/shutdown
  wiring, restart persistence, legacy jobs without a deadline, list hiding and
  cross-user access/deletion isolation.
- **Not verifiable here:** a real 30-minute wall-clock wait in a deployed
  server and the browser countdown were not exercised in a live browser; the
  logic is covered by unit tests and the production build.

## Audio intelligence, speaker separation and multimodal highlights (2026-12-05)

- **Measured audio intelligence.** `server/app/audio_intel.py` reads the real
  mono 16 kHz WAV extracted for Whisper and measures short-window RMS, peak,
  silence, emphasis, dynamic range and a 20th-percentile noise floor. There is no
  simulated energy or random value; empty audio returns empty frames. The job
  reports `audio.engine = "rms-spectral"`, the measured speech rate and the
  aggregate silence/emphasis ratios. Emphasis means a frame is louder than the
  recording's own typical voiced level, not emotion detection.
- **Real diarization.** `server/app/diarization.py` splits the transcript into
  speech units at word gaps (or fixed 4 s blocks when no word timings exist),
  computes 40-dimensional MFCC mean/std embeddings from the actual samples,
  groups units with average-linkage agglomerative clustering, selects the
  speaker count by silhouette, and writes `speaker_id`/`speaker_label` onto
  transcript segments. Turns, per-speaker duration and confidence are stored in
  `speakers.json`. The engine is declared as `mfcc-agglomerative`, so it is
  never presented as ECAPA/pyannote.
- **Speaker-to-face evidence.** After vision runs, speaker turns are matched to
  visible face tracks by measured time overlap, track persistence, detection
  score and box area. The result is labelled `temporal-cooccurrence`; it is
  evidence about who was on screen while a voice spoke, not identity or lip-sync.
- **Multimodal highlight score.** `choose_highlights` now combines transcript
  density/coverage/diversity/sentence completeness/duration fit with measured
  audio energy and emphasis, speaker count/turn changes and the existing face /
  object signals. Each candidate records a transparent `score_breakdown`,
  short human-readable `reasons`, its dominant speaker and per-speaker seconds.
  Clip edges snap to word boundaries without breaking the duration limits, and
  the candidate loop keeps monotonic bounds.
- **Frame motion and scene cuts.** The vision pass now measures, on each sampled
  frame, coarse inter-frame motion, mean brightness/contrast and a
  histogram-correlation scene cut. Highlight scoring includes motion and scene
  changes, and `vision.json`/the job summary expose them. These are measured
  between sampled frames (up to 60), not optical flow or every frame; OCR is
  still not included.
- **Honest failure behaviour.** Audio analysis or diarization failure records
  `engine: "unavailable"` with the real exception text and lets transcription,
  vision and rendering continue; a missing model was never replaced with a fake
  result. `GET /api/health` reports both engines.
- **Verified:** `npm run build`, `npm run lint` and `npm test` (128/128) pass;
  server `python -m unittest discover -s tests` passes 81/81, including new
  synthetic-signal tests for silence/emphasis, two-voice clustering,
  no-speech handling, word-boundary snapping, visual motion/scene metrics and
  audio/speaker evidence in highlights. Tests run with
  `server/.venv/Scripts/python.exe`.
- **Not verifiable here:** accuracy of MFCC clustering on noisy, overlapping or
  musical real-world audio was not benchmarked; no neural speaker model was
  downloaded. Browser rendering of the new evidence chips and the real end-to-end
  job path were not exercised in a browser in this workspace.

## Reel preview redesign and multi-section editor (2026-12-05)

- **Preview layout.** The Reel modal is now a single centred column: the full
  original filename followed by `— Clip #n` in the header, a stage that centres
  the complete frame both ways (object-fit contain), and a compact footer with
  duration/ratio/date, Download MP4 and Edit this Reel. The large transcript
  panel was removed from the preview.
- **Real timeline editing.** Each Reel keeps a list of clip-local segments in its
  own caption state. The editor can trim either edge with draggable handles (or
  numeric inputs), split at the playhead, delete a middle section, and preview
  the result immediately: playback skips deleted sections and stops at trimmed
  edges. Timestamps are repaired and merged by `server/app/timeline.py` and its
  browser twin `src/engine/server/timeline.ts`; a split never drops words and a
  cue crossing a cut is clipped into both sides.
- **Non-destructive.** The generated clip window on the job result
  (`start`/`end`) is never overwritten. Edits live in `caption-{n}.json`, the
  source video is untouched, and a Reel can be re-edited later. Each Reel has
  independent state and its own render.
- **Caption placement.** Captions can be dragged anywhere on the frame
  (horizontal 10–90 %, vertical 2–90 %) with arrow-key fine tuning. The same
  anchor is written into the ASS `\pos` and used by the preview; Capite template
  defaults and typography are unchanged. The editor's range extends Capite's
  documented 5–50 % slider without modifying its style catalogue.
- **Clean preview.** `GET /clips/{name}/preview` renders (once, cached) the
  original clip window with the real tracked crop but no burned captions, so the
  editor overlay is never stacked on old caption pixels. If it is unavailable
  the editor falls back to the last rendered MP4 and says so.
- **Save and render.** Save persists style, settings, cues and segments without
  re-transcribing. Render cuts the kept sections, burns each segment's slice of
  the ASS track with libass, concatenates the parts without re-encoding, and
  replaces the Reel MP4. It runs in the existing single render worker so two
  FFmpeg jobs never compete on a 2-vCPU host.
- **Verified:** a real 320×240 source rendered through
  `_render_caption_job` with two kept segments produced a 4.02 s 1080×1920
  H.264/AAC MP4, and a frame-level luma comparison against the same render
  without captions showed a mean difference of ~1.9 (captions are visibly burned
  in). The cached preview endpoint produced the 5 s uncaptioned window.
  Frontend: 122 tests, typecheck, lint and production build pass. Server: 52
  tests pass, including the timeline, cue slicing and a real FFmpeg concat.
- **Not verifiable here:** pointer dragging, video seeking and the rendered-MP4
  toggle in a real browser; no browser was available in this workspace. The
  editor's CSS preview is still an approximation of libass rasterisation (same
  grouping, font metrics, colours and positions, but not the same text shaper).

## Capite caption system (2026-12-04)

- **Replaced the custom caption styles.** The old four server styles and the
  twelve browser styles, their CSS animations and their ASS event code were
  removed. The caption catalogue is now Capite's 27 templates, loaded from
  Capite's own `caption-styles.config.json` (MIT licensed) on both the server and
  the client. `styleModel.ts`, `CaptionPreviewStage.tsx` and the old
  `.final-style-*`/`.style-sample` CSS were deleted.
- **Same engine on both sides.** `server/app/capite_render.py` is a port of
  Capite's `subtitles.generate_ass`: same word grouping (character budget, two
  lines), same per-word events, same animation tags (`highlight`, `karaoke`,
  `scale`, `bounce`, `pop`, `glow`, `box`), same margins and bottom-centre
  positioning. `src/engine/captions/capiteAss.ts` is the browser twin used only
  by the local FFmpeg.wasm editor. libass performs the actual rendering in both.
- **Fonts are local.** All Capite typefaces (Montserrat, Bebas Neue, Inter,
  Bangers, Plus Jakarta Sans, Syne, Playfair Display, Orbitron, Cinzel, JetBrains
  Mono, Poppins, Outfit, Permanent Marker) are vendored as OFL files in
  `public/fonts` and `server/fonts`, with attribution in `CAPITE-FONTS.md`.
  Arabic uses the bundled Noto Sans Arabic fallback.
- **Gallery UX.** The setup page now shows the full animated style gallery with
  category filters and Capite's descriptions/best-for metadata. The Reel caption
  editor (`ServerCaptionEditor`) uses the same gallery and a real video preview
  (`CapiteCaptionStage`) that draws the same groups as the renderer. Selecting a
  template restores its own typography and colours; position is Capite's 5-50 %
  from-bottom slider; edits can be saved and re-rendered without re-transcribing.
- **Verified end to end on a real sample.** A 8-second 9:16 Reel was rendered
  from a real source with `hormozi` and `crimson-pop`: both outputs were
  1080×1920 with an AAC audio stream, had different hashes, and differed from an
  uncaptioned render by a mean pixel difference of 17.8 / 13.8 in the caption
  region (i.e. the captions are visibly burned in). The ASS is also burned by
  FFmpeg with the vendored fonts in a standalone test.
- **Tests:** 116 frontend tests and 41 server tests pass; typecheck, lint and the
  production build pass. New tests assert that the frontend catalogue matches the
  server JSON for all 27 styles, that every template renders events, that box,
  karaoke, Arabic and position settings reach the ASS, and that the merge
  fingerprint still invalidates on edits.
- **Known limits:** Capite's exact `pysubs2` object model is not a dependency;
  the ASS output is a byte-level port of its event semantics, not the library
  call itself. Pixel-level comparison of the browser preview against libass in a
  real browser was not run here. The person's request to "install and run
  Capite itself" was interpreted as integrating its caption engine into
  ClipAnything rather than replacing the app with Capite's Flask/Next.js stack.

## Current state

The Open Full Studio option and the separate NovaClip Studio are gone. `src/main.tsx` imports and renders `FirstStep` directly; there is no `App.tsx`, `NovaClip.tsx`, studio state provider, seven-tab shell, handoff path or second interface. The original one-box ClipAnything screen is the main and only interface.

The post-render `FinalVideoStudio` modal is retained as the caption editor attached to a clip render. It is not a separate website, route or studio entry: it opens only after a clip has been encoded and returns to the same upload card when closed.

## Retained tools in the only interface

- **Upload and preview** — drag/drop or file picker, 500 MB validation, browser-playable MIME/extension detection, real object-URL playback, native and custom play/pause/seek/mute, time label, decode errors and duration fallback.
- **Online import** — direct video links fetched by the browser and YouTube links through the first-screen route selector: Automatic public Cobalt-compatible resolvers with Hugging Face Space fallback, explicit Space route, or a custom resolver with optional API key. Cobalt v11 requests, split-tunnel merge, CORS proxy, 450 MB cap, byte progress, cancellation and honest errors remain.
- **Transcription** — local Whisper via Transformers.js in a worker after real WebGPU probing and FFmpeg.wasm 16 kHz mono extraction. `Xenova/whisper-tiny` default, `onnx-community/whisper-base` option, English/Arabic, Auto/WebGPU/CPU-WASM, real progress, cancel/retry and transcript download.
- **Clip workflow** — Clip Length presets (15–30s, 30–60s, 60–90s), Next-driven highlight detection from transcript + measured audio + observed scene/motion signals, real word/sentence-boundary packing, editable boundaries, source preview and honest source-too-short reporting.
- **Ratio and tracking** — exactly 9:16, 16:9 and 4:5; Auto (MediaPipe faces then YOLOS objects), faces only, objects only or centre crop; real animated crop paths with prediction, smoothing, containment, hard-cut snapping and a Crop path preview.
- **Export** — single-source H.264/AAC FFmpeg.wasm MP4 from the original file, selected ratio crop/scale, preserved audio, real progress, cancellation, uncaptioned re-download and fresh re-render after edits.
- **Captions** — clip-local cues from the transcript, twelve distinct final styles, six bundled OFL fonts, typography/colour/box/outline/shadow/speed controls, RTL, letterbox-aware drag/resize, and a two-step **Merge Captions** → **Download with Captions** flow. One normalized caption model drives both the CSS preview and the ASS/libass burn-in, including font, size, weight, colours, box, outline, shadow, alignment, margins and per-word centres; there is no separate burned-caption styling system. Merge burns ASS/libass subtitles into a new MP4, preserves source resolution/audio, reports progress and supports cancellation. The download is hidden until merge succeeds and is invalidated by any caption, timing or style edit; the merged MP4 then becomes the editor preview.

## Removed with the separate studio

Deleted: the lazy seven-tab `App.tsx`/`App.css`, `NovaClip.tsx`, `src/state/*`, studio pipeline/project/audio-intelligence modules, multi-panel composition, OCR/Tesseract, CLIP context, gaming profiles, CTC/Silero/diarization/semantic review, their workers and obsolete tests, plus the stale `NovaClip-complete.zip` and unused `eng.traineddata`. Direct `onnxruntime-web` and `tesseract.js` dependencies were removed from `package.json` and the lockfile; `onnxruntime-web` remains only as a transitive Transformers.js requirement for Whisper/YOLOS.

`tests/singleInterface.test.ts` asserts the removed paths stay absent, the production entry mounts `FirstStep` directly, no full-studio handoff text/symbols remain, retained tools stay wired and the dependency boundary holds. `tests/captionExport.test.ts` covers the retained post-render caption editor, the gated merge-before-download flow, real burned-in MP4 export and merge fingerprint invalidation. `tests/captionParity.test.ts` asserts the CSS preview and ASS writer derive font, size, weight, colours, box, outline, shadow, alignment, margins and per-word centres from the same normalized model.

## Verification

`npx tsc -b --pretty false`, `npm run lint`, `npm test` (**121/121**), `npm run build` and Craft Anything `rebuild_check` all pass after the removal, the final two-step caption-merge implementation and the shared caption style/layout model. Burned-in per-word events now span the whole cue, keep cumulative highlight colour, write numeric font weight, and use real word timestamps for every transition (including typewriter reveals). `dist/` was regenerated by `npm run build`; only `transcription.worker` and `visual.worker` remain as built worker entries.

The refreshed archive in the workspace root contains the current source, tests, docs, config, public assets, server source and regenerated `dist/`, and excludes `node_modules`, virtual environments, server job data, Craft Anything records and stale archives.

## Still manual

Live browser model download/WebGPU/WASM behavior, public Cobalt and Hugging Face Space success, full FFmpeg export, and pixel-level CSS-vs-libass caption parity were not run here. The two renderers now share normalized values and word centres, but exact glyph rasterisation, RTL shaping and animation interpolation still need representative browser QA. Build, lint, unit tests, static render-plan checks and `rebuild_check` pass; no fake results or simulated progress are used.


## Server editor, trimming and hardening (2026-12-04)

- **Post-render caption editing on the server.** New endpoints read/save the normalized caption state per clip and re-render it asynchronously: `GET|PUT /api/jobs/{id}/clips/{name}/captions`, `POST .../captions/render`. The same `captions.py` model drives the browser preview and the libass burn-in; a render queue with per-clip status prevents duplicate renders, and any edit marks the previous render stale.
- **Caption editor UI** (`ServerCaptionEditor`): real MP4 preview, style picker, font, size, weight, spacing, position, alignment, RTL/uppercase/italic/outline, colours, box opacity, shadow, per-cue text and timing, per-word text/timestamp editing, and a merged-video render with progress. Download stays in the player and always returns the currently rendered file.
- **Clip trimming**: `POST /api/jobs/{id}/clips/{name}/trim` trims a clip to a smaller source window, rebuilds captions from the transcript and re-renders.
- **Honest timing labels**: editing a cue or word now marks its timing `estimated` instead of keeping a `forced` label for distributed times.
- **Cancellation that really stops work**: `DELETE /api/jobs/{id}` sets a per-job cancel event; FFmpeg processes are terminated, stages stop at their next checkpoint, partial clips are removed and the job ends as `cancelled`. The studio's Cancel button calls it.
- **Real progress**: upload byte progress (XMLHttpRequest), Whisper segment progress and per-frame vision progress now feed the job status instead of a static bar.
- **Vision robustness**: missing model files return an explicit `unavailable` result with the reason instead of failing the whole job; the YOLOX decoder is generic over anchor count and class count; detections are stabilized with a bounded smoother before the FFmpeg crop expression is built.
- **Ops fixes**: WAL SQLite with a busy timeout for concurrent progress writes, cached result archives, CORS for PUT/DELETE, required `CLIP_JWT_SECRET`, no machine-specific YouTube cookie/deno paths (env-driven), complete `requirements.txt`, fonts copied for Docker/libass, and a Docker image with the media libraries MediaPipe/OpenCV need.
- **UI**: project list polls while jobs are active, failed/interrupted/cancelled jobs are shown under "Needs attention", clips get a ZIP download, posters refresh after a caption re-render, and the last used format/length/caption choices are remembered.
- **Tests**: 121 frontend tests (new: server caption model helpers, upload progress/abort) and 34 server tests (caption normalization/ASS, YouTube URL validation, highlight selection, crop expressions and smoothing, YOLOX decoding, track association).
- **Not done / not verifiable here**: browser QA of the new editor in a real browser, Docker image build, YouTube downloads, speaker diarization, OCR/gaming profiles and WebGPU inference. Those remain clearly labelled limitations rather than simulated features.


## Server-processing migration (2026-11-26)

- Added a FastAPI processing API in `server/app/main.py` with chunked uploads, a bounded queue, exactly one CPU worker, CPU INT8 Faster-Whisper, staged FFmpeg processing, ZIP packaging and job status/download endpoints.
- Connected the primary upload interface to the API. The browser now previews/selects the source and uploads it; the former browser-side transcription/highlight/export UI is hidden from the active workflow.
- Added `VITE_API_URL` support, `.env.example`, server deployment documentation and startup cleanup for old job folders.
- The server pipeline now crops with real face/object tracking when the vision models are present (a stabilized animated FFmpeg crop), degrades to a centred crop with a recorded reason when they are not, and burns captions from the shared caption model. A browser caption editor over the rendered server clip re-renders through the API.
- Validation: the frontend typecheck, lint, build and 121 unit tests pass; 34 server unit tests pass. The server was also exercised end to end on a real 25-second video sample (Whisper transcription, clip selection, FFmpeg render, caption re-render, trim, cancellation) and through the ASGI HTTP endpoints (auth, caption GET/PUT/render, clip stream, poster, ZIP download). Live browser interaction, Docker image builds and public YouTube downloads were not run in this workspace.
