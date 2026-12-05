"""Shared caption primitives used by the cue builder and the Capite renderer.

Keeping these in a leaf module avoids a circular import: ``captions`` owns the
cue model, ``capite_render`` owns the ASS event engine, and both speak the same
normalized cue and ASS colour/time formats.
"""

from __future__ import annotations

import math
import re
from typing import Any

_HEX_RE = re.compile(r"^[0-9a-fA-F]{6}$")

# Capite's templates default to 10% and its config documents 5-50%. The editor
# deliberately allows the full lower/upper caption area so a caption can be
# dragged anywhere; template defaults and looks are untouched.
CAPTION_EDITOR_POSITION_MIN = 2
CAPTION_EDITOR_POSITION_MAX = 90
CAPTION_EDITOR_X_MIN = 0.1
CAPTION_EDITOR_X_MAX = 0.9


def _valid_word(word: dict[str, Any]) -> dict[str, Any] | None:
    try:
        start = float(word.get("start"))
        end = float(word.get("end"))
    except (TypeError, ValueError):
        return None
    if not math.isfinite(start) or not math.isfinite(end) or end <= start:
        return None
    text = str(word.get("text", "")).strip()
    if not text:
        return None
    item = {"text": text, "start": start, "end": end}
    if word.get("confidence") is not None:
        try:
            item["confidence"] = float(word["confidence"])
        except (TypeError, ValueError):
            pass
    return item


def normalize_cue(cue: dict[str, Any]) -> dict[str, Any]:
    """Repairs overlapping/invalid word intervals inside one cue."""

    words = [word for word in (_valid_word(item) for item in cue.get("words", []) or []) if word]
    words.sort(key=lambda item: item["start"])
    cue_start = float(cue.get("start", words[0]["start"] if words else 0.0))
    cue_end = float(cue.get("end", words[-1]["end"] if words else cue_start + 0.02))
    cue_start = max(0.0, min(cue_start, words[0]["start"] if words else cue_start))
    cue_end = max(cue_start + 0.02, min(cue_end, words[-1]["end"] if words else cue_end))

    for index, word in enumerate(words):
        word["start"] = max(cue_start, min(word["start"], cue_end - 0.01))
        word["end"] = max(word["start"] + 0.01, min(word["end"], cue_end))
        if index > 0 and word["start"] < words[index - 1]["end"]:
            word["start"] = words[index - 1]["end"]
            word["end"] = max(word["start"] + 0.01, word["end"])

    text = str(cue.get("text", "")).strip() or " ".join(word["text"] for word in words)
    timing = cue.get("timingSource")
    return {
        "start": cue_start,
        "end": cue_end,
        "text": text,
        "words": words,
        "timingSource": timing if timing in {"forced", "estimated"} else None,
    }


def ass_color(hex_value: str | None, alpha: int = 0) -> str:
    value = (hex_value or "#ffffff").strip().lstrip("#")
    if not _HEX_RE.fullmatch(value):
        value = "ffffff"
    bgr = f"{value[4:6]}{value[2:4]}{value[0:2]}".upper()
    return f"&H{max(0, min(255, alpha)):02X}{bgr}"


def ass_time(seconds: float) -> str:
    value = max(0.0, seconds)
    hours = int(value // 3600)
    minutes = int((value % 3600) // 60)
    whole = int(value % 60)
    centiseconds = int(round((value - math.floor(value)) * 100))
    if centiseconds >= 100:
        centiseconds = 99
    return f"{hours}:{minutes:02d}:{whole:02d}.{centiseconds:02d}"


def escape_ass_text(value: str) -> str:
    return (
        value.replace("\\", "\\\\")
        .replace("{", "\\{")
        .replace("}", "\\}")
        .replace("\r\n", "\\N")
        .replace("\n", "\\N")
    )
