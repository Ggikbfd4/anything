"""Caption cues and settings shared by the processing API.

The browser preview and the burned-in MP4 must be driven by the same numbers.
This module is the server-side source of truth: it builds cues from Whisper
segments, normalizes the editor payload and hands it to the Capite renderer.

The caption styles are Capite's 27 templates (MIT licensed,
https://github.com/muneebkhan08/Capite). The old bespoke four-style renderer was
removed; every style now comes from Capite's original configuration, and the
ASS event engine lives in ``capite_render.py``.

This module deliberately has no FastAPI or model imports so it can be unit
tested on a small machine without Whisper/ONNX.
"""

from __future__ import annotations

import math
import re
from typing import Any, Iterable

from .capite_render import render_capite_ass
from .capite_styles import (
    CAPITE_STYLE_IDS,
    CAPTION_POSITION_DEFAULT,
    DEFAULT_CAPTION_STYLE,
    STYLES as CAPITE_STYLE_CONFIGS,
    get_style,
)
from .caption_model import (
    CAPTION_EDITOR_POSITION_MAX,
    CAPTION_EDITOR_POSITION_MIN,
    CAPTION_EDITOR_X_MAX,
    CAPTION_EDITOR_X_MIN,
    ass_color,
    ass_time,
    escape_ass_text,
    normalize_cue,
)

STYLE_NONE = "none"
CAPTION_STYLES: tuple[str, ...] = (STYLE_NONE, *CAPITE_STYLE_IDS)
DEFAULT_STYLE = DEFAULT_CAPTION_STYLE

# Fonts are copied from public/fonts into server/fonts and into the Docker image
# so libass never depends on fonts installed on the host. The Capite display
# fonts are bundled at several weights; the filename here is only the family's
# representative face, fontconfig picks the weight the ASS style asks for.
FONT_CHOICES: dict[str, tuple[str, str]] = {
    "noto-sans-arabic": ("Noto Sans Arabic", "NotoSansArabic.ttf"),
    "cairo": ("Cairo", "Cairo.ttf"),
    "roboto": ("Roboto", "Roboto.ttf"),
    "montserrat": ("Montserrat", "Montserrat-700.ttf"),
    "inter": ("Inter", "Inter-700.ttf"),
    "oswald": ("Oswald", "Oswald.ttf"),
    "bebas-neue": ("Bebas Neue", "BebasNeue-400.ttf"),
    "bangers": ("Bangers", "Bangers-400.ttf"),
    "plus-jakarta-sans": ("Plus Jakarta Sans", "PlusJakartaSans-700.ttf"),
    "syne": ("Syne", "Syne-700.ttf"),
    "playfair-display": ("Playfair Display", "PlayfairDisplay-700.ttf"),
    "orbitron": ("Orbitron", "Orbitron-700.ttf"),
    "cinzel": ("Cinzel", "Cinzel-700.ttf"),
    "jetbrains-mono": ("JetBrains Mono", "JetBrainsMono-700.ttf"),
    "poppins": ("Poppins", "Poppins-700.ttf"),
    "outfit": ("Outfit", "Outfit-700.ttf"),
    "permanent-marker": ("Permanent Marker", "PermanentMarker-400.ttf"),
}

_SENTENCE_END_RE = re.compile(r"[.!?؟。]$")


def _clamp(value: float, minimum: float, maximum: float) -> float:
    return min(maximum, max(minimum, value))


def _number(value: Any, fallback: float) -> float:
    try:
        parsed = float(value)
    except (TypeError, ValueError):
        return fallback
    return parsed if math.isfinite(parsed) else fallback


def _boolean(value: Any, fallback: bool) -> bool:
    if isinstance(value, bool):
        return value
    if isinstance(value, str):
        return value.strip().lower() in {"1", "true", "yes", "on"}
    if isinstance(value, (int, float)):
        return bool(value)
    return fallback


