"""Capite caption style catalogue, shared with the renderer.

The data comes from Capite's own ``caption-styles.config.json`` (MIT licensed,
https://github.com/muneebkhan08/Capite). Keeping the original file instead of
re-typing the styles means the 27 templates keep their exact fonts, colours,
outline sizes, animation engines and descriptions.

Only the loading and small lookup helpers live here so the ASS renderer and the
API can import them without pulling in FastAPI or any model dependency.
"""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

CONFIG_PATH = Path(__file__).parent / "capite-styles.config.json"


def _load_config() -> dict[str, Any]:
    try:
        return json.loads(CONFIG_PATH.read_text(encoding="utf-8"))
    except (OSError, ValueError):  # pragma: no cover - broken deployment
        return {"styles": {}, "outputFormats": {}}


_CONFIG = _load_config()
STYLES: dict[str, dict[str, Any]] = dict(_CONFIG.get("styles") or {})
# The catalogue order is the order Capite's frontend uses. JSON preserves it.
CAPITE_STYLE_IDS: tuple[str, ...] = tuple(STYLES.keys())
DEFAULT_CAPTION_STYLE = "hormozi"
OUTPUT_FORMATS: dict[str, dict[str, Any]] = dict(_CONFIG.get("outputFormats") or {})
CAPTION_POSITION_MIN = int((_CONFIG.get("captionPosition") or {}).get("min", 5))
CAPTION_POSITION_MAX = int((_CONFIG.get("captionPosition") or {}).get("max", 50))
CAPTION_POSITION_DEFAULT = int((_CONFIG.get("captionPosition") or {}).get("default", 10))


def get_style(style_id: str | None) -> dict[str, Any] | None:
    """Returns one Capite style or None for an unknown/none id."""

    if not isinstance(style_id, str):
        return None
    return STYLES.get(style_id)


def is_capite_style(style_id: str | None) -> bool:
    return get_style(style_id) is not None


def style_label(style_id: str) -> str:
    style = get_style(style_id)
    return str(style.get("name")) if style else style_id
