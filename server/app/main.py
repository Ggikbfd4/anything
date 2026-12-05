from __future__ import annotations

import json
import math
import os
import shutil
import subprocess
import threading
import time
import uuid
import zipfile
import sqlite3
import re
import yt_dlp
from urllib.parse import parse_qs, urlparse
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from typing import Any

from fastapi import FastAPI, File, Form, HTTPException, UploadFile, Depends, Body
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from sqlalchemy.orm import Session
from .auth import User, get_current_user, get_db
from . import ads, billing
from .captions import (
    CAPTION_STYLES,
    DEFAULT_STYLE,
    STYLE_NONE,
    build_cues,
    captions_to_ass,
    default_settings,
    localize_cues,
    normalize_cue,
    normalize_settings,
)
from .timeline import (
    concat_list_content,
    normalize_segments,
    safe_segments,
    segments_duration,
    slice_cues_for_segments,
    to_source_segments,
)
from .audio_intel import analyze_samples, read_wav_mono, speech_rate, window_signals
from .diarization import (
    annotate_segments,
    diarize,
    match_speakers_to_faces,
    speaker_summary,
)

ROOT = Path(__file__).resolve().parents[1]
DATA = Path(os.getenv("CLIP_DATA_DIR", ROOT / "data"))
DATA.mkdir(parents=True, exist_ok=True)
# Bundled OFL fonts are shared with the browser build. A deployment may point
# CLIP_FONT_DIR anywhere; falling back to ../public/fonts keeps local runs correct
# without copying font binaries into the server folder.
_default_font_dir = ROOT / "fonts"
if not _default_font_dir.is_dir() and (ROOT.parent / "public" / "fonts").is_dir():
    _default_font_dir = ROOT.parent / "public" / "fonts"
FONT_DIR = Path(os.getenv("CLIP_FONT_DIR", str(_default_font_dir)))
MAX_UPLOAD = int(os.getenv("MAX_UPLOAD_BYTES", str(500 * 1024 * 1024)))
WHISPER_MODEL = os.getenv("WHISPER_MODEL", "tiny")
CPU_THREADS = max(1, int(os.getenv("CPU_THREADS", "2")))
MAX_PENDING_JOBS = max(1, int(os.getenv("MAX_PENDING_JOBS", "3")))
JOB_RETENTION_HOURS = max(1, int(os.getenv("JOB_RETENTION_HOURS", "24")))
# A successfully completed project is permanently removed after this delay.
# The deadline is stored with the job so it survives a server restart.
PROJECT_TTL_SECONDS = max(60, int(os.getenv("PROJECT_TTL_MINUTES", "30")) * 60)
# Pro projects are kept for a day instead of 30 minutes. The deadline is
# resolved from the owner's current plan, so an upgrade extends existing
# completed projects and a downgrade returns them to the Free retention.
PRO_PROJECT_TTL_SECONDS = max(60, int(os.getenv("PRO_PROJECT_TTL_MINUTES", "1440")) * 60)
PROJECT_CLEANUP_INTERVAL_SECONDS = max(10, int(os.getenv("PROJECT_CLEANUP_INTERVAL_SECONDS", "60")))
YT_COOKIES_BROWSER = os.getenv("CLIP_YT_COOKIES_BROWSER", "").strip()
YT_JS_RUNTIME = os.getenv("CLIP_YT_JS_RUNTIME", "").strip()

def validate_youtube_url(url: str) -> str:
    try:
        parsed = urlparse(url.strip())
        host = (parsed.hostname or "").lower()

        if parsed.scheme not in {"http", "https"}:
            raise ValueError("Invalid URL scheme.")

        allowed_hosts = {
            "youtube.com", "www.youtube.com", "m.youtube.com",
            "youtu.be", "www.youtube-nocookie.com"
        }
        if host not in allowed_hosts:
            raise ValueError("Only YouTube video links are supported.")

        video_id = ""
        if host == "youtu.be":
            video_id = parsed.path.strip("/").split("/")[0]
        elif parsed.path == "/watch":
            video_id = parse_qs(parsed.query).get("v", [""])[0]
        else:
            parts = [part for part in parsed.path.split("/") if part]
            if len(parts) == 2 and parts[0] in {"shorts", "embed"}:
                video_id = parts[1]

        if not re.fullmatch(r"[A-Za-z0-9_-]{11}", video_id):
            raise ValueError("Invalid YouTube video link.")

        return f"https://www.youtube.com/watch?v={video_id}"

    except Exception as exc:
        raise ValueError(str(exc)) from exc


app = FastAPI(title="ClipAnything Processing API", version="1.0.0")

from .auth_routes import router as auth_router
from .oauth_routes import router as oauth_router
from .billing_routes import router as billing_router
app.include_router(auth_router)
app.include_router(oauth_router)
app.include_router(billing_router)
app.add_middleware(
    CORSMiddleware,
    allow_origins=os.getenv("CORS_ORIGINS", "http://localhost:5173").split(","),
    allow_credentials=False,
    allow_methods=["GET", "POST", "PUT", "DELETE", "OPTIONS"],
    allow_headers=["*"]
)

# Exactly one worker per queue: heavy CPU stages never overlap on the 2-vCPU host.
executor = ThreadPoolExecutor(max_workers=1, thread_name_prefix="video-job")
render_executor = ThreadPoolExecutor(max_workers=1, thread_name_prefix="caption-render")
lock = threading.Lock()
jobs: dict[str, dict[str, Any]] = {}
# One event per running/queued job. FFmpeg and the processing stages poll it so a
# cancelled job actually stops instead of only hiding its progress in the UI.
cancel_events: dict[str, threading.Event] = {}
JOBS_DB = DATA / "jobs.db"

TERMINAL_STEPS = {"done", "error", "interrupted", "cancelled"}


class JobCancelled(Exception):
    """Raised inside a worker when the owner asked to stop the job."""


def _cancel_event(job_id: str) -> threading.Event:
    with lock:
        return cancel_events.setdefault(job_id, threading.Event())


def request_cancel(job_id: str) -> None:
    _cancel_event(job_id).set()


def check_cancel(job_id: str) -> None:
    if _cancel_event(job_id).is_set():
        raise JobCancelled("Cancelled by the user.")


def is_cancelled(job_id: str) -> bool:
    return _cancel_event(job_id).is_set()


class _ClosingConnection(sqlite3.Connection):
    """SQLite connection that is really closed when its `with` block ends.

    The stdlib connection context manager only commits; on Windows leaving the
    handle open keeps jobs.db locked and blocks cleanup.
    """

    def __exit__(self, exc_type, exc, traceback):
        try:
            return super().__exit__(exc_type, exc, traceback)
        finally:
            self.close()


def _jobs_connection() -> sqlite3.Connection:
    # Several threads write progress (worker, caption renderer, request handlers).
    # A generous busy timeout turns occasional contention into a short wait
    # instead of a "database is locked" failure that would kill a job.
    return sqlite3.connect(JOBS_DB, timeout=30, factory=_ClosingConnection)


def init_jobs_db():
    with _jobs_connection() as conn:
        conn.execute("PRAGMA journal_mode=WAL")
        conn.execute("""
            CREATE TABLE IF NOT EXISTS jobs (
                id TEXT PRIMARY KEY,
                owner_id INTEGER NOT NULL,
                data TEXT NOT NULL,
                created_at REAL NOT NULL,
                updated_at REAL NOT NULL
            )
        """)

def save_job(job):
    now = time.time()
    with _jobs_connection() as conn:
        conn.execute("""
            INSERT INTO jobs (id, owner_id, data, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?)
            ON CONFLICT(id) DO UPDATE SET
                owner_id = excluded.owner_id,
                data = excluded.data,
                updated_at = excluded.updated_at
        """, (
            job["id"],
            job["owner_id"],
            json.dumps(job, ensure_ascii=False),
            now,
            now
        ))

def delete_job(job_id):
    with _jobs_connection() as conn:
        conn.execute("DELETE FROM jobs WHERE id = ?", (job_id,))


def stamp_project_expiry(job: dict[str, Any], finished_at: float | None = None) -> None:
    """Set the one-time deletion deadline on a completed project.

    The first call wins: later edits, caption renders or restarts never extend
    the deadline. The value is stored in the job JSON (and therefore SQLite).
    """

    if job.get("expires_at"):
        return
    completed = float(finished_at or job.get("completed_at") or time.time())
    job["completed_at"] = completed
    job["expires_at"] = completed + PROJECT_TTL_SECONDS


def owner_plan(owner_id: Any) -> str:
    """The owner's current plan, or Free when it cannot be resolved."""

    try:
        return billing.effective_plan_for_owner(int(owner_id))
    except (TypeError, ValueError):
        return billing.FREE
    except Exception:
        # A billing lookup failure must never delete a project early or take
        # the API down; Free retention is the safe default.
        return billing.FREE


def retention_seconds_for_plan(plan: str) -> int:
    return PRO_PROJECT_TTL_SECONDS if plan == billing.PRO else PROJECT_TTL_SECONDS


def stored_project_expiry(job: dict[str, Any]) -> float | None:
    value = job.get("expires_at")
    if value is None:
        return None
    try:
        return float(value)
    except (TypeError, ValueError):
        return None


def project_expiry(job: dict[str, Any], plan: str | None = None) -> float | None:
    """The effective deadline for the owner's *current* plan.

    ``expires_at`` is still persisted so a deadline survives restarts and the
    existing countdown keeps working. The plan is applied on top of the stored
    completion time, which lets an upgrade extend a finished project and a
    downgrade return it to the Free window.
    """

    stored = stored_project_expiry(job)
    if stored is None:
        return None
    completed = job.get("completed_at")
    if completed is None:
        return stored
    try:
        finished = float(completed)
    except (TypeError, ValueError):
        return stored
    current_plan = plan if plan in {billing.FREE, billing.PRO} else owner_plan(job.get("owner_id"))
    return finished + retention_seconds_for_plan(current_plan)


def project_is_expired(
    job: dict[str, Any],
    now: float | None = None,
    plan: str | None = None,
) -> bool:
    deadline = project_expiry(job, plan)
    return deadline is not None and deadline <= (time.time() if now is None else now)


def _project_render_busy(job: dict[str, Any]) -> bool:
    """True while a caption re-render is using this project's files."""

    renders = job.get("caption_renders")
    if not isinstance(renders, dict):
        return False
    return any(
        isinstance(render, dict) and render.get("status") in {"queued", "running"}
        for render in renders.values()
    )


def _delete_project(job_id: str) -> bool:
    """Permanently remove one project: memory entry, files and database row."""

    with lock:
        item = jobs.get(job_id)
        if item is None or _project_render_busy(item):
            return False
        jobs.pop(job_id, None)
        cancel_events.pop(job_id, None)

    # A job folder contains the source video, every rendered Reel, posters,
    # previews, captions, transcript, analysis JSON and the results ZIP.
    shutil.rmtree(DATA / job_id, ignore_errors=True)
    delete_job(job_id)
    return True


def cleanup_expired_projects(now: float | None = None) -> list[str]:
    """Delete completed projects whose 30-minute deadline has passed.

    Only successfully completed projects can expire. A render that is still
    writing files is cancelled and left for the next pass so the cleanup never
    pulls the folder out from under FFmpeg.
    """

    current = time.time() if now is None else now
    # Resolve plans before taking the lock: the billing lookup touches SQLite
    # and must never block progress updates from the processing worker.
    with lock:
        owners = {
            item.get("owner_id")
            for item in jobs.values()
            if item.get("step") == "done" and stored_project_expiry(item) is not None
        }
    plans = {owner: owner_plan(owner) for owner in owners}
    with lock:
        expired = [
            job_id
            for job_id, item in jobs.items()
            if item.get("step") == "done"
            and project_is_expired(item, current, plans.get(item.get("owner_id")))
        ]

    removed: list[str] = []
    for job_id in expired:
        with lock:
            item = jobs.get(job_id)
            busy = bool(item and _project_render_busy(item))
        if busy:
            request_cancel(job_id)
            continue
        if _delete_project(job_id):
            removed.append(job_id)
    return removed


