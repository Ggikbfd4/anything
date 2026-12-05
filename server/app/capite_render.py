"""Capite's word-by-word ASS renderer, ported to the ClipAnything API.

This is a faithful port of Capite's ``subtitles.generate_ass`` (MIT licensed,
https://github.com/muneebkhan08/Capite). The event shape is the same: one ASS
event per word, the full line visible in every event, the spoken word carrying
the style's own animation tags. Keeping the original grouping, tag sequences,
colours and margins is what makes the burned-in MP4 look like Capite instead of
an approximation.

The only adaptations are:
* input comes from ClipAnything's normalized caption cues instead of a Whisper
  transcript (the words and their timestamps are the same data);
* a cue without words gets character-weighted fallback timing, which is
  explicitly an estimate and never labelled as alignment;
* Arabic and other non-Latin scripts use the bundled Noto Sans Arabic fallback,
  because this deployment cannot rely on system fonts.
"""

from __future__ import annotations

import math
import re
from typing import Any, Iterable

from .capite_styles import CAPTION_POSITION_DEFAULT, get_style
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

# ---------------------------------------------------------------------------
# Script registry (same values and language lists as Capite's subtitle_utils)
# ---------------------------------------------------------------------------

_SCRIPT_REGISTRY: dict[str, dict[str, Any]] = {
    "latin": {
        "languages": {
            "en", "es", "fr", "de", "pt", "it", "nl", "pl", "ro", "sv", "no", "da",
            "fi", "cs", "sk", "hu", "hr", "sl", "et", "lv", "lt", "id", "ms", "vi",
            "tl", "sw", "tr", "az", "uz",
        },
        "char_width_ratio": 0.55,
        "font_scale": 1.0,
        "rtl": False,
    },
    "cyrillic": {
        "languages": {"ru", "uk", "bg", "sr", "mk", "be", "kk", "ky", "mn", "tg"},
        "char_width_ratio": 0.85,
        "font_scale": 0.50,
        "rtl": False,
    },
    "cjk": {
        "languages": {"zh", "ja", "ko"},
        "char_width_ratio": 1.05,
        "font_scale": 0.65,
        "rtl": False,
    },
    "arabic": {
        "languages": {"ar", "ur", "fa"},
        "char_width_ratio": 0.58,
        "font_scale": 0.50,
        "rtl": True,
    },
    "devanagari": {
        "languages": {"hi", "mr", "ne", "sa"},
        "char_width_ratio": 0.70,
        "font_scale": 0.50,
        "rtl": False,
    },
    "thai": {
        "languages": {"th"},
        "char_width_ratio": 0.62,
        "font_scale": 0.50,
        "rtl": False,
    },
    "hebrew": {
        "languages": {"he", "yi"},
        "char_width_ratio": 0.58,
        "font_scale": 0.50,
        "rtl": True,
    },
}
_DEFAULT_SCRIPT = {"char_width_ratio": 0.70, "font_scale": 0.50, "rtl": False}
_TARGET_LINE_WIDTH_PX = 850
_ARABIC_RE = re.compile(r"[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF\uFB50-\uFDFF\uFE70-\uFEFF]")


def script_for_language(language: str | None, text: str = "") -> tuple[str, dict[str, Any]]:
    """Returns the script name and metrics for a language (or the text itself)."""

    language = (language or "").strip().lower()
    if language in {"auto", ""}:
        language = "ar" if _ARABIC_RE.search(text) else "en"
    for name, config in _SCRIPT_REGISTRY.items():
        if language in config["languages"]:
            return name, config
    if _ARABIC_RE.search(text):
        return "arabic", _SCRIPT_REGISTRY["arabic"]
    return "unknown", _DEFAULT_SCRIPT


def is_latin_language(language: str | None, text: str = "") -> bool:
    return script_for_language(language, text)[0] == "latin"


def is_rtl_language(language: str | None, text: str = "") -> bool:
    return bool(script_for_language(language, text)[1]["rtl"])


