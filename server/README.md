# ClipAnything processing server

The browser selects and previews a source video, chooses options, uploads it,
shows real job progress and downloads the result. Transcription, highlight
selection, tracked crops, caption burn-in and MP4 encoding run on this server.

## Pipeline

1. `ffprobe` reads duration and frame size.
2. FFmpeg extracts mono 16 kHz audio.
3. Faster-Whisper transcribes it (CPU INT8 by default) with word timestamps.
4. `audio_intel.py` measures real short-window RMS, peak, silence, emphasis and
   dynamic range from that audio, and reports the measured speech rate.
5. `diarization.py` splits the transcript at word gaps, embeds each speech unit
   with MFCC statistics, clusters units with average-linkage agglomerative
   clustering and writes anonymous speaker turns onto transcript segments.
6. YOLOX-Nano + MediaPipe sample up to 60 frames for faces, objects and track ids;
   each sampled frame also measures coarse motion, brightness/contrast and a
   histogram-based scene cut. Visible face tracks are then associated with
   speaker turns by measured time overlap (co-occurrence, not identity).
7. Highlight windows are scored from transcript density, speech coverage,
   sentence completeness, measured audio energy/emphasis, speaker changes and
   the observed visual signals. Edges snap to word boundaries when possible.
8. Each clip is rendered in one FFmpeg pass: tracked crop to the chosen ratio,
   then libass caption burn-in from Capite's 27-template ASS engine
   (`app/capite_render.py`), driven by the same caption model the editor uses.
9. Clips, transcript, audio analysis, speaker turns and vision JSON are packed
   into a ZIP.

A cancelled job terminates its FFmpeg process, and a failed job never stays
silently in memory: the UI lists it under "Needs attention".

## Small-server profile

Designed for a Linux x86_64 host with 2 vCPU, 8 GB RAM and no GPU:

- one background worker, so heavy jobs never overlap;
- Faster-Whisper `tiny`, CPU INT8, one model instance, beam size 1, two threads;
- FFmpeg `veryfast`, CRF 22 and two threads;
- a bounded queue (3 pending/active jobs by default);
- 500 MB maximum upload by default;
- every successfully completed project is permanently deleted after its
  plan's retention window (30 minutes on Free, 24 hours on Pro by default),
  including its source video, Reels, ZIP, posters, captions, transcript and
  analysis files; a background pass checks every 60 seconds with one small
  in-memory scan;
- failed, cancelled or interrupted job folders are cleaned after the retention
  period (24 hours by default).

The first Whisper model download requires internet. Keep the container memory
limit at 7 GB and avoid running unrelated services on the same host.

## Run locally

Install FFmpeg with `libx264` and the `subtitles`/libass filter, then:

```bash
cd server
python -m venv .venv
source .venv/bin/activate        # Windows: .venv\Scripts\activate
pip install -r requirements.txt
$env:CLIP_JWT_SECRET="a-long-random-secret"
$env:CLIP_DATA_DIR="./data"
$env:CORS_ORIGINS="http://localhost:5173"
uvicorn app.main:app --host 0.0.0.0 --port 8000
```

In the frontend root, create `.env.local`:

```env
VITE_API_URL=http://localhost:8000
```

Then run `npm install` and `npm run dev`. In production, set `VITE_API_URL` to
the API's public HTTPS origin, set `CORS_ORIGINS` to the exact frontend origin,
and rebuild the frontend after changing `VITE_API_URL`.

## Docker Compose

```bash
# PowerShell: $env:CLIP_JWT_SECRET = (python -c "import secrets; print(secrets.token_urlsafe(48))")
CLIP_JWT_SECRET=... CORS_ORIGINS=https://your-frontend.example docker compose up -d --build
```

`CLIP_JWT_SECRET` is required by the API and by Compose. Persistent job files
live in the `clipanything_data` volume; vision models are mounted from
`./server/models` (see `server/models/README.md`).

## Configuration

| Variable | Default | Meaning |
| --- | --- | --- |
| `CLIP_JWT_SECRET` | — (required) | JWT signing secret |
| `CLIP_DATA_DIR` | `server/data` | Job folders, `jobs.db` and `auth.db` |
| `CLIP_FONT_DIR` | `server/fonts`, else `public/fonts` | Fonts for libass |
| `CLIP_VISION_DIR` | `server/models/vision` | YOLOX and MediaPipe model files |
| `CORS_ORIGINS` | `http://localhost:5173` | Comma-separated allowed origins |
| `WHISPER_MODEL` | `tiny` | Faster-Whisper model name |
| `CPU_THREADS` | `2` | Threads for Whisper and FFmpeg |
| `MAX_UPLOAD_BYTES` | 500 MB | Upload/download cap |
| `MAX_PENDING_JOBS` | `3` | Bounded queue |
| `JOB_RETENTION_HOURS` | `24` | Retention for unfinished job folders |
| `PROJECT_TTL_MINUTES` | `30` | Free-plan minutes after completion before a project is deleted |
| `PRO_PROJECT_TTL_MINUTES` | `1440` | Pro-plan minutes (24 hours) after completion |
| `PROJECT_CLEANUP_INTERVAL_SECONDS` | `60` | How often the expiry pass runs |
| `PADDLE_ENVIRONMENT` | `sandbox` | `sandbox` or `production` |
| `PADDLE_API_KEY` | empty | Secret Paddle API key (server only) |
| `PADDLE_CLIENT_TOKEN` | empty | Public Paddle.js client token |
| `PADDLE_PRICE_ID` | empty | $10/month recurring price id |
| `PADDLE_WEBHOOK_SECRET` | empty | Verifies `Paddle-Signature` on webhooks |
| `REWARDED_AD_PROVIDER` | empty | Rewarded-ad provider name, e.g. `google-ima` |
| `REWARDED_AD_SSV_SECRET` | empty | Shared secret for the provider's reward callback |
| `CLIP_YT_COOKIES_BROWSER` | empty | Optional browser name for yt-dlp cookies |
| `CLIP_YT_JS_RUNTIME` | empty | Optional `name:path` for yt-dlp's JS runtime |
| `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` | empty | Enables "Continue with Google" |
| `APPLE_CLIENT_ID` | empty | Apple Services ID; enables "Continue with Apple" |
| `OAUTH_REDIRECT_BASE` | request origin | Public API origin for OAuth redirect URIs |
| `FRONTEND_URL` | first `CORS_ORIGINS` entry | Where OAuth callbacks return the token |