_expiry_guard = threading.Lock()
_expiry_stop = threading.Event()
_expiry_thread: threading.Thread | None = None


def _expiry_loop() -> None:
    # Event.wait sleeps without using CPU; the interval is checked again after
    # each pass, so the server does one small in-memory scan per minute.
    while not _expiry_stop.wait(PROJECT_CLEANUP_INTERVAL_SECONDS):
        try:
            cleanup_expired_projects()
        except Exception:
            # Cleanup must never take the processing server down.
            pass


def start_project_expiry() -> None:
    global _expiry_thread
    with _expiry_guard:
        if _expiry_thread is not None and _expiry_thread.is_alive():
            return
        _expiry_stop.clear()
        _expiry_thread = threading.Thread(
            target=_expiry_loop, name="project-expiry", daemon=True
        )
        _expiry_thread.start()
    # Also settle anything that expired while the server was stopped.
    cleanup_expired_projects()


def stop_project_expiry() -> None:
    global _expiry_thread
    with _expiry_guard:
        _expiry_stop.set()
        thread = _expiry_thread
        _expiry_thread = None
    # Wait for the pass to leave SQLite/files alone before tests or a restart
    # clean up the data folder. A stuck pass must not block shutdown forever.
    if thread is not None and thread is not threading.current_thread():
        thread.join(timeout=5)


def load_jobs():
    cutoff = time.time() - JOB_RETENTION_HOURS * 3600

    with _jobs_connection() as conn:
        conn.row_factory = sqlite3.Row
        rows = conn.execute(
            "SELECT id, data, updated_at FROM jobs WHERE updated_at >= ?",
            (cutoff,)
        ).fetchall()
        conn.execute("DELETE FROM jobs WHERE updated_at < ?", (cutoff,))

    active_steps = {
        "uploading", "queued", "downloading", "cancelling", "probe", "audio",
        "transcribe", "speakers", "vision", "highlights", "render", "package"
    }

    for row in rows:
        try:
            item = json.loads(row["data"])

            if item.get("step") in active_steps:
                item.update({
                    "step": "interrupted",
                    "message": "Processing was interrupted by a server restart."
                })

            renders = item.get("caption_renders")
            if isinstance(renders, dict):
                for render in renders.values():
                    if isinstance(render, dict) and render.get("status") in {"queued", "running"}:
                        render.update({
                            "status": "error",
                            "message": "The caption render was interrupted by a server restart. Render again.",
                            "updated_at": time.time(),
                        })

            # Jobs completed before this feature existed have no deadline yet.
            # Their last saved update is the best available completion time.
            if item.get("step") == "done":
                stamp_project_expiry(
                    item,
                    float(item.get("completed_at") or row["updated_at"]),
                )

            item.setdefault("created_at", row["updated_at"])
            jobs[row["id"]] = item
            save_job(item)

        except (ValueError, KeyError, TypeError):
            continue

init_jobs_db()
load_jobs()

# The background expiry runs only while the API is actually serving; importing
# the module in tests or tooling never starts a thread or deletes data.
app.add_event_handler("startup", start_project_expiry)
app.add_event_handler("shutdown", stop_project_expiry)

# Remove abandoned job folders from previous API runs. Job metadata is deliberately
# in-memory; clients should treat a server restart as an interrupted job.
cutoff = time.time() - JOB_RETENTION_HOURS * 3600
for old_folder in DATA.iterdir():
    try:
        if old_folder.is_dir() and old_folder.name not in jobs and old_folder.stat().st_mtime < cutoff:
            shutil.rmtree(old_folder, ignore_errors=True)
    except OSError:
        pass
whisper_instance = None
whisper_lock = threading.Lock()

STEPS = [
    ("queued", "Waiting in queue"),
    ("downloading", "Downloading YouTube video"),
    ("probe", "Reading video information"),
    ("audio", "Extracting audio"),
    ("transcribe", "Transcribing speech (CPU)"),
    ("speakers", "Measuring audio and separating speakers"),
    ("vision", "Analyzing faces and objects (CPU)"),
    ("highlights", "Finding clip boundaries"),
    ("render", "Rendering clips (CPU)"),
    ("package", "Preparing downloads"),
    ("done", "Completed"),
]


def update(job_id: str, step: str, message: str, progress: float, **extra: Any) -> None:
    with lock:
        if job_id in jobs:
            jobs[job_id].update({
                "step": step,
                "message": message,
                "progress": progress,
                **extra
            })
            if step == "done":
                # The countdown starts when processing succeeds, not at upload.
                stamp_project_expiry(jobs[job_id])
            save_job(jobs[job_id])


def _stop_process(process: subprocess.Popen) -> None:
    if process.poll() is not None:
        return
    try:
        process.terminate()
    except OSError:
        pass
    try:
        process.wait(timeout=10)
    except subprocess.TimeoutExpired:
        try:
            process.kill()
        except OSError:
            pass
        process.wait(timeout=10)


def run(cmd: list[str], cancel_event: threading.Event | None = None) -> str:
    if cancel_event is None:
        result = subprocess.run(cmd, capture_output=True, text=True, timeout=6 * 60 * 60)
        if result.returncode:
            detail = (result.stderr or result.stdout or "Command failed")[-3000:]
            raise RuntimeError(detail)
        return result.stdout.strip()

    process = subprocess.Popen(
        cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, bufsize=1,
    )
    stderr_tail: list[str] = []
    stdout_chunks: list[str] = []

    def drain_stderr() -> None:
        assert process.stderr is not None
        for line in process.stderr:
            stderr_tail.append(line.rstrip())
            if len(stderr_tail) > 400:
                del stderr_tail[:200]

    reader = threading.Thread(target=drain_stderr, daemon=True)
    reader.start()
    assert process.stdout is not None
    for line in process.stdout:
        stdout_chunks.append(line)
        if cancel_event.is_set():
            _stop_process(process)
            break
    process.wait()
    reader.join(timeout=5)

    if cancel_event.is_set():
        raise JobCancelled("Cancelled by the user.")
    if process.returncode:
        detail = "\n".join(stderr_tail[-80:]) or "Command failed"
        raise RuntimeError(detail[-3000:])
    return "".join(stdout_chunks).strip()


def probe(path: Path) -> dict[str, Any]:
    raw = run(["ffprobe", "-v", "error", "-show_entries", "format=duration:stream=codec_type,width,height,duration", "-of", "json", str(path)])
    data = json.loads(raw)
    streams = data.get("streams", [])
    video = next((s for s in streams if s.get("codec_type") == "video"), None)
    if not video:
        raise RuntimeError("The uploaded file does not contain a video stream.")
    duration = float(data.get("format", {}).get("duration") or 0)
    if duration <= 0:
        # Some containers (e.g. raw streams) only carry a per-stream duration.
        durations = []
        for stream in streams:
            try:
                durations.append(float(stream.get("duration") or 0))
            except (TypeError, ValueError):
                continue
        duration = max(durations, default=0.0)
    if duration <= 0:
        raise RuntimeError("Could not determine the video duration.")
    return {"duration": duration, "width": int(video.get("width") or 0), "height": int(video.get("height") or 0)}


def transcribe(
    audio_path: Path,
    language: str,
    duration: float = 0.0,
    on_progress=None,
) -> list[dict[str, Any]]:
    global whisper_instance
    with whisper_lock:
        if whisper_instance is None:
            from faster_whisper import WhisperModel
            whisper_instance = WhisperModel(
                WHISPER_MODEL,
                device="cpu",
                compute_type="int8",
                cpu_threads=CPU_THREADS,
                num_workers=1,
            )
        model = whisper_instance
    lang = None if language == "auto" else language
    segments, _info = model.transcribe(
        str(audio_path), language=lang, beam_size=1, best_of=1,
        vad_filter=True, word_timestamps=True,
    )
    result: list[dict[str, Any]] = []
    last_reported = -1.0
    for segment in segments:
        text = segment.text.strip()
        if not text:
            continue
        words = []
        for word in segment.words or []:
            word_text = str(word.word).strip()
            if not word_text:
                continue
            start = float(word.start)
            end = float(word.end)
            if end <= start:
                continue
            item: dict[str, Any] = {"text": word_text, "start": start, "end": end}
            probability = getattr(word, "probability", None)
            if probability is not None:
                try:
                    item["confidence"] = float(probability)
                except (TypeError, ValueError):
                    pass
            words.append(item)
        result.append({
            "start": float(segment.start),
            "end": float(segment.end),
            "text": text,
            "words": words,
            # Whisper's word timestamps come from its cross-attention alignment.
            # They are real measured timings, but they are not a separate forced
            # aligner; label them honestly so nothing is called "forced" falsely.
            "timing_source": "whisper-word" if words else "segment",
            "confidence": (
                round(math.exp(float(segment.avg_logprob)), 4)
                if getattr(segment, "avg_logprob", None) is not None else None
            ),
        })
        if on_progress is not None and duration > 0:
            fraction = min(0.99, max(0.0, float(segment.end) / duration))
            # Segment-level updates are real progress; throttle to 2% steps so the
            # job database is not written for every short segment.
            if fraction - last_reported >= 0.02:
                last_reported = fraction
                on_progress(fraction)
    return result


def _clip_visual_metrics(
    vision: dict[str, Any] | None,
    start: float,
    end: float
) -> dict[str, float]:
    frames = [
        frame for frame in (vision or {}).get("frames", [])
        if start <= float(frame.get("time", -1)) <= end
    ]

    if not frames:
        return {
            "face_ratio": 0.0,
            "object_ratio": 0.0,
            "face_confidence": 0.0,
            "object_confidence": 0.0,
            "unique_tracks": 0.0,
            "motion": 0.0,
            "scene_changes": 0.0,
            "brightness": 0.0,
        }

    face_scores = []
    object_scores = []
    tracks = set()
    face_frames = 0
    object_frames = 0
    motions = []
    scene_changes = 0
    brightness = []

    for frame in frames:
        faces = frame.get("faces", [])
        objects = frame.get("objects", [])
        motions.append(float(frame.get("motion", 0.0) or 0.0))
        scene_changes += int(bool(frame.get("scene_change")))
        if frame.get("brightness") is not None:
            brightness.append(float(frame.get("brightness") or 0.0))

        if faces:
            face_frames += 1
        if objects:
            object_frames += 1

        for face in faces:
            face_scores.append(float(face.get("score", 0.0)))
            track = face.get("track_id")
            if track is not None:
                tracks.add(("face", track))

        for obj in objects:
            object_scores.append(float(obj.get("score", 0.0)))
            track = obj.get("track_id")
            if track is not None:
                tracks.add(("object", track))

    return {
        "face_ratio": face_frames / len(frames),
        "object_ratio": object_frames / len(frames),
        "face_confidence": (
            sum(face_scores) / len(face_scores) if face_scores else 0.0
        ),
        "object_confidence": (
            sum(object_scores) / len(object_scores) if object_scores else 0.0
        ),
        "unique_tracks": float(len(tracks)),
        "motion": sum(motions) / len(motions) if motions else 0.0,
        "scene_changes": float(scene_changes),
        "brightness": sum(brightness) / len(brightness) if brightness else 0.0,
    }


def _transcript_words(segments: list[dict[str, Any]]) -> list[dict[str, float]]:
    words: list[dict[str, float]] = []
    for segment in segments:
        for word in segment.get("words") or []:
            try:
                start = float(word.get("start"))
                end = float(word.get("end"))
            except (TypeError, ValueError):
                continue
            if end > start:
                words.append({"start": start, "end": end})
    words.sort(key=lambda item: item["start"])
    return words