def subtitle_layout(language: str | None, font_size: int, text: str = "") -> tuple[int, float]:
    """Capite's max characters per line and the script font scale."""

    _, config = script_for_language(language, text)
    effective_size = max(1.0, float(font_size) * float(config["font_scale"]))
    average_char = effective_size * float(config["char_width_ratio"])
    return max(5, int(_TARGET_LINE_WIDTH_PX / average_char)), float(config["font_scale"])


_EMOJI_RE = re.compile(
    "["
    "\U0001F600-\U0001F64F"
    "\U0001F300-\U0001F5FF"
    "\U0001F680-\U0001F6FF"
    "\U0001F1E0-\U0001F1FF"
    "\U00002500-\U00002BEF"
    "\U00002702-\U000027B0"
    "\U000024C2-\U0001F251"
    "\U0001f926-\U0001f937"
    "\U00010000-\U0010ffff"
    "]+",
    flags=re.UNICODE,
)


def strip_emojis(text: str) -> str:
    return _EMOJI_RE.sub("", text).strip()


def _clamp(value: float, minimum: float, maximum: float) -> float:
    return min(maximum, max(minimum, value))


def _number(value: Any, fallback: float) -> float:
    try:
        parsed = float(value)
    except (TypeError, ValueError):
        return fallback
    return parsed if math.isfinite(parsed) else fallback


def _caption_position(settings: dict[str, Any]) -> int:
    """Percent from the bottom, the vertical half of the caption anchor."""

    if settings.get("captionPosition") is not None:
        value = _number(settings.get("captionPosition"), CAPTION_POSITION_DEFAULT)
    else:
        # Legacy state stored a 0..1 anchor. Convert it instead of ignoring it.
        value = (1.0 - _number(settings.get("y"), 1 - CAPTION_POSITION_DEFAULT / 100.0)) * 100.0
    return int(round(_clamp(value, CAPTION_EDITOR_POSITION_MIN, CAPTION_EDITOR_POSITION_MAX)))


def _caption_x(settings: dict[str, Any]) -> float:
    """Horizontal anchor as a 0..1 fraction of the frame width."""

    return _clamp(_number(settings.get("x"), 0.5), CAPTION_EDITOR_X_MIN, CAPTION_EDITOR_X_MAX)


def _flatten_words(cues: Iterable[dict[str, Any]], duration: float) -> list[dict[str, Any]]:
    """Word list in clip-local seconds, matching Capite's flattened word stream."""

    words: list[dict[str, Any]] = []
    for cue in cues:
        if not isinstance(cue, dict):
            continue
        normalized = normalize_cue(cue)
        cue_words = normalized.get("words") or []
        if not cue_words:
            # A hand-edited cue may have text but no words. Distribute its text
            # by character weight; this is an estimate, not forced alignment.
            tokens = str(normalized.get("text") or "").split()
            if not tokens:
                continue
            span = max(0.02, float(normalized["end"]) - float(normalized["start"]))
            weights = [max(1, len(token)) for token in tokens]
            total = sum(weights)
            elapsed = 0.0
            for token, weight in zip(tokens, weights):
                start = float(normalized["start"]) + span * elapsed / total
                elapsed += weight
                end = float(normalized["start"]) + span * elapsed / total
                cue_words.append({"text": token, "start": start, "end": end})
        for word in cue_words:
            text = strip_emojis(str(word.get("text", "")).strip())
            start = _number(word.get("start"), -1)
            end = _number(word.get("end"), -1)
            if not text or start < 0 or end <= start:
                continue
            if end <= 0 or start >= duration:
                continue
            words.append({
                "word": text,
                "start": max(0.0, start),
                "end": min(duration, end),
            })
    words.sort(key=lambda item: (item["start"], item["end"]))
    return [word for word in words if word["end"] > word["start"]]