def _hex(value: Any, fallback: str) -> str:
    candidate = value.strip().lstrip("#") if isinstance(value, str) else ""
    if len(candidate) == 3 and all(ch in "0123456789abcdefABCDEF" for ch in candidate):
        candidate = "".join(ch * 2 for ch in candidate)
    if re.fullmatch(r"[0-9a-fA-F]{6}", candidate):
        return f"#{candidate.lower()}"
    safe = str(fallback).strip().lstrip("#")
    return f"#{safe.lower()}" if re.fullmatch(r"[0-9a-fA-F]{6}", safe) else "#ffffff"


def resolve_font(font_id: Any, font_family: Any = None) -> tuple[str, str]:
    """Returns (family, ttf file) for an editor font id or family name."""

    if isinstance(font_family, str) and font_family.strip():
        wanted = font_family.strip().lower()
        for family, filename in FONT_CHOICES.values():
            if family.lower() == wanted:
                return family, filename
    if isinstance(font_id, str):
        wanted = font_id.strip().lower()
        for key, (family, filename) in FONT_CHOICES.items():
            if key == wanted or family.lower() == wanted or filename.lower() == wanted:
                return family, filename
    return FONT_CHOICES["noto-sans-arabic"]


def font_id_for_family(family: str) -> str:
    for key, (name, _filename) in FONT_CHOICES.items():
        if name.lower() == family.strip().lower():
            return key
    return "montserrat"


def default_settings(style: str = DEFAULT_STYLE) -> dict[str, Any]:
    """The editor defaults for one Capite style, taken from its own config."""

    if style == STYLE_NONE:
        resolved = STYLE_NONE
    else:
        resolved = style if style in CAPITE_STYLE_IDS else DEFAULT_STYLE
    config = get_style(resolved) or get_style(DEFAULT_STYLE) or {}
    animation = str(config.get("animationType") or "highlight")
    bold = bool(config.get("bold"))
    position = CAPTION_POSITION_DEFAULT
    return {
        "style": resolved,
        "fontId": font_id_for_family(str(config.get("fontName") or "Montserrat")),
        "fontFamily": str(config.get("fontName") or "Montserrat"),
        "fontSize": int(config.get("fontSize") or 105),
        "fontWeight": 900 if bold else 400,
        "italic": bool(config.get("italic")),
        "uppercase": True,
        "letterSpacing": float(config.get("letterSpacing") or 0),
        "textAlign": "center",
        "color": str(config.get("primaryColor") or "#FFFFFF"),
        "highlightColor": str(config.get("highlightColor") or "#FFFFFF"),
        "outlineColor": str(config.get("outlineColor") or "#000000"),
        "backgroundColor": str(config.get("highlightColor") or "#000000"),
        "backgroundOpacity": 1.0 if animation == "box" else 0.0,
        "box": animation == "box",
        "outline": True,
        "outlineWidth": float(config.get("outlineSize") or 4),
        "shadow": float(config.get("shadowDepth") or 0),
        "animationSpeed": 1.0,
        "lineSpacing": 1.2,
        "maxWords": 5,
        "maxCharacters": 42,
        "marginX": 0.04,
        "marginY": 0.05,
        "x": 0.5,
        "y": 1.0 - position / 100.0,
        "captionPosition": position,
        "rtl": False,
        "language": "en",
        "textCasing": "default",
        "weightTransition": "none",
    }


_SIMPLE_DEFAULTS = default_settings(DEFAULT_STYLE)
_NUMERIC_KEYS = {
    "fontSize", "fontWeight", "letterSpacing", "outlineWidth", "shadow", "animationSpeed",
    "lineSpacing", "maxWords", "maxCharacters", "marginX", "marginY", "x", "y",
    "captionPosition", "backgroundOpacity",
}
_BOOLEAN_KEYS = {"italic", "uppercase", "box", "outline", "rtl"}
_COLOR_KEYS = {"color", "highlightColor", "outlineColor", "backgroundColor"}
_STRING_KEYS = {"textAlign", "textCasing", "weightTransition", "language"}