def snap_to_word_boundaries(
    start: float,
    end: float,
    segments: list[dict[str, Any]],
    duration: float,
    minimum: float,
    maximum: float,
    tolerance: float = 0.45,
) -> tuple[float, float]:
    """Move clip edges off the middle of spoken words.

    Whisper segments normally already start and end on word boundaries, but
    edited or weakly-timed transcripts can cut a word. When an edge sits inside
    a word it is moved to that word's edge; otherwise the nearest word edge
    within ``tolerance`` is used. The duration limits always win, so this never
    turns a valid clip into an invalid one.
    """

    words = _transcript_words(segments)
    if not words:
        return start, end

    snapped_start = start
    snapped_end = end

    for word in words:
        if word["start"] <= start < word["end"]:
            snapped_start = word["start"]
            break
    else:
        nearby = [word["start"] for word in words if abs(word["start"] - start) <= tolerance]
        if nearby:
            snapped_start = min(nearby, key=lambda value: abs(value - start))

    for word in words:
        if word["start"] < end <= word["end"]:
            snapped_end = word["end"]
            break
    else:
        nearby = [word["end"] for word in words if abs(word["end"] - end) <= tolerance]
        if nearby:
            snapped_end = min(nearby, key=lambda value: abs(value - end))

    snapped_start = max(0.0, min(snapped_start, duration))
    snapped_end = max(0.0, min(snapped_end, duration))

    if snapped_end - snapped_start > maximum:
        return start, end
    if snapped_end - snapped_start < minimum:
        return start, end
    return snapped_start, snapped_end


def choose_highlights(
    segments: list[dict[str, Any]],
    duration: float,
    clip_length: str,
    vision: dict[str, Any] | None = None,
    max_clips: int = 5,
    audio_analysis: dict[str, Any] | None = None,
    speaker_result: dict[str, Any] | None = None,
) -> list[dict[str, Any]]:
    minimum, maximum = {
        "short": (15, 30),
        "medium": (30, 60),
        "long": (60, 90),
    }[clip_length]

    if not segments:
        return []

    candidates = []
    target_duration = (minimum + maximum) / 2
    duration_range = max((maximum - minimum) / 2, 1)

    for start_idx in range(len(segments)):
        base_start = max(0.0, float(segments[start_idx]["start"]))

        for end_idx in range(start_idx, len(segments)):
            base_end = min(duration, float(segments[end_idx]["end"]))
            base_duration = base_end - base_start

            if base_duration > maximum:
                break

            if base_duration < minimum or base_end <= base_start:
                continue

            selected = segments[start_idx:end_idx + 1]
            text = " ".join(
                str(segment.get("text", "")) for segment in selected
            ).strip()

            words = text.split()
            word_count = len(words)

            speech_seconds = sum(
                max(
                    0.0,
                    min(base_end, float(segment["end"]))
                    - max(base_start, float(segment["start"]))
                )
                for segment in selected
            )
            speech_coverage = min(
                1.0, speech_seconds / max(base_duration, 1.0)
            )

            unique_ratio = (
                len(set(word.lower() for word in words)) / word_count
                if word_count else 0.0
            )

            density = word_count / max(base_duration, 1.0)
            density_score = min(density / 2.0, 1.0)
            diversity_score = min(unique_ratio / 0.65, 1.0)

            ending = text.rstrip()
            complete_sentence = (
                1.0 if ending.endswith((".", "!", "?", "?", "?")) else 0.0
            )

            # Never cut a spoken word in half; this is a no-op for clean Whisper
            # segment boundaries and helps edited/weak transcripts. The loop
            # bounds stay untouched so candidate windows remain monotonic.
            start, end = snap_to_word_boundaries(
                base_start, base_end, segments, duration, minimum, maximum,
            )
            if end <= start or end - start > maximum or end - start < minimum:
                start, end = base_start, base_end
            clip_duration = end - start

            duration_fit = max(
                0.0,
                1.0 - abs(clip_duration - target_duration) / duration_range
            )

            visual = _clip_visual_metrics(vision, start, end)
            audio = window_signals(audio_analysis, start, end)

            speaker_seconds: dict[int, float] = {}
            selected_speakers: list[int] = []
            for segment in selected:
                speaker = segment.get("speaker_id")
                if speaker is None:
                    continue
                selected_speakers.append(int(speaker))
                shared = max(
                    0.0,
                    min(end, float(segment["end"])) - max(start, float(segment["start"])),
                )
                speaker_seconds[int(speaker)] = speaker_seconds.get(int(speaker), 0.0) + shared

            distinct_speakers = len(speaker_seconds)
            speaker_changes = sum(
                1
                for before, after in zip(selected_speakers, selected_speakers[1:])
                if before != after
            )

            speech_score = (
                25 * density_score
                + 20 * speech_coverage
                + 10 * diversity_score
                + 5 * complete_sentence
                + 10 * duration_fit
            )

            visual_score = (
                15 * visual["face_ratio"] * visual["face_confidence"]
                + 10 * visual["object_ratio"] * visual["object_confidence"]
                + 5 * min(visual["unique_tracks"] / 3.0, 1.0)
                + 5 * min(visual["motion"] / 0.4, 1.0)
                + 3 * min(visual["scene_changes"] / 2.0, 1.0)
            )

            audio_score = 15 * audio["audio_score"]
            speaker_score = (
                5 * min(distinct_speakers / 2.0, 1.0)
                + 3 * min(speaker_changes / 3.0, 1.0)
            )

            total_score = round(speech_score + visual_score + audio_score + speaker_score, 2)

            reasons: list[str] = []
            if density_score >= 0.75:
                reasons.append("Dense speech")
            if complete_sentence >= 1.0:
                reasons.append("Complete sentence")
            if audio["energy"] >= 0.6:
                reasons.append("Loud, energetic delivery")
            if audio["emphasis_rate"] >= 0.4:
                reasons.append("Emphasis peaks")
            if audio["silence_ratio"] <= 0.12:
                reasons.append("Continuous speech")
            if distinct_speakers >= 2:
                reasons.append("Multiple speakers")
            if speaker_changes >= 2:
                reasons.append("Conversation turns")
            if visual["motion"] >= 0.3:
                reasons.append("On-screen motion")
            if visual["scene_changes"] >= 1:
                reasons.append("Scene change")
            if visual["face_ratio"] >= 0.5 and visual["face_confidence"] >= 0.5:
                reasons.append("Face on screen")
            if visual["object_ratio"] >= 0.5 and visual["object_confidence"] >= 0.5:
                reasons.append("Object activity")
            reasons = reasons[:5]

            dominant_speaker = (
                max(speaker_seconds, key=lambda key: speaker_seconds[key])
                if speaker_seconds else None
            )

            candidates.append({
                "start": round(start, 3),
                "end": round(end, 3),
                "text": text,
                "score": total_score,
                "reasons": reasons,
                "audio": audio,
                "speaker_seconds": speaker_seconds,
                "speaker": dominant_speaker,
                "speaker_label": f"Speaker {dominant_speaker}" if dominant_speaker else None,
                "speakers": sorted(speaker_seconds),
                "score_breakdown": {
                    "speech": round(speech_score, 2),
                    "visual": round(visual_score, 2),
                    "audio": round(audio_score, 2),
                    "speaker": round(speaker_score, 2),
                    "speech_density": round(density_score, 3),
                    "speech_coverage": round(speech_coverage, 3),
                    "face_presence": round(visual["face_ratio"], 3),
                    "object_presence": round(visual["object_ratio"], 3),
                    "motion": round(visual["motion"], 3),
                    "scene_changes": int(visual["scene_changes"]),
                    "brightness": round(visual["brightness"], 3),
                    "audio_speech": audio["speech_ratio"],
                    "audio_emphasis": audio["emphasis_rate"],
                    "speaker_count": distinct_speakers,
                    "speaker_changes": speaker_changes,
                },
            })

    if not candidates and duration <= maximum:
        start = max(0.0, float(segments[0]["start"]))
        end = min(duration, float(segments[-1]["end"]))

        if end > start:
            text = " ".join(
                str(segment.get("text", "")) for segment in segments
            ).strip()
            candidates.append({
                "start": start,
                "end": end,
                "text": text,
                "score": 0.0,
                "score_breakdown": {"speech": 0.0, "visual": 0.0},
            })

    candidates.sort(key=lambda item: item["score"], reverse=True)

    selected_clips = []

    for candidate in candidates:
        overlaps = any(
            min(candidate["end"], chosen["end"])
            - max(candidate["start"], chosen["start"]) > 0.5
            for chosen in selected_clips
        )

        if not overlaps:
            selected_clips.append(candidate)

        if len(selected_clips) == max_clips:
            break

    selected_clips.sort(key=lambda item: item["start"])
    return selected_clips


def smooth_track_points(
    points: list[tuple[float, float, float]],
    alpha: float = 0.32,
    max_step_per_second: float = 0.35,
) -> list[tuple[float, float, float]]:
    """Damps detector jitter while keeping a subject's real movement.

    ``points`` are (time, x, y) keyframes in output pixels. The first sample is
    kept, later samples use an exponential moving average, and the per-second
    displacement is capped so a single bad detection cannot teleport the crop.
    Times are never changed and never reordered.
    """

    if len(points) <= 1:
        return list(points)

    smoothed: list[tuple[float, float, float]] = [points[0]]
    for index in range(1, len(points)):
        time_value, x_value, y_value = points[index]
        previous_time, previous_x, previous_y = smoothed[-1]
        next_x = previous_x + alpha * (x_value - previous_x)
        next_y = previous_y + alpha * (y_value - previous_y)
        elapsed = max(0.001, time_value - previous_time)
        limit = max_step_per_second * elapsed
        next_x = min(previous_x + limit, max(previous_x - limit, next_x))
        next_y = min(previous_y + limit, max(previous_y - limit, next_y))
        smoothed.append((time_value, next_x, next_y))
    return smoothed


