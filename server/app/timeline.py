"""Edited-timeline helpers for Reel clips.

A Reel can be cut into several kept segments (split) and have sections removed
(delete). The caption state stores those segments in *clip-local* seconds, i.e.
relative to the original rendered clip window. Rendering converts them back to
source seconds; the editor preview (the clean clip) is already clip-local.

Everything here is pure and unit-testable: no FastAPI, no FFmpeg, no models.
"""

from __future__ import annotations

import math
from typing import Any, Iterable

from .caption_model import normalize_cue

MIN_SEGMENT_SECONDS = 0.2
MIN_TOTAL_SECONDS = 0.5
MAX_SEGMENTS = 30


def _number(value: Any, fallback: float) -> float:
    try:
        parsed = float(value)
    except (TypeError, ValueError):
        return fallback
    return parsed if math.isfinite(parsed) else fallback


def normalize_segments(raw: Any, duration: float) -> list[dict[str, float]]:
    """Clamps, sorts and merges timeline segments into [0, duration].

    Raises ValueError when nothing usable is left or the kept part is too short,
    so an API caller gets a clear 400 instead of a silently truncated render.
    """

    total = max(0.0, _number(duration, 0.0))
    if total <= 0:
        raise ValueError("The clip has no duration.")
    if not isinstance(raw, (list, tuple)):
        raise ValueError("Provide a list of segments.")

    cleaned: list[dict[str, float]] = []
    for item in raw[: MAX_SEGMENTS * 3]:
        if not isinstance(item, dict):
            continue
        start = max(0.0, min(total, _number(item.get("start"), -1.0)))
        end = max(0.0, min(total, _number(item.get("end"), -1.0)))
        if end - start < MIN_SEGMENT_SECONDS - 1e-6:
            continue
        cleaned.append({"start": round(start, 3), "end": round(end, 3)})

    if not cleaned:
        raise ValueError("Keep at least one section of the clip.")

    cleaned.sort(key=lambda seg: (seg["start"], seg["end"]))
    merged: list[dict[str, float]] = []
    for segment in cleaned:
        # Only real overlaps are merged. Touching segments (a split) must stay
        # separate, otherwise splitting a section would immediately undo itself.
        if merged and segment["start"] < merged[-1]["end"] - 1e-6:
            merged[-1]["end"] = max(merged[-1]["end"], segment["end"])
        else:
            merged.append(dict(segment))

    if len(merged) > MAX_SEGMENTS:
        raise ValueError(f"The timeline supports at most {MAX_SEGMENTS} sections.")
    if segments_duration(merged) < MIN_TOTAL_SECONDS - 1e-6:
        raise ValueError("Keep at least half a second of the clip.")
    return merged


def safe_segments(raw: Any, duration: float) -> list[dict[str, float]]:
    """Returns the full window when stored segments are missing or corrupt."""

    try:
        return normalize_segments(raw, duration)
    except ValueError:
        return [{"start": 0.0, "end": round(max(0.0, duration), 3)}]


def segments_duration(segments: Iterable[dict[str, float]]) -> float:
    return round(sum(max(0.0, float(seg["end"]) - float(seg["start"])) for seg in segments), 3)


def edited_offsets(segments: list[dict[str, float]]) -> list[tuple[float, float]]:
    """(edited start, segment duration) for every kept segment."""

    offsets: list[tuple[float, float]] = []
    cursor = 0.0
    for segment in segments:
        span = max(0.0, float(segment["end"]) - float(segment["start"]))
        offsets.append((round(cursor, 3), round(span, 3)))
        cursor += span
    return offsets


def original_to_edited(segments: list[dict[str, float]], time_value: float) -> float | None:
    """Clip-local original time -> edited-timeline time, or None if deleted."""

    cursor = 0.0
    for segment in segments:
        start, end = float(segment["start"]), float(segment["end"])
        if start <= time_value <= end:
            return round(cursor + (time_value - start), 3)
        cursor += max(0.0, end - start)
    return None


def edited_to_original(segments: list[dict[str, float]], time_value: float) -> float | None:
    """Edited-timeline time -> clip-local original time, or None past the end."""

    if time_value < 0:
        return None
    cursor = 0.0
    for segment in segments:
        span = max(0.0, float(segment["end"]) - float(segment["start"]))
        if time_value <= cursor + span:
            return round(float(segment["start"]) + (time_value - cursor), 3)
        cursor += span
    return None


def split_at(segments: list[dict[str, float]], time_value: float) -> list[dict[str, float]]:
    """Splits the segment containing ``time_value`` (original-local seconds)."""

    result: list[dict[str, float]] = []
    changed = False
    for segment in segments:
        start, end = float(segment["start"]), float(segment["end"])
        if not changed and start + MIN_SEGMENT_SECONDS <= time_value <= end - MIN_SEGMENT_SECONDS:
            result.append({"start": round(start, 3), "end": round(time_value, 3)})
            result.append({"start": round(time_value, 3), "end": round(end, 3)})
            changed = True
        else:
            result.append(dict(segment))
    return result if changed else [dict(segment) for segment in segments]


def delete_segment(segments: list[dict[str, float]], index: int) -> list[dict[str, float]]:
    """Removes one kept section. The caller keeps the last section."""

    if len(segments) <= 1 or index < 0 or index >= len(segments):
        return [dict(segment) for segment in segments]
    return [dict(segment) for position, segment in enumerate(segments) if position != index]


def to_source_segments(segments: list[dict[str, float]], clip_start: float) -> list[dict[str, float]]:
    return [
        {"start": round(clip_start + float(segment["start"]), 3),
         "end": round(clip_start + float(segment["end"]), 3)}
        for segment in segments
    ]


def slice_cues_for_segments(
    cues: Iterable[dict[str, Any]],
    segments: list[dict[str, float]],
) -> list[list[dict[str, Any]]]:
    """Splits edited-timeline cues into one list per kept segment.

    Each returned cue is in segment-local seconds, ready for
    ``captions_to_ass`` with the segment's own duration. Words that cross a cut
    are clipped into both sides instead of being dropped.
    """

    windows = [
        (offset, offset + span)
        for offset, span in edited_offsets(segments)
    ]
    result: list[list[dict[str, Any]]] = [[] for _ in segments]

    for raw in cues:
        if not isinstance(raw, dict):
            continue
        try:
            cue = normalize_cue(raw)
        except (TypeError, ValueError):
            continue
        for index, (window_start, window_end) in enumerate(windows):
            start = max(float(cue["start"]), window_start)
            end = min(float(cue["end"]), window_end)
            if end - start <= 0.02:
                continue
            words = []
            for word in cue["words"]:
                word_start = max(float(word["start"]), start)
                word_end = min(float(word["end"]), end)
                if word_end - word_start <= 0.01:
                    continue
                words.append({
                    **word,
                    "start": round(word_start - window_start, 3),
                    "end": round(word_end - window_start, 3),
                })
            text = " ".join(word["text"] for word in words)
            if not text and not cue["words"]:
                text = cue["text"]
            if not text:
                continue
            local = normalize_cue({
                "start": start - window_start,
                "end": end - window_start,
                "text": text,
                "words": words,
                "timingSource": cue.get("timingSource"),
            })
            if local["end"] > local["start"]:
                result[index].append(local)
    return result


def concat_list_content(parts: Iterable[Any]) -> str:
    """FFmpeg concat-demuxer file content with correctly quoted paths."""

    lines = []
    for part in parts:
        path = str(part).replace("\\", "/").replace("'", "'\\''")
        lines.append(f"file '{path}'")
    return "\n".join(lines) + "\n"