def normalize_settings(
    style: str | None,
    incoming: dict[str, Any] | None,
    play_res_x: int = 1080,
    play_res_y: int = 1920,
) -> dict[str, Any]:
    """Clamps one editor payload into the values the Capite renderer consumes."""

    source = incoming if isinstance(incoming, dict) else {}
    requested = style if isinstance(style, str) and style in CAPTION_STYLES else None
    if requested is None:
        candidate = source.get("style")
        requested = candidate if isinstance(candidate, str) and candidate in CAPTION_STYLES else DEFAULT_STYLE

    settings = default_settings(requested)
    defaults = dict(settings)

    for key in _NUMERIC_KEYS:
        if key in source and source[key] is not None:
            settings[key] = _number(source[key], defaults[key])
    for key in _BOOLEAN_KEYS:
        if key in source:
            settings[key] = _boolean(source[key], defaults[key])
    for key in _COLOR_KEYS:
        if key in source:
            settings[key] = _hex(source[key], defaults[key])
    for key in _STRING_KEYS:
        value = source.get(key)
        if isinstance(value, str) and value.strip():
            settings[key] = value.strip().lower() if key != "language" else value.strip()

    family, _filename = resolve_font(source.get("fontId", settings.get("fontId")), source.get("fontFamily"))
    settings["fontFamily"] = family
    settings["fontId"] = font_id_for_family(family)
    settings["fontSize"] = int(round(_clamp(settings["fontSize"], 12, 240)))
    settings["fontWeight"] = int(round(_clamp(settings["fontWeight"], 100, 900)))
    settings["letterSpacing"] = _clamp(settings["letterSpacing"], -5, 20)
    settings["outlineWidth"] = _clamp(settings["outlineWidth"], 0, 20)
    settings["shadow"] = _clamp(settings["shadow"], 0, 20)
    settings["animationSpeed"] = _clamp(settings["animationSpeed"], 0.25, 3.0)
    settings["lineSpacing"] = _clamp(settings["lineSpacing"], 1.0, 3.0)
    settings["maxWords"] = int(round(_clamp(settings["maxWords"], 1, 12)))
    settings["maxCharacters"] = int(round(_clamp(settings["maxCharacters"], 8, 160)))
    settings["marginX"] = _clamp(settings["marginX"], 0.0, 0.4)
    settings["marginY"] = _clamp(settings["marginY"], 0.0, 0.4)
    settings["x"] = _clamp(settings["x"], CAPTION_EDITOR_X_MIN, CAPTION_EDITOR_X_MAX)
    settings["backgroundOpacity"] = _clamp(settings["backgroundOpacity"], 0.0, 1.0)
    if settings["textAlign"] not in {"left", "center", "right"}:
        settings["textAlign"] = "center"
    if settings["textCasing"] not in {"default", "uppercase", "title", "original", "as-spoken", "as_spoken"}:
        settings["textCasing"] = "default"
    if settings["weightTransition"] not in {"none", "light-to-bold", "bold-to-light"}:
        settings["weightTransition"] = "none"

    # Capite positions captions as a percentage from the bottom. Keep the legacy
    # x/y anchor in sync so the editor's drag handle and the renderer agree.
    if "captionPosition" in source and source.get("captionPosition") is not None:
        position = _number(source.get("captionPosition"), CAPTION_POSITION_DEFAULT)
    else:
        position = (1.0 - _clamp(settings["y"], 0.04, 0.96)) * 100.0
    position = _clamp(position, CAPTION_EDITOR_POSITION_MIN, CAPTION_EDITOR_POSITION_MAX)
    settings["captionPosition"] = int(round(position))
    settings["y"] = 1.0 - settings["captionPosition"] / 100.0
    settings["style"] = requested
    settings["playResX"] = max(320, int(play_res_x or 1080))
    settings["playResY"] = max(240, int(play_res_y or 1920))
    return settings