def _tracking_crop_expressions(
    vision: dict[str, Any],
    start: float,
    end: float,
    ratio: str,
    source_width: int,
    source_height: int,
) -> tuple[str, str, dict[str, Any]]:
    output_width, output_height = OUTPUT_DIMENSIONS[ratio]

    if source_width <= 0 or source_height <= 0:
        return "(in_w-out_w)/2", "(in_h-out_h)/2", {"mode": "center", "reason": "invalid_dimensions"}

    scale = max(
        output_width / source_width,
        output_height / source_height
    )
    scaled_width = source_width * scale
    scaled_height = source_height * scale

    horizontal_limit = max(0.0, scaled_width - output_width)
    vertical_limit = max(0.0, scaled_height - output_height)

    frames = [
        frame for frame in vision.get("frames", [])
        if start <= float(frame.get("time", -1)) <= end
    ]

    # Prefer person detections; use face detections if no person is found.
    detections = []
    for frame in frames:
        timestamp = float(frame.get("time", 0.0)) - start

        persons = [
            obj for obj in frame.get("objects", [])
            if str(obj.get("label", "")).lower() == "person"
        ]

        candidates = persons if persons else frame.get("faces", [])

        for detection in candidates:
            box = detection.get("box", {})
            try:
                center_x = float(box["x"]) + float(box["width"]) / 2
                center_y = float(box["y"]) + float(box["height"]) / 2
                confidence = float(detection.get("score", 0.0))
            except (KeyError, TypeError, ValueError):
                continue

            track_id = detection.get("track_id")
            if track_id is None:
                track_id = "untracked"

            detections.append({
                "time": timestamp,
                "track": str(track_id),
                "x": center_x,
                "y": center_y,
                "score": confidence,
            })

    if not detections:
        return "(in_w-out_w)/2", "(in_h-out_h)/2", {
            "mode": "center",
            "reason": "no_person_or_face_detected",
            "tracking_points": 0,
        }

    # Pick the most consistently detected subject in this clip.
    track_stats = {}
    for detection in detections:
        key = detection["track"]
        stats = track_stats.setdefault(key, {"count": 0, "confidence": 0.0})
        stats["count"] += 1
        stats["confidence"] += detection["score"]

    primary_track = max(
        track_stats,
        key=lambda key: (
            track_stats[key]["count"],
            track_stats[key]["confidence"]
        )
    )

    selected = [
        detection for detection in detections
        if detection["track"] == primary_track
    ]
    selected.sort(key=lambda item: item["time"])

    # Convert normalized subject centers to crop offsets.
    points = []
    for detection in selected:
        center_x = min(1.0, max(0.0, detection["x"]))
        center_y = min(1.0, max(0.0, detection["y"]))

        crop_x = min(
            horizontal_limit,
            max(0.0, center_x * scaled_width - output_width / 2)
        )
        crop_y = min(
            vertical_limit,
            max(0.0, center_y * scaled_height - output_height / 2)
        )

        point = (
            max(0.0, detection["time"]),
            crop_x,
            crop_y,
        )

        if points and abs(points[-1][0] - point[0]) < 0.001:
            points[-1] = point
        else:
            points.append(point)

    if not points:
        return "(in_w-out_w)/2", "(in_h-out_h)/2", {"mode": "center", "reason": "no_tracking_points"}

    raw_points = len(points)
    # Stabilise before building the expression: sampled detections are noisy and
    # an unsmoothed crop visibly shakes in the exported clip.
    points = smooth_track_points(points)

    # Hold the first and last positions at the clip boundaries.
    if points[0][0] > 0:
        points.insert(0, (0.0, points[0][1], points[0][2]))

    clip_duration = max(0.0, end - start)
    if points[-1][0] < clip_duration:
        points.append((
            clip_duration,
            points[-1][1],
            points[-1][2]
        ))

    def make_expression(axis_index: int) -> str:
        values = [(point[0], point[axis_index]) for point in points]

        if len(values) == 1:
            return f"{values[0][1]:.3f}"

        expression = f"{values[-1][1]:.3f}"

        for index in range(len(values) - 2, -1, -1):
            t0, value0 = values[index]
            t1, value1 = values[index + 1]
            delta = max(t1 - t0, 0.001)

            interpolation = (
                f"({value0:.3f}+"
                f"({value1 - value0:.3f})*"
                f"(t-{t0:.3f})/{delta:.3f})"
            )

            expression = (
                f"if(lt(t\\,{t1:.3f})\\,"
                f"{interpolation}\\,{expression})"
            )

        first_time, first_value = values[0]
        expression = (
            f"if(lt(t\\,{first_time:.3f})\\,"
            f"{first_value:.3f}\\,{expression})"
        )
        return expression

    return make_expression(1), make_expression(2), {
        "mode": "tracked",
        "subject_track": primary_track,
        "tracking_points": len(points),
        "raw_tracking_points": raw_points,
        "smoothed": True,
    }


OUTPUT_DIMENSIONS = {
    "9:16": (1080, 1920),
    "16:9": (1920, 1080),
    "4:5": (1080, 1350),
}


def _ffmpeg_subtitle_filter(subtitle: Path) -> str:
    subtitle_path = subtitle.resolve().as_posix()
    subtitle_path = subtitle_path.replace(":", r"\:")
    subtitle_path = subtitle_path.replace("'", r"\'")
    fonts_dir = FONT_DIR.resolve().as_posix().replace(":", r"\:").replace("'", r"\'")
    if FONT_DIR.is_dir():
        return f"subtitles=filename='{subtitle_path}':fontsdir='{fonts_dir}'"
    return f"subtitles=filename='{subtitle_path}'"


def build_clip_command(
    source: Path,
    target: Path,
    subtitle: Path | None,
    start: float,
    end: float,
    ratio: str,
    vision: dict[str, Any] | None = None,
    source_width: int = 0,
    source_height: int = 0,
) -> list[str]:
    """One FFmpeg pass: trim, tracked crop, then optional libass burn-in."""

    output_width, output_height = OUTPUT_DIMENSIONS[ratio]
    size = f"{output_width}:{output_height}"

    x_expr, y_expr, _tracking_info = _tracking_crop_expressions(
        vision or {},
        start,
        end,
        ratio,
        source_width,
        source_height,
    )

    filters = [
        f"scale={size}:force_original_aspect_ratio=increase",
        f"crop={output_width}:{output_height}:x='{x_expr}':y='{y_expr}'",
        "setsar=1",
    ]
    if subtitle is not None:
        filters.append(_ffmpeg_subtitle_filter(subtitle))

    return [
        "ffmpeg", "-hide_banner", "-loglevel", "error", "-y",
        "-ss", f"{start:.3f}",
        "-i", str(source),
        "-t", f"{end-start:.3f}",
        "-vf", ",".join(filters),
        "-c:v", "libx264", "-preset", "veryfast", "-crf", "22",
        "-threads", str(CPU_THREADS),
        "-c:a", "aac", "-b:a", "128k",
        "-movflags", "+faststart", str(target),
    ]


def run_with_progress(
    cmd: list[str],
    duration: float,
    on_progress,
    cancel_event: threading.Event | None = None,
) -> None:
    """Runs FFmpeg and reports the real encoded timestamp (not a timer)."""

    process = subprocess.Popen(
        cmd,
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        text=True,
        bufsize=1,
    )
    lines: list[str] = []
    last_reported = -1.0
    assert process.stdout is not None
    for line in process.stdout:
        lines.append(line.rstrip())
        if len(lines) > 240:
            del lines[:120]
        if cancel_event is not None and cancel_event.is_set():
            _stop_process(process)
            break
        if line.startswith("out_time="):
            raw = line.split("=", 1)[1].strip()
            try:
                hours, minutes, seconds = raw.split(":")
                encoded = int(hours) * 3600 + int(minutes) * 60 + float(seconds)
            except (ValueError, TypeError):
                continue
            fraction = max(0.0, min(0.97, encoded / max(duration, 0.05)))
            if fraction - last_reported >= 0.02:
                last_reported = fraction
                on_progress(fraction)
        elif line.startswith("progress=end"):
            on_progress(1.0)
    process.wait()
    if cancel_event is not None and cancel_event.is_set():
        raise JobCancelled("Cancelled by the user.")
    if process.returncode:
        detail = "\n".join(lines[-80:]) or "FFmpeg failed."
        raise RuntimeError(detail[-3000:])


def render_clip(
    source: Path,
    target: Path,
    subtitle: Path | None,
    start: float,
    end: float,
    ratio: str,
    vision: dict[str, Any] | None = None,
    source_width: int = 0,
    source_height: int = 0,
    burn_captions: bool = True,
    on_progress=None,
    cancel_event: threading.Event | None = None,
) -> None:
    """Renders a clip from the original source. Re-renders never reuse stale pixels."""

    command = build_clip_command(
        source,
        target,
        subtitle if burn_captions else None,
        start,
        end,
        ratio,
        vision,
        source_width,
        source_height,
    )
    if on_progress is None:
        run(command, cancel_event)
        return

    # -progress must come before the output path.
    output = command.pop()
    command.extend(["-progress", "pipe:1", "-nostats", output])
    run_with_progress(command, max(0.05, end - start), on_progress, cancel_event)


def summarize_vision_for_clip(vision: dict[str, Any], start: float, end: float) -> dict[str, Any]:
    frames = [
        frame for frame in vision.get("frames", [])
        if start <= float(frame.get("time", -1)) <= end
    ]

    face_tracks = set()
    object_tracks = set()
    object_labels: dict[str, int] = {}
    face_frames = 0
    object_frames = 0

    for frame in frames:
        faces = frame.get("faces", [])
        objects = frame.get("objects", [])

        if faces:
            face_frames += 1
        if objects:
            object_frames += 1

        for face in faces:
            track_id = face.get("track_id")
            if track_id is not None:
                face_tracks.add(track_id)

        for obj in objects:
            track_id = obj.get("track_id")
            if track_id is not None:
                object_tracks.add(track_id)

            label = str(obj.get("label", "unknown"))
            object_labels[label] = object_labels.get(label, 0) + 1

    ranked_objects = sorted(
        object_labels.items(),
        key=lambda item: item[1],
        reverse=True
    )

    return {
        "sampled_frames": len(frames),
        "frames_with_faces": face_frames,
        "frames_with_objects": object_frames,
        "unique_face_tracks": len(face_tracks),
        "unique_object_tracks": len(object_tracks),
        "detected_objects": [
            {"label": label, "detections": count}
            for label, count in ranked_objects[:8]
        ],
    }

def download_youtube_video(
    url: str,
    folder: Path,
    cancel_event: threading.Event | None = None,
) -> Path:
    folder.mkdir(parents=True, exist_ok=True)

    def progress_hook(data):
        if cancel_event is not None and cancel_event.is_set():
            raise yt_dlp.utils.DownloadError("Cancelled by the user.")
        if data.get("status") == "downloading":
            downloaded = data.get("downloaded_bytes", 0)
            if downloaded > MAX_UPLOAD:
                raise yt_dlp.utils.DownloadError(
                    "Video exceeds the 500 MB download limit."
                )

    options = {
        "format": "best[ext=mp4][height<=1080]/best[height<=1080]/best",
        "outtmpl": str(folder / "source.%(ext)s"),
        "noplaylist": True,
        "max_filesize": MAX_UPLOAD,
        "quiet": True,
        "no_warnings": True,
        "socket_timeout": 30,
        "retries": 2,
        "fragment_retries": 2,
        "progress_hooks": [progress_hook],
    }

    # Cookies and a JS runtime are optional deployment settings. Never bake one
    # machine's browser profile or binary path into the server.
    if YT_COOKIES_BROWSER:
        options["cookiesfrombrowser"] = (YT_COOKIES_BROWSER, None, None, None)
    if YT_JS_RUNTIME:
        runtime_name, _, runtime_path = YT_JS_RUNTIME.partition(":")
        if runtime_name and runtime_path:
            options["js_runtimes"] = {runtime_name: {"path": runtime_path}}
        elif runtime_name:
            options["js_runtimes"] = {runtime_name: {}}

    with yt_dlp.YoutubeDL(options) as downloader:
        info = downloader.extract_info(url, download=True)

    files = list(folder.glob("source.*"))
    if not files:
        raise RuntimeError("YouTube download did not produce a video file.")

    source = max(files, key=lambda item: item.stat().st_mtime)
    if source.stat().st_size <= 0:
        raise RuntimeError("Downloaded video is empty.")

    if source.stat().st_size > MAX_UPLOAD:
        source.unlink(missing_ok=True)
        raise RuntimeError("Video exceeds the 500 MB download limit.")

    return source


CLIP_NAME_RE = re.compile(r"^clip-(\d+)\.mp4$")


def _caption_index(name: str) -> int:
    match = CLIP_NAME_RE.fullmatch(name)
    if not match:
        raise HTTPException(404, "Clip not found.")
    return int(match.group(1))


def _job_source_path(job_id: str, item: dict[str, Any]) -> Path | None:
    folder = DATA / job_id
    stored = item.get("source_path")
    if stored:
        candidate = folder / str(stored)
        if candidate.is_file():
            return candidate
    candidates = [
        path for path in folder.glob("source.*")
        if path.is_file() and ".part" not in path.name and path.suffix.lower() in {
            ".mp4", ".mov", ".m4v", ".webm", ".mkv", ".avi", ".ogv", ".ogg", ".mpg", ".mpeg",
        }
    ]
    return max(candidates, key=lambda path: path.stat().st_mtime) if candidates else None


def _result_for(item: dict[str, Any], name: str) -> dict[str, Any]:
    for result in item.get("results", []) or []:
        if str(result.get("name")) == name:
            return result
    raise HTTPException(404, "Clip not found.")


def _caption_state_path(job_id: str, name: str) -> Path:
    index = _caption_index(name)
    return DATA / job_id / f"caption-{index}.json"


