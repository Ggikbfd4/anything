# ClipAnything

ClipAnything is a React + TypeScript frontend backed by a dedicated CPU video-processing API. The browser handles file selection, local preview, settings, upload, progress display and result download. All expensive work runs on the owner-controlled server.

## Processing architecture

1. The visitor selects a video (MP4, MOV, WebM, MKV, AVI, OGV, OGG, MPG or MPEG; 500 MB default limit).
2. The frontend uploads the original file and processing options to FastAPI.
3. A single server worker performs FFprobe, audio extraction, Faster-Whisper transcription (CPU INT8), transcript-window selection, subtitle creation and sequential FFmpeg rendering.
4. The server packages the MP4 clips and transcript into a ZIP.
5. The visitor downloads the result.

The browser does not run Whisper, FFmpeg, face detection or object detection in this workflow. Output currently uses a centered crop; server-side face/object tracking is not yet ported.

## Small server profile

The supplied Docker configuration targets Linux x86_64 with 2 vCPU, 8 GB RAM and no GPU: one processing worker, Whisper `tiny` in CPU INT8 mode, two CPU threads, FFmpeg `ultrafast`, a 7 GB container memory limit, a 500 MB upload cap and a bounded queue. See [server/README.md](server/README.md) for deployment details and limitations.

## Run locally

Start the API (requires Python 3.11+, FFmpeg with libx264 and libass):

```bash
cd server
python -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
CLIP_DATA_DIR=./data CORS_ORIGINS=http://localhost:5173 WHISPER_MODEL=tiny CPU_THREADS=2 uvicorn app.main:app --host 0.0.0.0 --port 8000
```

In the project root, create `.env.local`:

```env
VITE_API_URL=http://localhost:8000
```

Then run the frontend:

```bash
npm ci
npm run dev
```

For Docker deployment, edit `CORS_ORIGINS` in `docker-compose.yml` to the exact public frontend origin, then run `docker compose up -d --build`. Set `VITE_API_URL` to the public HTTPS API origin before building the frontend.

## API endpoints

- `GET /api/health` — API health and queue configuration.
- `POST /api/jobs` — multipart upload and job creation.
- `GET /api/jobs/{id}` — processing step and progress.
- `GET /api/jobs/{id}/download` — ZIP with rendered clips and transcript.

## Production work still required

The job registry is currently in memory, so API restarts interrupt active jobs. Add authentication, per-user quotas, durable job metadata, cancellation, monitoring and private object storage before exposing this API to the public internet. Configure HTTPS and a reverse proxy with upload-size/time limits. Face/object tracking is not yet available in the server pipeline.