def build_cues(
    segments: Iterable[dict[str, Any]],
    max_words: int = 5,
    max_characters: int = 42,
) -> list[dict[str, Any]]:
    """Builds caption cues from Whisper segments, preserving real word times."""

    segment_list = [segment for segment in segments if isinstance(segment, dict)]
    forced = any(segment.get("words") for segment in segment_list)
    words: list[dict[str, Any]] = []

    def valid_word(word: dict[str, Any]) -> dict[str, Any] | None:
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
        return {"text": text, "start": start, "end": end}

    for segment in segment_list:
        segment_words = segment.get("words") or []
        if forced and segment_words:
            for word in segment_words:
                valid = valid_word(word)
                if valid:
                    words.append(valid)
            continue

        try:
            start = float(segment.get("start"))
            end = float(segment.get("end"))
        except (TypeError, ValueError):
            continue
        if not math.isfinite(start) or not math.isfinite(end) or end <= start:
            continue
        text = str(segment.get("text", "")).strip()
        if not text:
            continue
        tokens = text.split()
        if forced:
            # Mixed results: a segment may lack word timings. Keep its text with
            # segment timing instead of dropping it silently.
            words.append({"text": text, "start": start, "end": end})
            continue
        weights = [max(1, len(token)) for token in tokens]
        total_weight = sum(weights)
        duration = end - start
        elapsed = 0
        for index, token in enumerate(tokens):
            word_start = start + duration * elapsed / total_weight
            elapsed += weights[index]
            word_end = end if index == len(tokens) - 1 else start + duration * elapsed / total_weight
            if word_end > word_start:
                words.append({"text": token, "start": word_start, "end": word_end})

    words.sort(key=lambda item: item["start"])
    cues: list[dict[str, Any]] = []
    current: list[dict[str, Any]] = []

    def flush() -> None:
        nonlocal current
        if not current:
            return
        cues.append(normalize_cue({
            "start": current[0]["start"],
            "end": current[-1]["end"],
            "text": " ".join(word["text"] for word in current),
            "words": list(current),
            "timingSource": "forced" if forced else "estimated",
        }))
        current = []

    for word in words:
        next_text = " ".join([item["text"] for item in current] + [word["text"]])
        if current and (len(current) >= max_words or len(next_text) > max_characters):
            flush()
        current.append(word)
        if _SENTENCE_END_RE.search(word["text"]):
            flush()
    flush()
    return cues


def localize_cues(cues: Iterable[dict[str, Any]], start: float, end: float) -> list[dict[str, Any]]:
    """Keeps cues overlapping a clip and rebases their timestamps to clip-local."""

    result: list[dict[str, Any]] = []
    for cue in cues:
        try:
            cue_start = float(cue.get("start"))
            cue_end = float(cue.get("end"))
        except (TypeError, ValueError):
            continue
        if cue_end <= start or cue_start >= end:
            continue
        clip_start = max(cue_start, start)
        clip_end = min(cue_end, end)
        if clip_end <= clip_start:
            continue
        words = []
        for word in cue.get("words", []) or []:
            valid = normalize_cue({"start": clip_start, "end": clip_end, "words": [word]})["words"]
            if not valid:
                continue
            item = valid[0]
            word_start = max(item["start"], clip_start)
            word_end = min(item["end"], clip_end)
            if word_end <= word_start:
                continue
            words.append({
                **item,
                "start": word_start - start,
                "end": word_end - start,
            })
        localized = normalize_cue({
            "start": clip_start - start,
            "end": clip_end - start,
            "text": str(cue.get("text", "")).strip(),
            "words": words,
            "timingSource": cue.get("timingSource"),
        })
        if localized["end"] > localized["start"]:
            result.append(localized)
    return result


def captions_to_ass(
    cues: Iterable[dict[str, Any]],
    settings: dict[str, Any],
    duration: float,
    play_res_x: int,
    play_res_y: int,
) -> str | None:
    """Builds the ASS track burned into the Reel. Returns None for style None."""

    normalized = normalize_settings(
        str(settings.get("style", DEFAULT_STYLE)),
        settings,
        play_res_x,
        play_res_y,
    )
    if normalized["style"] == STYLE_NONE:
        return None
    cue_list = [normalize_cue(cue) for cue in cues if isinstance(cue, dict)]
    if not cue_list:
        return None
    return render_capite_ass(cue_list, normalized, duration, play_res_x, play_res_y)


__all__ = [
    "CAPTION_STYLES",
    "CAPITE_STYLE_CONFIGS",
    "DEFAULT_STYLE",
    "FONT_CHOICES",
    "STYLE_NONE",
    "ass_color",
    "ass_time",
    "build_cues",
    "captions_to_ass",
    "default_settings",
    "escape_ass_text",
    "localize_cues",
    "normalize_cue",
    "normalize_settings",
    "resolve_font",
]