def _initial_caption_state(job_id: str, item: dict[str, Any], result: dict[str, Any], style: str) -> dict[str, Any]:
    rows: list[dict[str, Any]] = []
    transcript_path = DATA / job_id / "transcript.json"
    if transcript_path.is_file():
        try:
            rows = json.loads(transcript_path.read_text(encoding="utf-8"))
        except (ValueError, OSError):
            rows = []
    width, height = OUTPUT_DIMENSIONS.get(str(item.get("ratio", "9:16")), OUTPUT_DIMENSIONS["9:16"])
    defaults = default_settings(style)
    defaults["language"] = str(item.get("language") or "en")
    settings = normalize_settings(style, defaults, width, height)
    cues = build_cues(rows, int(settings["maxWords"]), int(settings["maxCharacters"]))
    duration = max(0.1, float(result["end"]) - float(result["start"]))
    return {
        "style": style,
        "settings": settings,
        "cues": localize_cues(cues, float(result["start"]), float(result["end"])),
        # Clip-local kept sections. The full window is the non-destructive default.
        "segments": [{"start": 0.0, "end": round(duration, 3)}],
        "updated_at": time.time(),
    }


def _read_caption_state(job_id: str, item: dict[str, Any], result: dict[str, Any]) -> dict[str, Any]:
    path = _caption_state_path(job_id, str(result["name"]))
    style = item.get("caption_style")
    if style not in CAPTION_STYLES:
        style = DEFAULT_STYLE if item.get("captions", True) else STYLE_NONE
    if path.is_file():
        try:
            state = json.loads(path.read_text(encoding="utf-8"))
        except (ValueError, OSError):
            state = {}
    else:
        state = _initial_caption_state(job_id, item, result, style)
        _write_caption_state(path, state)
    state_style = state.get("style") if state.get("style") in CAPTION_STYLES else style
    width, height = OUTPUT_DIMENSIONS.get(str(item.get("ratio", "9:16")), OUTPUT_DIMENSIONS["9:16"])
    incoming = dict(state.get("settings") or {})
    incoming.setdefault("language", item.get("language") or "en")
    settings = normalize_settings(state_style, incoming, width, height)
    cues = [normalize_cue(cue) for cue in state.get("cues", []) if isinstance(cue, dict)]
    original_duration = max(0.1, float(result["end"]) - float(result["start"]))
    segments = safe_segments(state.get("segments"), original_duration)
    return {
        "style": state_style,
        "settings": settings,
        "cues": cues,
        "segments": segments,
        "updated_at": float(state.get("updated_at") or 0.0),
    }