def _group_words(
    words: list[dict[str, Any]], max_chars_per_line: int, max_lines: int = 2,
) -> list[tuple[float, float, list[tuple[str, float, float, int]]]]:
    """Capite's character-based grouping with multi-line support."""

    groups: list[tuple[float, float, list[tuple[str, float, float, int]]]] = []
    current_lines: list[list[tuple[str, float, float]]] = [[]]
    current_line_chars: list[int] = [0]
    current_start: float | None = None
    current_end: float | None = None

    for seg in words:
        word, start, end = seg["word"], seg["start"], seg["end"]
        if not word:
            continue
        if end <= 0:
            continue
        word_length = len(word)

        if not any(current_lines):
            current_start = start
            current_end = end
            current_lines = [[(word, start, end)]]
            current_line_chars = [word_length]
            continue

        line_index = len(current_lines) - 1
        line = current_lines[line_index]
        chars = current_line_chars[line_index]
        chars_with_word = chars + (1 if line else 0) + word_length

        if chars_with_word <= max_chars_per_line:
            line.append((word, start, end))
            current_line_chars[line_index] = chars_with_word
            current_end = end
        elif line_index + 1 < max_lines:
            current_lines.append([(word, start, end)])
            current_line_chars.append(word_length)
            current_end = end
        else:
            flattened: list[tuple[str, float, float, int]] = []
            for line_number, line_words in enumerate(current_lines):
                for word_tuple in line_words:
                    flattened.append(word_tuple + (line_number,))
            groups.append((float(current_start or 0), float(current_end or 0), flattened))
            current_start = start
            current_end = end
            current_lines = [[(word, start, end)]]
            current_line_chars = [word_length]

    if any(current_lines):
        flattened = []
        for line_number, line_words in enumerate(current_lines):
            for word_tuple in line_words:
                flattened.append(word_tuple + (line_number,))
        groups.append((float(current_start or 0), float(current_end or 0), flattened))
    return groups


def _pick_font(style: dict[str, Any], settings: dict[str, Any], language: str | None, sample: str) -> str:
    custom = settings.get("fontFamily")
    latin = is_latin_language(language, sample)
    if isinstance(custom, str) and custom.strip():
        family = custom.strip()
        # A display Latin face has no Arabic glyphs; the bundled Arabic font is
        # the only guaranteed fallback on a fresh Windows/Docker host.
        if not latin and family.lower() not in {"noto sans arabic", "cairo"}:
            return "Noto Sans Arabic"
        return family
    if latin:
        return str(style.get("fontName") or "Montserrat")
    return "Noto Sans Arabic"


def _casing(word: str, text_casing: str | None) -> str:
    casing = (text_casing or "default").lower()
    if casing == "title":
        return word.capitalize()
    if casing in {"original", "as-spoken", "as_spoken"}:
        return word
    return word.upper()