## API

- `POST /api/auth/register`, `POST /api/auth/login`, `GET /api/auth/me`, `POST /api/auth/logout`
- `GET /api/auth/oauth/providers`, `GET /api/auth/oauth/{google|apple}/start` and the matching
  provider callbacks — social sign-in that issues the same application JWT
- `GET /api/health` — queue configuration and whether vision models are present.
- `POST /api/jobs` — multipart upload (`file`, `language`=`en|ar|auto`,
  `clip_length`=`short|medium|long`, `ratio`=`9:16|16:9|4:5`, `captions`,
  `caption_style`=`none` or any Capite template id such as `hormozi`, `mrbeast`,
  `crimson-pop`, `podcast-hook`, `karaoke`, `cyberpunk`).
- `POST /api/jobs/youtube` — same options for a YouTube URL (form field `url`).
- `GET /api/jobs` / `GET /api/jobs/{id}` — live step, message and progress.
- `DELETE /api/jobs/{id}` — cancels a queued or running job.
- `DELETE /api/jobs/{id}/project` — permanently deletes one finished project and all its files (owner only).
- `GET /api/jobs/{id}/clips/{name}` and `.../poster` — stream one rendered MP4 / JPEG poster.
- `GET /api/jobs/{id}/clips/{name}/captions` / `PUT` — read or save the normalized caption state (PUT is Pro-only).
- `POST /api/jobs/{id}/clips/{name}/captions/render` — re-renders the clip with the saved captions (Pro-only).
- `GET /api/jobs/{id}/download` — ZIP built from the current clip files.
- `GET /api/billing/config` / `GET /api/billing/subscription` — public checkout config and the signed-in plan.
- `POST /api/billing/checkout` / `POST /api/billing/portal` — Paddle transaction or customer portal session.
- `POST /api/billing/webhook` — Paddle notification; the only path that can activate Pro.
- `GET /api/ads/status` / `POST /api/ads/session` / `GET /api/ads/session/{id}` — rewarded-ad state for Free downloads.
- `POST /api/ads/ssv` — provider server-to-server reward callback (shared key + session token).

## Plans and enforcement

`Free` may request 3 or 5 clips, use only `hormozi`, `creator-pop` or
`tiktok-hype`, and must have one completed rewarded ad per downloaded clip.
`Pro` ($10/month, Paddle Billing) may request 3, 5, 8 or 10 clips, use every
caption style, edit/re-render clips, download without ads and keep projects for
24 hours. The API enforces every rule; the interface only reflects it. Pro is
granted solely by a verified Paddle webhook (`Paddle-Signature` HMAC over the
raw body with a timestamp tolerance, processed once per event id).

### Rewarded-ad callback contract

The ad provider must call:

```
POST /api/ads/ssv?key=<REWARDED_AD_SSV_SECRET>
Content-Type: application/json

{"session_id": "<from POST /api/ads/session>", "token": "<from POST /api/ads/session>"}
```

The key is known only to the provider and the server; the token binds the
callback to that user, job and clip. A retry of an already rewarded session is
acknowledged. If no provider is configured, Free downloads are refused with an
honest message instead of a simulated timer.

## Tests

```bash
cd server
python -m unittest discover -s tests
```

## Known limitations

- Speaker labels come from acoustic MFCC clustering, not a neural speaker
  encoder. They separate clearly different voices in ordinary conversation but
  overlapping speech, music and heavy processing lower confidence. Labels are
  anonymous clusters, not real-world identities.
- Speaker-to-face association is temporal co-occurrence: "this face was visible
  while this voice was speaking". It is not lip-sync or identity recognition.
- Audio emphasis is a relative loudness measurement against the recording's own
  speech level. It is not emotion, shouting or applause detection.
- Motion and scene changes are measured between sampled frames (up to 60 per
  video), not with optical flow or every-frame analysis. OCR is not included.
- The job registry is file-backed but jobs that were active during a restart are
  marked interrupted, not resumed.
- Caption re-renders re-render the whole clip from the source (accurate, but not
  instant) and run one at a time.
- Face/object tracking uses sampled frames (up to 60), not every frame.
- Pixel-level parity between the browser preview and libass depends on the
  viewer's font rendering; both consume the same Capite template values.
- The Capite integration ports its ASS event engine rather than installing
  Capite's Flask/Next.js application or `pysubs2`; the server does not need a
  second web stack to render the same templates.