def _write_caption_state(path: Path, state: dict[str, Any]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_name(f".{path.name}.{uuid.uuid4().hex}.tmp")
    temporary.write_text(json.dumps(state, ensure_ascii=False, indent=2), encoding="utf-8")
    temporary.replace(path)


def _clip_dimensions(item: dict[str, Any]) -> tuple[int, int]:
    return OUTPUT_DIMENSIONS.get(str(item.get("ratio", "9:16")), OUTPUT_DIMENSIONS["9:16"])


def _write_clip_ass(
    job_id: str,
    name: str,
    state: dict[str, Any],
    duration: float,
) -> Path | None:
    """Writes the ASS track for one clip. Returns None when captions are off."""

    settings = state["settings"]
    width, height = int(settings.get("playResX", 1080)), int(settings.get("playResY", 1920))
    ass = captions_to_ass(
        state["cues"], settings, max(0.1, duration), width, height,
    )
    if ass is None:
        return None
    path = DATA / job_id / f"captions-{_caption_index(name)}.ass"
    path.write_text(ass, encoding="utf-8")
    return path


def _vision_for_job(job_id: str) -> dict[str, Any]:
    path = DATA / job_id / "vision.json"
    if not path.is_file():
        return {}
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (ValueError, OSError):
        return {}
    return data if isinstance(data, dict) else {}


def _source_dimensions(job_id: str, item: dict[str, Any], source: Path) -> tuple[int, int]:
    video = item.get("video")
    if isinstance(video, dict):
        width, height = int(video.get("width", 0) or 0), int(video.get("height", 0) or 0)
        if width > 0 and height > 0:
            return width, height
    try:
        meta = probe(source)
        return int(meta["width"]), int(meta["height"])
    except Exception:
        return 0, 0


def _build_results_archive(job_id: str, item: dict[str, Any]) -> Path:
    """Rebuilds results.zip from the current clip files so caption re-renders are included."""

    folder = DATA / job_id
    archive = folder / "results.zip"
    clip_paths = [
        folder / str(result.get("name"))
        for result in item.get("results", []) or []
        if CLIP_NAME_RE.fullmatch(str(result.get("name")))
    ]

    # Reuse an archive that is newer than every clip: downloading twice must not
    # re-zip hundreds of megabytes. A caption re-render updates the clip mtime.
    if archive.is_file() and clip_paths and all(
        path.is_file() and path.stat().st_mtime <= archive.stat().st_mtime
        for path in clip_paths
    ):
        return archive

    temporary = folder / f".results.{uuid.uuid4().hex}.zip"
    with zipfile.ZipFile(temporary, "w", zipfile.ZIP_DEFLATED) as zf:
        for path in clip_paths:
            if path.is_file():
                zf.write(path, path.name)
        for extra in (
            "transcript.txt", "transcript.json", "vision.json",
            "audio.json", "speakers.json",
        ):
            path = folder / extra
            if path.is_file():
                zf.write(path, extra)
    temporary.replace(archive)
    return archive


def _set_clip_render_state(
    job_id: str,
    name: str,
    status: str,
    progress: float,
    message: str,
) -> None:
    with lock:
        item = jobs.get(job_id)
        if not item:
            return
        renders = item.setdefault("caption_renders", {})
        renders[name] = {
            "status": status,
            "progress": max(0.0, min(1.0, progress)),
            "message": message,
            "updated_at": time.time(),
        }
        save_job(item)


def _touch_caption_result(job_id: str, name: str, style: str) -> None:
    with lock:
        item = jobs.get(job_id)
        if not item:
            return
        for result in item.get("results", []) or []:
            if str(result.get("name")) == name:
                result["caption_style"] = style
                result["caption_updated_at"] = time.time()
                break
        save_job(item)


def process_job(
    job_id: str,
    source: Path,
    language: str,
    clip_length: str,
    ratio: str,
    captions: bool = True,
    caption_style: str = DEFAULT_STYLE,
    max_clips: int = 5,
) -> None:
    folder = source.parent
    cancel = _cancel_event(job_id)
    try:
        check_cancel(job_id)
        update(job_id, "probe", "Reading video information...", 0.05)
        meta = probe(source)

        update(job_id, "audio", "Extracting mono 16 kHz audio...", 0.12, video=meta)
        audio = folder / "audio.wav"
        run([
            "ffmpeg", "-hide_banner", "-loglevel", "error", "-y",
            "-i", str(source), "-vn", "-ac", "1", "-ar", "16000",
            "-threads", str(CPU_THREADS), str(audio)
        ], cancel)
        check_cancel(job_id)

        update(
            job_id, "transcribe",
            f"Transcribing with Whisper {WHISPER_MODEL} on CPU (INT8)...",
            0.25
        )
        last_transcribe = 0.25

        def on_transcribe_progress(fraction: float) -> None:
            nonlocal last_transcribe
            check_cancel(job_id)
            value = 0.25 + 0.12 * fraction
            if value - last_transcribe >= 0.01:
                last_transcribe = value
                update(
                    job_id, "transcribe",
                    f"Transcribing with Whisper {WHISPER_MODEL} ({round(fraction * 100)}%)...",
                    value,
                )

        transcript = transcribe(audio, language, meta["duration"], on_transcribe_progress)
        check_cancel(job_id)

        update(
            job_id, "speakers",
            "Measuring speech energy and separating speakers...",
            0.38,
        )
        audio_analysis: dict[str, Any] | None = None
        diarization: dict[str, Any] | None = None
        try:
            samples, sample_rate = read_wav_mono(audio)
            audio_analysis = analyze_samples(samples, sample_rate)
            diarization = diarize(samples, sample_rate, transcript)
            annotate_segments(transcript, diarization)
            del samples
        except JobCancelled:
            raise
        except Exception as exc:
            # Audio intelligence is an enhancement. A failure records an honest
            # reason and lets transcription, vision and rendering continue.
            audio_analysis = {"engine": "unavailable", "reason": str(exc), "frames": []}
            diarization = {
                "engine": "unavailable",
                "reason": str(exc),
                "speakers": [],
                "turns": [],
                "assignment": [],
            }

        check_cancel(job_id)
        (folder / "transcript.json").write_text(
            json.dumps(transcript, ensure_ascii=False, indent=2),
            encoding="utf-8"
        )
        (folder / "transcript.txt").write_text(
            "\n".join(s["text"] for s in transcript),
            encoding="utf-8"
        )
        (folder / "audio.json").write_text(
            json.dumps(audio_analysis, ensure_ascii=False),
            encoding="utf-8"
        )
        (folder / "speakers.json").write_text(
            json.dumps(diarization, ensure_ascii=False),
            encoding="utf-8"
        )
        audio.unlink(missing_ok=True)

        update(
            job_id, "vision",
            "Analyzing sampled video frames with YOLOX and MediaPipe...",
            0.42
        )
        from app.vision_engine import analyze_video

        vision_interval = max(1.0, meta["duration"] / 60.0)

        def on_vision_progress(analyzed: int, total: int) -> None:
            check_cancel(job_id)
            fraction = analyzed / max(1, total)
            update(
                job_id, "vision",
                f"Analyzing video frames ({analyzed}/{total})...",
                0.42 + 0.10 * fraction,
            )

        try:
            vision = analyze_video(
                str(source),
                sample_interval=vision_interval,
                max_frames=60,
                on_progress=on_vision_progress,
            )
        except JobCancelled:
            raise
        except Exception as exc:
            # Vision is an enhancement: a missing model or unsupported codec must
            # not throw away a real transcript and the clips that can be rendered.
            vision = {
                "engine": "unavailable",
                "reason": str(exc),
                "frames_analyzed": 0,
                "sample_interval": vision_interval,
                "duration": meta["duration"],
                "frames": [],
            }
        check_cancel(job_id)

        (folder / "vision.json").write_text(
            json.dumps(vision, ensure_ascii=False, indent=2),
            encoding="utf-8"
        )

        # Speaker-to-face association needs the vision tracks, so it runs after
        # vision. It records measured co-occurrence, never identity.
        if diarization is not None:
            try:
                diarization["face_matches"] = match_speakers_to_faces(diarization, vision)
            except Exception as exc:
                diarization["face_match_reason"] = str(exc)
                diarization["face_matches"] = []
            (folder / "speakers.json").write_text(
                json.dumps(diarization, ensure_ascii=False),
                encoding="utf-8"
            )

        vision_summary = {
            "engine": vision.get("engine"),
            "reason": vision.get("reason"),
            "frames_analyzed": vision.get("frames_analyzed", 0),
            "sample_interval": vision.get("sample_interval"),
            "duration": vision.get("duration"),
            "scene_changes": len(vision.get("scene_changes") or []),
            "motion": round(
                sum(float(frame.get("motion", 0.0) or 0.0) for frame in vision.get("frames", []))
                / max(1, len(vision.get("frames", []))),
                3,
            ),
        }

        audio_summary = {
            key: value for key, value in (audio_analysis or {}).items()
            if key != "frames"
        }
        word_count = sum(len(segment.get("words") or []) for segment in transcript)
        audio_summary["word_count"] = word_count
        audio_summary["speech_rate"] = speech_rate(
            word_count / max(meta["duration"] / 60.0, 1e-6)
        ) if word_count else speech_rate(0.0)

        speakers_summary = speaker_summary(diarization)

        update(
            job_id, "highlights",
            "Selecting clip windows from speech, audio energy and visual context...",
            0.54,
            transcript_segments=len(transcript),
            vision=vision_summary,
            audio=audio_summary,
            speakers=speakers_summary,
        )

        clips = choose_highlights(
            transcript,
            meta["duration"],
            clip_length,
            vision=vision,
            max_clips=max_clips,
            audio_analysis=audio_analysis,
            speaker_result=diarization,
        )
        if not clips:
            raise RuntimeError(
                "No usable speech segments were detected. "
                "Try another language or a video with clearer speech."
            )

        style = caption_style if caption_style in CAPTION_STYLES else DEFAULT_STYLE
        if not captions:
            style = STYLE_NONE

        results = []
        for index, clip in enumerate(clips, 1):
            check_cancel(job_id)
            visual = summarize_vision_for_clip(
                vision, clip["start"], clip["end"]
            )
            clip["visual"] = visual

            base_progress = 0.60 + 0.30 * ((index - 1) / len(clips))
            span = 0.30 / len(clips)

            update(
                job_id, "render",
                f"Rendering clip {index} of {len(clips)} (one FFmpeg process at a time)...",
                base_progress,
                clips=clips
            )

            output = folder / f"clip-{index}.mp4"
            result = {
                "name": output.name,
                "start": clip["start"],
                "end": clip["end"],
                "duration": clip["end"] - clip["start"],
                "text": clip["text"],
                "visual": visual,
                "caption_style": style,
                "score": clip.get("score"),
                "score_breakdown": clip.get("score_breakdown", {}),
                "reasons": clip.get("reasons", []),
                "audio": clip.get("audio", {}),
                "speaker": clip.get("speaker"),
                "speaker_label": clip.get("speaker_label"),
                "speakers": clip.get("speakers", []),
            }
            ass_path = None
            with lock:
                item = jobs.get(job_id)
            if captions and item is not None:
                state = _initial_caption_state(job_id, item, result, style)
                _write_caption_state(_caption_state_path(job_id, output.name), state)
                ass_path = _write_clip_ass(job_id, output.name, state, result["duration"])

            def on_render_progress(fraction: float, start_value: float = base_progress, width: float = span) -> None:
                update(
                    job_id, "render",
                    f"Rendering clip {index} of {len(clips)}...",
                    min(0.90, start_value + width * max(0.0, min(1.0, fraction))),
                    clips=clips,
                )

            try:
                render_clip(
                    source, output, ass_path,
                    clip["start"], clip["end"], ratio,
                    vision=vision,
                    source_width=meta["width"],
                    source_height=meta["height"],
                    burn_captions=captions and ass_path is not None,
                    on_progress=on_render_progress,
                    cancel_event=cancel,
                )
            except BaseException:
                output.unlink(missing_ok=True)
                raise
            finally:
                if ass_path is not None:
                    ass_path.unlink(missing_ok=True)

            results.append(result)

        check_cancel(job_id)
        update(
            job_id, "package",
            "Packaging rendered clips, transcript and visual analysis...",
            0.95,
            results=results
        )

        with lock:
            item = jobs.get(job_id) or {}
        _build_results_archive(job_id, {**item, "results": results})

        update(
            job_id, "done",
            "Processing completed successfully.",
            1.0,
            results=results,
            vision=vision_summary,
            audio=audio_summary,
            speakers=speakers_summary,
            download=f"/api/jobs/{job_id}/download"
        )

    except JobCancelled:
        update(job_id, "cancelled", "Processing was cancelled.", 1.0)
    except Exception as exc:
        if cancel.is_set():
            update(job_id, "cancelled", "Processing was cancelled.", 1.0)
        else:
            update(job_id, "error", str(exc), 1.0, error=str(exc))
    finally:
        with lock:
            cancel_events.pop(job_id, None)




@app.get("/api/health")
def health():
    with lock:
        pending = sum(1 for item in jobs.values() if item.get("step") not in TERMINAL_STEPS)
    return {
        "status": "ok",
        "queue_workers": 1,
        "pending_jobs": pending,
        "max_pending_jobs": MAX_PENDING_JOBS,
        "whisper_model": WHISPER_MODEL,
        "cpu_threads": CPU_THREADS,
        "vision_models": (Path(os.getenv("CLIP_VISION_DIR", ROOT / "models" / "vision")) / "yolox_nano.onnx").is_file(),
        "audio_engine": "rms-spectral",
        "diarization_engine": "mfcc-agglomerative",
    }


def _plan_for_user(db: Session, user: User) -> str:
    return billing.plan_for(db, user.id)


def _require_pro(db: Session, user: User, feature: str = "Editing clips") -> None:
    if _plan_for_user(db, user) != billing.PRO:
        raise HTTPException(
            403,
            f"{feature} is a Pro feature. Upgrade to Pro to continue.",
        )


def _enforce_job_options(
    db: Session,
    user: User,
    max_clips: int,
    caption_style: str,
) -> None:
    """The server, not the browser, decides what each plan may request."""

    plan = _plan_for_user(db, user)
    allowed_clips = billing.PRO_MAX_CLIPS if plan == billing.PRO else billing.FREE_MAX_CLIPS
    if max_clips not in allowed_clips:
        if plan == billing.PRO:
            message = "Pro supports 3, 5, 8 or 10 clips."
        else:
            message = "The Free plan supports 3 or 5 clips. Upgrade to Pro for 8 or 10."
        raise HTTPException(403, message)

    if caption_style != STYLE_NONE:
        allowed_styles = CAPTION_STYLES if plan == billing.PRO else billing.FREE_CAPTION_STYLES
        if caption_style not in allowed_styles:
            raise HTTPException(
                403,
                "This caption style is a Pro feature. Free includes Hormozi, Creator Pop and TikTok Hype.",
            )


@app.post("/api/jobs")
async def create_job(
    file: UploadFile = File(...),
    language: str = Form("auto"),
    clip_length: str = Form("medium"),
    ratio: str = Form("9:16"),
    captions: bool = Form(True),
    caption_style: str = Form(DEFAULT_STYLE),
    max_clips: int = Form(5),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    if (
        clip_length not in {"short", "medium", "long"}
        or ratio not in {"9:16", "16:9", "4:5"}
        or language not in {"auto", "en", "ar"}
        or caption_style not in CAPTION_STYLES
        or max_clips < 1 or max_clips > 12
    ):
        raise HTTPException(400, "Invalid processing options.")
    if not captions:
        caption_style = STYLE_NONE
    _enforce_job_options(db, current_user, max_clips, caption_style)
    suffix = Path(file.filename or "video.mp4").suffix.lower()
    if suffix not in {".mp4", ".mov", ".m4v", ".webm", ".mkv", ".avi", ".ogv", ".ogg", ".mpg", ".mpeg"}:
        suffix = ".mp4"
    job_id = uuid.uuid4().hex

    with lock:
        pending = sum(1 for item in jobs.values() if item.get("step") not in TERMINAL_STEPS)
        if pending >= MAX_PENDING_JOBS:
            raise HTTPException(429, "The processing queue is full. Please try again in a few minutes.")

        jobs[job_id] = {
            "id": job_id,
            "owner_id": current_user.id,
            "step": "uploading",
            "message": "Receiving video upload...",
            "progress": 0,
            "created_at": time.time(),
            "ratio": ratio,
            "clip_length": clip_length,
            "language": language,
            "captions": captions,
            "caption_style": caption_style,
            "max_clips": max_clips,
            "source_name": file.filename or "Uploaded video",
            "source_type": "upload",
        }
        save_job(jobs[job_id])

    folder = DATA / job_id
    folder.mkdir(parents=True)
    source = folder / f"source{suffix}"
    total = 0

    try:
        with source.open("wb") as out:
            while chunk := await file.read(1024 * 1024):
                total += len(chunk)
                if total > MAX_UPLOAD:
                    raise HTTPException(413, "Video exceeds the configured upload limit.")
                out.write(chunk)
    except Exception:
        shutil.rmtree(folder, ignore_errors=True)
        with lock:
            jobs.pop(job_id, None)
            delete_job(job_id)
        raise

    if total == 0:
        shutil.rmtree(folder, ignore_errors=True)
        with lock:
            jobs.pop(job_id, None)
            delete_job(job_id)
        raise HTTPException(400, "Uploaded file is empty.")

    with lock:
        jobs[job_id].update({
            "step": "queued",
            "message": "Waiting in the single-worker queue...",
            "progress": 0,
            "size": total
        })
        save_job(jobs[job_id])

    executor.submit(process_job, job_id, source, language, clip_length, ratio, captions, caption_style, max_clips)
    return {"id": job_id, "status_url": f"/api/jobs/{job_id}"}


def process_youtube_job(
    job_id: str,
    url: str,
    language: str,
    clip_length: str,
    ratio: str,
    captions: bool = True,
    caption_style: str = DEFAULT_STYLE,
    max_clips: int = 5,
) -> None:
    folder = DATA / job_id
    try:
        check_cancel(job_id)
        update(
            job_id, "downloading",
            "Downloading YouTube video...",
            0.02
        )
        source = download_youtube_video(url, folder, _cancel_event(job_id))
        check_cancel(job_id)

        with lock:
            if job_id in jobs:
                jobs[job_id]["size"] = source.stat().st_size
                save_job(jobs[job_id])

        process_job(job_id, source, language, clip_length, ratio, captions, caption_style, max_clips)

    except JobCancelled:
        update(job_id, "cancelled", "Processing was cancelled.", 1.0)
    except Exception as exc:
        if is_cancelled(job_id):
            update(job_id, "cancelled", "Processing was cancelled.", 1.0)
        else:
            update(job_id, "error", str(exc), 1.0, error=str(exc))


@app.post("/api/jobs/youtube")
async def create_youtube_job(
    url: str = Form(...),
    language: str = Form("auto"),
    clip_length: str = Form("medium"),
    ratio: str = Form("9:16"),
    captions: bool = Form(True),
    caption_style: str = Form(DEFAULT_STYLE),
    max_clips: int = Form(5),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    if (
        clip_length not in {"short", "medium", "long"}
        or ratio not in {"9:16", "16:9", "4:5"}
        or language not in {"auto", "en", "ar"}
        or caption_style not in CAPTION_STYLES
        or max_clips < 1 or max_clips > 12
    ):
        raise HTTPException(400, "Invalid processing options.")
    if not captions:
        caption_style = STYLE_NONE
    _enforce_job_options(db, current_user, max_clips, caption_style)

    try:
        normalized_url = validate_youtube_url(url)
    except ValueError as exc:
        raise HTTPException(400, str(exc))

    job_id = uuid.uuid4().hex

    with lock:
        pending = sum(
            1 for item in jobs.values()
            if item.get("step") not in TERMINAL_STEPS
        )
        if pending >= MAX_PENDING_JOBS:
            raise HTTPException(
                429,
                "The processing queue is full. Please try again in a few minutes."
            )

        jobs[job_id] = {
            "id": job_id,
            "owner_id": current_user.id,
            "step": "queued",
            "message": "Waiting in the single-worker queue...",
            "progress": 0,
            "created_at": time.time(),
            "ratio": ratio,
            "clip_length": clip_length,
            "language": language,
            "captions": captions,
            "caption_style": caption_style,
            "max_clips": max_clips,
            "source_name": "YouTube video",
            "source_type": "youtube"
        }
        save_job(jobs[job_id])

    executor.submit(
        process_youtube_job,
        job_id,
        normalized_url,
        language,
        clip_length,
        ratio,
        captions,
        caption_style,
        max_clips,
    )

    return {"id": job_id, "status_url": f"/api/jobs/{job_id}"}


@app.get("/api/jobs/{job_id}")
def get_job(
    job_id: str,
    current_user: User = Depends(get_current_user)
):
    with lock:
        item = jobs.get(job_id)
        if not item or item.get("owner_id") != current_user.id:
            raise HTTPException(404, "Job not found.")
        if project_is_expired(item):
            raise HTTPException(404, "This project expired.")
        result = dict(item)
        result["expires_at"] = project_expiry(item)
        result.pop("owner_id", None)
        return result


@app.get("/api/jobs")
def list_jobs(
    current_user: User = Depends(get_current_user)
):
    now = time.time()
    plan = owner_plan(current_user.id)
    with lock:
        items = [
            {
                "id": item.get("id"),
                "step": item.get("step"),
                "progress": item.get("progress", 0),
                "message": item.get("message", ""),
                "created_at": item.get("created_at", 0),
                "completed_at": item.get("completed_at"),
                "expires_at": project_expiry(item, plan),
                "ratio": item.get("ratio", "9:16"),
                "clip_length": item.get("clip_length", "medium"),
                "caption_style": item.get("caption_style", "word-cut"),
                "captions": item.get("captions", True),
                "source_name": item.get("source_name", "Video"),
                "source_type": item.get("source_type", "upload"),
                "results": item.get("results", []),
                "audio": item.get("audio"),
                "speakers": item.get("speakers"),
                "error": item.get("error") if item.get("step") in {"error", "interrupted", "cancelled"} else None,
            }
            for item in jobs.values()
            if item.get("owner_id") == current_user.id
            # Expired projects disappear from the interface even if the
            # background pass has not reached them yet.
            and not (item.get("step") == "done" and project_is_expired(item, now, plan))
        ]

    items.sort(key=lambda item: float(item.get("created_at") or 0), reverse=True)
    return {"jobs": items}


@app.delete("/api/jobs/{job_id}")
def cancel_job(
    job_id: str,
    current_user: User = Depends(get_current_user),
):
    """Stops a queued or running job. The worker terminates its FFmpeg process."""

    with lock:
        item = jobs.get(job_id)
        if not item or item.get("owner_id") != current_user.id:
            raise HTTPException(404, "Job not found.")
        if item.get("step") in TERMINAL_STEPS:
            return {"id": job_id, "status": item.get("step")}
        queued = item.get("step") == "queued"
        item["message"] = "Cancelling..."
        if queued:
            item.update({"step": "cancelled", "progress": 1.0, "message": "Processing was cancelled."})
        save_job(item)

    request_cancel(job_id)
    # A queued job has no running stage to stop; its worker will skip it.
    if not queued:
        update(job_id, "cancelling", "Cancelling...", float(item.get("progress", 0)))
        return {"id": job_id, "status": "cancelling"}
    return {"id": job_id, "status": "cancelled"}


@app.delete("/api/jobs/{job_id}/project")
def delete_project(
    job_id: str,
    current_user: User = Depends(get_current_user),
):
    """Permanently deletes one finished project and all of its stored files."""

    with lock:
        item = jobs.get(job_id)
        if not item or item.get("owner_id") != current_user.id:
            raise HTTPException(404, "Job not found.")
        if item.get("step") not in TERMINAL_STEPS:
            raise HTTPException(409, "Cancel the running job before deleting it.")
        if _project_render_busy(item):
            raise HTTPException(409, "Wait for the current render to finish.")

    if not _delete_project(job_id):
        raise HTTPException(409, "The project could not be deleted yet.")
    return {"id": job_id, "status": "deleted"}


poster_lock = threading.Lock()


def _owned_job(job_id: str, owner_id: int) -> dict[str, Any]:
    with lock:
        item = jobs.get(job_id)

    if not item or item.get("owner_id") != owner_id:
        raise HTTPException(404, "Job not found.")
    if project_is_expired(item):
        raise HTTPException(404, "This project expired.")

    return item


def _rendered_clip(item: dict[str, Any], job_id: str, name: str) -> Path:
    if item.get("step") != "done":
        raise HTTPException(404, "Results are not ready.")

    match = CLIP_NAME_RE.fullmatch(name)
    if not match:
        raise HTTPException(404, "Clip not found.")

    if name not in {str(result.get("name")) for result in item.get("results", [])}:
        raise HTTPException(404, "Clip not found.")

    folder = (DATA / job_id).resolve()
    path = (folder / name).resolve()
    if path.parent != folder or not path.is_file():
        raise HTTPException(404, "Clip not found.")

    return path


@app.get("/api/jobs/{job_id}/clips/{name}")
def get_job_clip(
    job_id: str,
    name: str,
    download: bool = False,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    item = _owned_job(job_id, current_user.id)
    path = _rendered_clip(item, job_id, name)
    if download and _plan_for_user(db, current_user) != billing.PRO:
        if not ads.consume_grant(db, current_user.id, job_id, name):
            raise HTTPException(
                402,
                "Watch one rewarded ad to download this clip, or upgrade to Pro.",
            )
    filename = f"clipanything-{job_id[:8]}-{name}" if download else None
    return FileResponse(path, media_type="video/mp4", filename=filename)


@app.get("/api/jobs/{job_id}/clips/{name}/poster")
def get_job_clip_poster(
    job_id: str,
    name: str,
    current_user: User = Depends(get_current_user)
):
    item = _owned_job(job_id, current_user.id)
    path = _rendered_clip(item, job_id, name)
    index = CLIP_NAME_RE.fullmatch(name)
    poster = DATA / job_id / f"poster-{index.group(1)}.jpg"

    if not poster.is_file():
        with poster_lock:
            if not poster.is_file():
                temporary = DATA / job_id / f".poster-{uuid.uuid4().hex}.jpg"
                try:
                    run([
                        "ffmpeg", "-hide_banner", "-loglevel", "error", "-y",
                        "-ss", "0.2", "-i", str(path),
                        "-frames:v", "1", "-vf", "scale=540:-2", "-q:v", "4",
                        str(temporary),
                    ])
                    temporary.replace(poster)
                except Exception as exc:
                    temporary.unlink(missing_ok=True)
                    raise HTTPException(404, "Preview not available.") from exc

    return FileResponse(
        poster,
        media_type="image/jpeg",
        headers={"Cache-Control": "private, max-age=86400"},
    )


@app.get("/api/jobs/{job_id}/clips/{name}/preview")
def get_job_clip_clean_preview(
    job_id: str,
    name: str,
    current_user: User = Depends(get_current_user),
):
    """Uncaptioned, cropped preview of the original clip window.

    The Reel editor draws its captions live over this file, so the preview never
    shows old burned-in captions underneath new ones. It is rendered once per
    clip and cached; it is intentionally lower quality than the final Reel.
    """

    item = _owned_job(job_id, current_user.id)
    _rendered_clip(item, job_id, name)
    result = _result_for(item, name)
    index = _caption_index(name)
    preview = DATA / job_id / f"preview-{index}.mp4"

    if not preview.is_file():
        with poster_lock:
            if not preview.is_file():
                source = _job_source_path(job_id, item)
                if source is None:
                    raise HTTPException(404, "The original video is no longer available.")
                vision = _vision_for_job(job_id)
                source_width, source_height = _source_dimensions(job_id, item, source)
                temporary = DATA / job_id / f".preview-{uuid.uuid4().hex}.mp4"
                command = build_clip_command(
                    source, temporary, None,
                    float(result["start"]), float(result["end"]),
                    str(item.get("ratio", "9:16")),
                    vision=vision,
                    source_width=source_width,
                    source_height=source_height,
                )
                # A preview does not need final-export quality; ultrafast keeps
                # the one-time cost low on the 2-vCPU host.
                if "-crf" in command:
                    command[command.index("-crf") + 1] = "30"
                if "-preset" in command:
                    command[command.index("-preset") + 1] = "ultrafast"
                try:
                    run(command)
                    temporary.replace(preview)
                except Exception as exc:
                    temporary.unlink(missing_ok=True)
                    raise HTTPException(404, "Preview could not be prepared.") from exc

    return FileResponse(
        preview,
        media_type="video/mp4",
        headers={"Cache-Control": "private, max-age=86400"},
    )


@app.get("/api/jobs/{job_id}/clips/{name}/captions")
def get_clip_captions(
    job_id: str,
    name: str,
    current_user: User = Depends(get_current_user),
):
    item = _owned_job(job_id, current_user.id)
    _rendered_clip(item, job_id, name)
    state = _read_caption_state(job_id, item, _result_for(item, name))
    with lock:
        render = dict((item.get("caption_renders") or {}).get(name) or {})
    width, height = _clip_dimensions(item)
    result = _result_for(item, name)
    original_duration = max(0.1, float(result["end"]) - float(result["start"]))
    return {
        **state,
        "width": width,
        "height": height,
        "duration": max(0.1, segments_duration(state["segments"])),
        "originalDuration": original_duration,
        "clipStart": float(result["start"]),
        "clipEnd": float(result["end"]),
        "render": render,
    }


@app.put("/api/jobs/{job_id}/clips/{name}/captions")
def update_clip_captions(
    job_id: str,
    name: str,
    payload: dict[str, Any] = Body(...),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    _require_pro(db, current_user, "Editing clips")
    item = _owned_job(job_id, current_user.id)
    _rendered_clip(item, job_id, name)
    result = _result_for(item, name)
    width, height = _clip_dimensions(item)

    with lock:
        render_status = str(((item.get("caption_renders") or {}).get(name) or {}).get("status") or "")
    if render_status in {"queued", "running"}:
        raise HTTPException(409, "Wait for the current caption render to finish.")

    current = _read_caption_state(job_id, item, result)
    style = payload.get("style", current["style"])
    if style not in CAPTION_STYLES:
        raise HTTPException(400, "Unknown caption style.")
    settings = normalize_settings(style, payload.get("settings", current["settings"]), width, height)

    incoming_cues = payload.get("cues")
    if incoming_cues is None:
        cues = current["cues"]
    elif not isinstance(incoming_cues, list) or len(incoming_cues) > 2000:
        raise HTTPException(400, "Invalid caption cues.")
    else:
        cues = []
        for raw in incoming_cues:
            if not isinstance(raw, dict):
                continue
            cleaned = {
                "start": raw.get("start"),
                "end": raw.get("end"),
                "text": str(raw.get("text", ""))[:500],
                "words": [
                    {
                        "text": str(word.get("text", ""))[:80],
                        "start": word.get("start"),
                        "end": word.get("end"),
                        **({"confidence": word["confidence"]} if isinstance(word.get("confidence"), (int, float)) else {}),
                    }
                    for word in (raw.get("words") or [])[:300]
                    if isinstance(word, dict)
                ],
                "timingSource": raw.get("timingSource") if raw.get("timingSource") in {"forced", "estimated"} else None,
            }
            try:
                normalized = normalize_cue(cleaned)
            except (TypeError, ValueError):
                continue
            if normalized["end"] > normalized["start"]:
                cues.append(normalized)

    original_duration = max(0.1, float(result["end"]) - float(result["start"]))
    incoming_segments = payload.get("segments")
    if incoming_segments is None:
        segments = current["segments"]
    else:
        if incoming_cues is None:
            raise HTTPException(
                400,
                "Send the caption cues with a timeline change so their timing stays aligned.",
            )
        try:
            segments = normalize_segments(incoming_segments, original_duration)
        except ValueError as exc:
            raise HTTPException(400, str(exc)) from exc

    edited_duration = max(0.1, segments_duration(segments))
    state = {
        "style": settings["style"],
        "settings": settings,
        "cues": cues,
        "segments": segments,
        "updated_at": time.time(),
    }
    _write_caption_state(_caption_state_path(job_id, name), state)
    with lock:
        result["duration"] = round(edited_duration, 3)
        result["segments"] = len(segments)
        result["edited_at"] = time.time()
        save_job(item)
    _set_clip_render_state(
        job_id, name, "stale", 0.0,
        "Edits saved. Render the video to apply them.",
    )
    return {
        **state,
        "width": width,
        "height": height,
        "duration": edited_duration,
        "originalDuration": original_duration,
        "clipStart": float(result["start"]),
        "clipEnd": float(result["end"]),
        "render": {"status": "stale", "progress": 0.0, "message": "Edits saved. Render the video to apply them."},
    }


def _render_caption_job(job_id: str, name: str) -> None:
    """Renders the saved timeline + captions into the real Reel MP4.

    Every kept segment is encoded once with its own slice of the ASS track, then
    the parts are concatenated without re-encoding. This keeps the work linear in
    the kept duration on the 2-vCPU host instead of encoding twice.
    """

    parts: list[Path] = []
    ass_files: list[Path] = []
    try:
        with lock:
            item = jobs.get(job_id)
            snapshot = dict(item) if item else {}
            renders = dict((snapshot.get("caption_renders") or {}).get(name) or {})
        if renders.get("status") in {"queued", "running"}:
            _set_clip_render_state(job_id, name, "running", 0.02, "Preparing the caption render...")

        source = _job_source_path(job_id, snapshot)
        if source is None:
            raise RuntimeError("The original video is no longer available.")
        result = _result_for(snapshot, name)
        state = _read_caption_state(job_id, snapshot, result)
        settings = state["settings"]
        local_segments = state["segments"]
        source_segments = to_source_segments(local_segments, float(result["start"]))
        edited_duration = max(0.1, segments_duration(local_segments))
        cue_slices = slice_cues_for_segments(state["cues"], local_segments)
        width, height = _clip_dimensions(snapshot)
        vision = _vision_for_job(job_id)
        source_width, source_height = _source_dimensions(job_id, snapshot, source)
        target = DATA / job_id / name
        temporary = DATA / job_id / f".{name}.{uuid.uuid4().hex}.mp4"
        cancel = _cancel_event(job_id)

        _set_clip_render_state(job_id, name, "running", 0.05, "Rendering the edited clip...")

        elapsed = 0.0
        for index, (segment, cues) in enumerate(zip(source_segments, cue_slices)):
            check_cancel(job_id)
            segment_duration = max(0.05, float(segment["end"]) - float(segment["start"]))
            part = DATA / job_id / f".{name}.{uuid.uuid4().hex}.part{index}.mp4"
            parts.append(part)

            ass_path = None
            if state["style"] != STYLE_NONE and cues:
                ass_text = captions_to_ass(cues, settings, segment_duration, width, height)
                if ass_text:
                    ass_path = DATA / job_id / f".{name}.{uuid.uuid4().hex}.part{index}.ass"
                    ass_path.write_text(ass_text, encoding="utf-8")
                    ass_files.append(ass_path)

            base = elapsed

            def on_progress(fraction: float, base: float = base, span: float = segment_duration) -> None:
                done = base + span * max(0.0, min(1.0, fraction))
                _set_clip_render_state(
                    job_id, name, "running",
                    0.05 + 0.9 * min(1.0, done / edited_duration),
                    "Rendering the edited clip...",
                )

            render_clip(
                source, part, ass_path,
                float(segment["start"]), float(segment["end"]),
                str(snapshot.get("ratio", "9:16")),
                vision=vision,
                source_width=source_width,
                source_height=source_height,
                burn_captions=ass_path is not None,
                on_progress=on_progress,
                cancel_event=cancel,
            )
            elapsed += segment_duration

        check_cancel(job_id)
        if len(parts) == 1:
            parts[0].replace(temporary)
        else:
            concat_file = DATA / job_id / f".{name}.{uuid.uuid4().hex}.concat.txt"
            concat_file.write_text(concat_list_content(parts), encoding="utf-8")
            try:
                run([
                    "ffmpeg", "-hide_banner", "-loglevel", "error", "-y",
                    "-f", "concat", "-safe", "0", "-i", str(concat_file),
                    "-c", "copy", "-movflags", "+faststart", str(temporary),
                ], cancel)
            finally:
                concat_file.unlink(missing_ok=True)
        temporary.replace(target)

        index_match = CLIP_NAME_RE.fullmatch(name)
        if index_match:
            (DATA / job_id / f"poster-{index_match.group(1)}.jpg").unlink(missing_ok=True)

        with lock:
            item = jobs.get(job_id)
            if item:
                for entry in item.get("results", []) or []:
                    if str(entry.get("name")) == name:
                        entry["duration"] = round(edited_duration, 3)
                        entry["segments"] = len(local_segments)
                        entry["edited_at"] = time.time()
                        break
                save_job(item)
        _touch_caption_result(job_id, name, str(state["style"]))
        _set_clip_render_state(job_id, name, "done", 1.0, "Edited video is ready.")

    except Exception as exc:
        _set_clip_render_state(job_id, name, "error", 0.0, str(exc))
    finally:
        for part in parts:
            part.unlink(missing_ok=True)
        for ass_path in ass_files:
            ass_path.unlink(missing_ok=True)


@app.post("/api/jobs/{job_id}/clips/{name}/captions/render")
def render_clip_captions(
    job_id: str,
    name: str,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    _require_pro(db, current_user, "Editing clips")
    item = _owned_job(job_id, current_user.id)
    _rendered_clip(item, job_id, name)
    with lock:
        status = str(((item.get("caption_renders") or {}).get(name) or {}).get("status") or "")
    if status in {"queued", "running"}:
        raise HTTPException(409, "A caption render is already running for this clip.")
    _set_clip_render_state(job_id, name, "queued", 0.0, "Waiting for the caption renderer...")
    render_executor.submit(_render_caption_job, job_id, name)
    return {"status": "queued"}


@app.post("/api/jobs/{job_id}/clips/{name}/trim")
def trim_clip(
    job_id: str,
    name: str,
    payload: dict[str, Any] = Body(...),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Trims a clip to a smaller window of the source and re-renders it."""

    _require_pro(db, current_user, "Editing clips")
    item = _owned_job(job_id, current_user.id)
    _rendered_clip(item, job_id, name)
    result = _result_for(item, name)

    with lock:
        status = str(((item.get("caption_renders") or {}).get(name) or {}).get("status") or "")
    if status in {"queued", "running"}:
        raise HTTPException(409, "Wait for the current render to finish.")

    try:
        start = float(payload["start"])
        end = float(payload["end"])
    except (KeyError, TypeError, ValueError):
        raise HTTPException(400, "Provide a numeric start and end.")

    original_start = float(result["start"])
    original_end = float(result["end"])
    if not (start < end) or start < original_start - 0.01 or end > original_end + 0.01:
        raise HTTPException(400, "Choose a range inside the current clip.")
    if end - start < 1.0:
        raise HTTPException(400, "A clip must be at least 1 second long.")

    start = max(original_start, round(start, 3))
    end = min(original_end, round(end, 3))

    text = str(result.get("text", ""))
    rows: list[dict[str, Any]] = []
    transcript_path = DATA / job_id / "transcript.json"
    if transcript_path.is_file():
        try:
            rows = json.loads(transcript_path.read_text(encoding="utf-8"))
            text = " ".join(
                str(row.get("text", "")).strip()
                for row in rows
                if float(row.get("end", 0)) > start and float(row.get("start", 0)) < end
            ).strip() or text
        except (ValueError, OSError, TypeError):
            rows = []

    # Legacy single-window trim: it becomes a one-segment timeline and the
    # source window on the result is never destroyed, so the edit is reversible.
    state = _read_caption_state(job_id, item, result)
    settings = state["settings"]
    rebuilt: list[dict[str, Any]] = []
    if rows:
        try:
            rebuilt = localize_cues(
                build_cues(rows, int(settings.get("maxWords", 5)), int(settings.get("maxCharacters", 42))),
                start, end,
            )
        except (TypeError, ValueError):
            rebuilt = []
    new_state = {
        "style": state["style"],
        "settings": settings,
        "cues": rebuilt,
        "segments": [{"start": round(start - original_start, 3), "end": round(end - original_start, 3)}],
        "updated_at": time.time(),
    }
    _write_caption_state(_caption_state_path(job_id, name), new_state)

    with lock:
        result.update({
            "duration": round(end - start, 3),
            "text": text,
            "segments": 1,
            "trimmed": True,
        })
        save_job(item)

    _set_clip_render_state(job_id, name, "queued", 0.0, "Re-rendering the trimmed clip...")
    render_executor.submit(_render_caption_job, job_id, name)
    return {"status": "queued", "start": start, "end": end, "duration": round(end - start, 3)}


@app.get("/api/jobs/{job_id}/download")
def download_job(
    job_id: str,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    with lock:
        item = jobs.get(job_id)

    if not item or item.get("owner_id") != current_user.id:
        raise HTTPException(404, "Job not found.")
    if project_is_expired(item):
        raise HTTPException(404, "This project expired.")

    if item.get("step") != "done":
        raise HTTPException(404, "Results are not ready.")

    # Rebuild on demand so re-rendered captions are never missing from the ZIP.
    archive = _build_results_archive(job_id, item)
    if not archive.exists():
        raise HTTPException(404, "Result archive not found.")

    if _plan_for_user(db, current_user) != billing.PRO:
        names = [
            str(result.get("name"))
            for result in item.get("results", []) or []
            if result.get("name")
        ]
        if not ads.consume_grants(db, current_user.id, job_id, names):
            raise HTTPException(
                402,
                "Watch one rewarded ad for each clip in this ZIP, or upgrade to Pro.",
            )

    return FileResponse(archive, media_type="application/zip", filename=f"clipanything-{job_id[:8]}.zip")


# ---------------------------------------------------------------------------
# Rewarded ads for Free downloads
# ---------------------------------------------------------------------------


@app.get("/api/ads/status")
def ad_status(
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    plan = _plan_for_user(db, current_user)
    return {
        **ads.ad_public_config(),
        "plan": plan,
        "rewardRequired": plan != billing.PRO,
    }


@app.post("/api/ads/session")
def create_ad_session(
    payload: dict[str, Any] = Body(...),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    if _plan_for_user(db, current_user) == billing.PRO:
        raise HTTPException(400, "Pro downloads do not need an advertisement.")
    if not ads.ad_server_configured():
        raise HTTPException(
            503,
            "Rewarded ads are not configured yet. Upgrade to Pro to download without ads.",
        )
    job_id = str(payload.get("job_id") or "")
    clip_name = str(payload.get("clip_name") or "")
    item = _owned_job(job_id, current_user.id)
    _rendered_clip(item, job_id, clip_name)
    return ads.create_session(db, current_user.id, job_id, clip_name)


@app.get("/api/ads/session/{session_id}")
def get_ad_session(
    session_id: str,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    session = ads.session_for(db, session_id, current_user.id)
    if session is None:
        raise HTTPException(404, "Ad session not found.")
    return ads.session_payload(session)


@app.post("/api/ads/ssv")
async def rewarded_ad_ssv(
    request: Request,
    key: str = "",
    db: Session = Depends(get_db),
):
    """Server-to-server callback from the rewarded-ad provider.

    The provider must call this URL with its shared key (query ``key`` or the
    ``X-Ad-SSV-Key`` header) and the session token it received as an ad macro.
    A browser can see the token but never the key, so it cannot reward itself.
    """

    content_type = request.headers.get("content-type", "")
    data: dict[str, Any] = {}
    if "application/json" in content_type:
        try:
            parsed = await request.json()
            data = parsed if isinstance(parsed, dict) else {}
        except ValueError:
            data = {}
    else:
        try:
            form = await request.form()
            data = {str(name): str(value) for name, value in form.items()}
        except Exception:
            data = {}

    shared_key = key or request.headers.get("X-Ad-SSV-Key", "")
    session_id = str(data.get("session_id") or data.get("sessionId") or "")
    token = str(data.get("token") or "")
    if not ads.reward_session(db, session_id, token, shared_key):
        raise HTTPException(401, "Invalid or expired rewarded-ad callback.")
    return {"rewarded": True}