def render_capite_ass(
    cues: Iterable[dict[str, Any]],
    settings: dict[str, Any],
    duration: float,
    play_res_x: int,
    play_res_y: int,
) -> str | None:
    """Builds the ASS track for one Capite style. Returns None without words."""

    style = get_style(str(settings.get("style") or ""))
    if style is None:
        return None

    words = _flatten_words(cues, max(0.1, duration))
    if not words:
        return None

    sample = " ".join(word["word"] for word in words[:40])
    language = settings.get("language")
    if not isinstance(language, str) or language in {"", "auto"}:
        language = "ar" if _ARABIC_RE.search(sample) else "en"

    play_res_x = max(320, int(play_res_x or 1080))
    play_res_y = max(240, int(play_res_y or 1920))
    dimension_scale = max(play_res_y / 1920, 0.35)
    max_chars, font_scale = subtitle_layout(language, int(style.get("fontSize") or 105), sample)

    # ---- style values with editor overrides --------------------------------
    primary = str(settings.get("color") or style.get("primaryColor") or "#FFFFFF")
    highlight = str(settings.get("highlightColor") or style.get("highlightColor") or "#FFFFFF")
    outline = str(settings.get("outlineColor") or style.get("outlineColor") or "#000000")
    outline_enabled = bool(settings.get("outline", True))
    font_size = _clamp(_number(settings.get("fontSize"), float(style.get("fontSize") or 105)), 12, 240)
    font_weight = int(_clamp(_number(settings.get("fontWeight"), 900 if style.get("bold") else 400), 100, 900))
    italic = bool(settings.get("italic", style.get("italic", False)))
    letter_spacing = _clamp(
        _number(settings.get("letterSpacing"), float(style.get("letterSpacing") or 0)), -5, 20,
    )
    outline_size = _clamp(
        _number(settings.get("outlineWidth"), float(style.get("outlineSize") or 4)), 0, 20,
    )
    shadow_depth = _clamp(_number(settings.get("shadow"), float(style.get("shadowDepth") or 0)), 0, 20)
    position = _caption_position(settings)

    animation = str(style.get("animationType") or "highlight")
    box_disabled = False
    box_color = highlight
    background = settings.get("backgroundColor")
    box_enabled = bool(settings.get("box", animation == "box"))
    if animation == "box" and not box_enabled:
        box_disabled = True
        animation = "pop"
    elif animation != "box" and settings.get("box") and isinstance(background, str):
        # An explicit box on a non-box style turns it into Capite's box engine.
        animation = "box"
        box_color = background
    elif animation == "box":
        box_color = str(background or highlight)

    font = _pick_font(style, settings, language, sample)
    font_size = font_size * font_scale * dimension_scale
    text_casing = settings.get("textCasing")
    if text_casing is None:
        text_casing = "default" if settings.get("uppercase", True) else "original"
    weight_transition = str(settings.get("weightTransition") or "none")

    # ---- ASS header and style ----------------------------------------------
    primary_ass = ass_color(primary)
    highlight_ass = ass_color(highlight)
    # ASS's default secondary colour is red; Capite leaves it untouched, so a
    # karaoke wipe keeps the same colours as the original renderer.
    secondary_ass = "&H000000FF"
    lines = [
        "[Script Info]",
        "Title: ClipAnything Captions (Capite)",
        "ScriptType: v4.00+",
        "WrapStyle: 3",
        "ScaledBorderAndShadow: yes",
        f"PlayResX: {play_res_x}",
        f"PlayResY: {play_res_y}",
        "",
        "[V4+ Styles]",
        "Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, "
        "Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, "
        "Shadow, Alignment, MarginL, MarginR, MarginV, Encoding",
    ]

    alignment = 2  # bottom center, Capite's only alignment
    margin_lr = int(40 * dimension_scale)
    margin_v = int(play_res_y * position / 100)

    def parse_alpha(color: Any, alpha: int) -> str:
        return ass_color(str(color), max(0, min(255, int(alpha))))

    if animation == "box" and not box_disabled:
        border_style = 3
        outline_width = round(max(outline_size, 8.0) * font_scale * dimension_scale, 1)
        outline_ass = ass_color(outline, 255)  # inactive words have no box
        back_ass = ass_color("#000000", 255)
        shadow = 0
    else:
        border_style = 1
        if not outline_enabled:
            outline_width = 0
            outline_ass = ass_color("#000000", 255)
            shadow = 0
            back_ass = ass_color("#000000", 255)
        else:
            outline_width = round(outline_size * font_scale * dimension_scale, 1)
            outline_ass = ass_color(outline)
            shadow = round(shadow_depth * font_scale * dimension_scale, 1)
            back_ass = parse_alpha(style.get("shadowColor") or "#000000", int(style.get("shadowAlpha") or 0))

    bold_flag = -1 if font_weight >= 600 else 0
    lines.append(
        f"Style: Default,{font},{font_size:.1f},{primary_ass},{secondary_ass},{outline_ass},{back_ass},"
        f"{bold_flag},{1 if italic else 0},0,0,100,100,0.5,0,{border_style},{outline_width},{shadow},"
        f"{alignment},{margin_lr},{margin_lr},{margin_v},1"
    )
    lines.extend([
        "",
        "[Events]",
        "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text",
    ])

    pos_x = int(round(play_res_x * _caption_x(settings)))
    pos_y = play_res_y - int(play_res_y * position / 100)
    pos_tag = f"\\pos({pos_x},{pos_y})"

    active_weight_tag = ""
    inactive_weight_tag = ""
    if weight_transition == "light-to-bold":
        active_weight_tag = "\\b900"
        inactive_weight_tag = "\\b300"
    elif weight_transition == "bold-to-light":
        active_weight_tag = "\\b300"
        inactive_weight_tag = "\\b900"

    for _group_start, group_end, word_list in _group_words(words, max_chars):
        for index, (word, word_start, _word_end, _line) in enumerate(word_list):
            event_end = word_list[index + 1][1] if index < len(word_list) - 1 else group_end
            text_parts: list[str] = []
            previous_line = None

            for word_index, (current, current_start, current_end, line_number) in enumerate(word_list):
                if previous_line is not None and line_number != previous_line:
                    text_parts.append("\\N")

                display = escape_ass_text(_casing(current, text_casing))

                if word_index == index:
                    word_color = highlight_ass
                    if animation == "box" and not box_disabled:
                        pop_pct = 106 if font_scale >= 1.0 else 103
                        text_parts.append(
                            f"{{\\3a&H00&\\3c{ass_color(box_color)}\\1c{primary_ass}"
                            f"\\t(0,40,\\fscx{pop_pct}\\fscy{pop_pct})"
                            f"\\t(40,90,\\fscx100\\fscy100)"
                            f"{active_weight_tag}}}{display}{{\\r}}"
                        )
                    elif animation == "karaoke":
                        if is_rtl_language(language, sample):
                            text_parts.append(
                                f"{{\\c{word_color}{active_weight_tag}}}{display}{{\\r}}"
                            )
                        else:
                            duration_cs = int((current_end - current_start) * 100) if current_end > current_start else 30
                            text_parts.append(
                                f"{{\\kf{duration_cs}\\c{word_color}{active_weight_tag}}}{display}{{\\r}}"
                            )
                    elif animation == "scale":
                        text_parts.append(
                            f"{{\\fscx110\\fscy110{active_weight_tag}\\c{word_color}}}{display}{{\\r}}"
                        )
                    elif animation == "bounce":
                        bounce_pct = 120 if font_scale >= 1.0 else 112
                        text_parts.append(
                            f"{{\\t(0,50,\\fscx{bounce_pct}\\fscy{bounce_pct})"
                            f"\\t(50,100,\\fscx100\\fscy100)"
                            f"{active_weight_tag}\\c{word_color}}}{display}{{\\r}}"
                        )
                    elif animation == "pop":
                        pop_pct = 115 if font_scale >= 1.0 else 108
                        text_parts.append(
                            f"{{\\t(0,40,\\fscx{pop_pct}\\fscy{pop_pct})"
                            f"\\t(40,90,\\fscx100\\fscy100)"
                            f"{active_weight_tag}\\c{word_color}}}{display}{{\\r}}"
                        )
                    elif animation == "glow":
                        text_parts.append(
                            f"{{\\blur4{active_weight_tag}\\c{word_color}}}{display}{{\\r}}"
                        )
                    else:
                        text_parts.append(
                            f"{{{active_weight_tag}\\c{word_color}}}{display}{{\\r}}"
                        )
                else:
                    if inactive_weight_tag:
                        text_parts.append(f"{{{inactive_weight_tag}}}{display}{{\\r}}")
                    else:
                        text_parts.append(display)
                previous_line = line_number

            if int(style.get("wordSpacing") or 100) != 100:
                space = f"{{\\fscx{int(style.get('wordSpacing') or 100)}}} {{\\fscx100}}"
                text = space.join(text_parts)
            else:
                text = " ".join(text_parts)

            if letter_spacing != 0:
                text = f"{{\\fsp{letter_spacing:g}}}{text}"

            text = f"{{{pos_tag}}}{text}"
            event_end = max(word_start + 0.01, event_end - 0.01)
            lines.append(
                f"Dialogue: 0,{ass_time(word_start)},{ass_time(event_end)},Default,,0,0,0,,{text}"
            )

    return "\n".join(lines) + "\n"
