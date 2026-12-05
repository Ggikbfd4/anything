# ClipAnything

ClipAnything turns a long video into short, captioned clips. The browser handles
file selection, local preview, settings, upload, progress and downloads; the
CPU processing API in `server/` does transcription, highlight selection, tracked
cropping, caption burn-in and MP4 rendering.

## Architecture

- **Frontend** (`src/`) — React + TypeScript + Vite. The main screen
  (`FirstStep.tsx`) offers an upload or YouTube source, the output format, clip
  length, captions and the Capite caption-style gallery, then tracks the server
  job. `MyProjects` lists finished jobs with real posters, an MP4 player,
  downloads and the post-render caption editor (`ServerCaptionEditor`).
- **Processing API** (`server/app/`) — FastAPI, Faster-Whisper, FFmpeg/libass,
  MediaPipe + YOLOX vision, SQLite-backed auth and job metadata. Audio
  intelligence (`audio_intel.py`) measures RMS, silence, emphasis and speech
  rate from the extracted audio; `diarization.py` clusters anonymous speakers
  and associates them with visible face tracks by co-occurrence. Captions use
  Capite's 27 templates and ASS animation engine (`capite_render.py`), with the
  original style configuration in `capite-styles.config.json`.
- **Browser AI extras** (`src/engine/`, `src/workers/`) — retained local tools
  (Whisper via Transformers.js, MediaPipe faces, YOLOS objects, FFmpeg.wasm) used
  by the technical interface that is hidden from the customer flow.

See [server/README.md](server/README.md) for the pipeline, configuration and
deployment, and [PROJECT_STATUS.md](PROJECT_STATUS.md) for what is verified.

## Run locally

Requirements: Node 20.19+ or 22.12+, Python 3.11+, FFmpeg with `libx264` and
libass. `CLIP_JWT_SECRET` is required; the API refuses to start without it.

### 1. Start the API

Windows PowerShell:

```powershell
cd server
python -m venv .venv
.\.venv\Scripts\Activate.ps1
pip install -r requirements.txt
$env:CLIP_JWT_SECRET="a-long-random-secret"
$env:CLIP_DATA_DIR="./data"
$env:CORS_ORIGINS="http://localhost:5173"
uvicorn app.main:app --host 0.0.0.0 --port 8000
```

macOS / Linux:

```bash
cd server
python -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
CLIP_JWT_SECRET="a-long-random-secret" CLIP_DATA_DIR=./data CORS_ORIGINS=http://localhost:5173 \
  uvicorn app.main:app --host 0.0.0.0 --port 8000
```

### 2. Start the frontend

In the project root, create `.env.local`:

```env
VITE_API_URL=http://localhost:8000
```

Then:

```bash
npm ci
npm run dev
```

For Docker deployment, set `CLIP_JWT_SECRET` and the exact public
`CORS_ORIGINS`, then run `docker compose up -d --build`. Set `VITE_API_URL` to
the public HTTPS API origin before building the frontend.

## Build and checks

```bash
npm run build     # tsc -b && vite build
npm run lint      # oxlint
npm test          # node:test suite
cd server && python -m unittest discover -s tests
```

## API endpoints

- `POST /api/auth/register`, `POST /api/auth/login`, `GET /api/auth/me`, `POST /api/auth/logout`
- `GET /api/health` — API health, queue configuration and vision-model availability.
- `POST /api/jobs` — multipart upload and job creation.
- `POST /api/jobs/youtube` — create a job from a YouTube URL.
- `GET /api/jobs` / `GET /api/jobs/{id}` — jobs and processing step/progress.
- `DELETE /api/jobs/{id}` — cancel a job.
- `DELETE /api/jobs/{id}/project` — permanently delete a finished project and its files. Completed projects also expire automatically: 30 minutes on Free, 24 hours on Pro.
- `GET /api/jobs/{id}/clips/{name}` (+ `/poster`, `/preview`) — one rendered MP4, its poster, or the cached uncaptioned preview used by the Reel editor.
- `GET|PUT /api/jobs/{id}/clips/{name}/captions` and `POST .../captions/render` — post-render caption and timeline editing (saved `segments`, split/delete/trim) and re-render. Editing is Pro-only.
- `GET /api/jobs/{id}/download` — ZIP with the current rendered clips and transcript.
- `GET /api/billing/config` / `GET /api/billing/subscription` / `POST /api/billing/checkout` / `POST /api/billing/portal` / `POST /api/billing/webhook` — Paddle Billing for Pro.
- `GET /api/ads/status` / `POST /api/ads/session` / `GET /api/ads/session/{id}` / `POST /api/ads/ssv` — rewarded ads for Free downloads.

## Plans

ClipAnything has a Free plan and a Pro plan ($10/month via Paddle Billing):

- **Free** — 3 or 5 clips, Hormozi/Creator Pop/TikTok Hype captions, one
  rewarded ad per downloaded clip, projects kept for 30 minutes.
- **Pro** — 3, 5, 8 or 10 clips, every caption style, clip editing and
  re-rendering, unlimited downloads without ads, projects kept for 24 hours.

The API enforces the limits; the interface shows locks and upgrade prompts.
Pro access is activated only by a verified Paddle webhook. If Paddle or the
rewarded-ad provider is not configured, the app says so instead of faking a
subscription or an ad. See [server/README.md](server/README.md) for the
required environment variables and the ad callback contract.

## Deploy

Build the frontend with the public `VITE_API_URL`, then serve `dist/` from any
static host. Run the API from `server/Dockerfile` (or `docker compose up -d
--build`) with `CLIP_JWT_SECRET`, `CORS_ORIGINS` and a persistent `CLIP_DATA_DIR`
volume. Put both behind HTTPS and restrict `CORS_ORIGINS` to the real frontend.

## Privacy

Processing happens on the server you deploy. The optional local AI tools in the
browser keep media on the device. Successfully completed projects are
permanently deleted after their plan's retention window (30 minutes on Free,
24 hours on Pro by default), including the source video and every generated
file. Only submit videos you own or are allowed to process.
