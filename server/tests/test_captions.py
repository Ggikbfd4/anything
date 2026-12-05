"""Unit tests for the caption model shared by the preview and libass rendering.

Run from the server folder:
    python -m unittest discover -s tests
"""

import unittest

from app.capite_styles import CAPITE_STYLE_IDS, STYLES
from app.captions import (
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


class StyleCatalogueTests(unittest.TestCase):
    def test_all_capite_styles_are_available(self):
        self.assertEqual(len(CAPITE_STYLE_IDS), 27)
        self.assertEqual(CAPTION_STYLES[0], STYLE_NONE)
        self.assertEqual(len(CAPTION_STYLES), 28)
        for style_id in CAPITE_STYLE_IDS:
            self.assertIn(style_id, STYLES)
            self.assertTrue(STYLES[style_id]["fontName"])
            self.assertTrue(STYLES[style_id]["animationType"])

    def test_default_is_a_capite_style(self):
        self.assertIn(DEFAULT_STYLE, CAPITE_STYLE_IDS)
        self.assertEqual(default_settings()["style"], DEFAULT_STYLE)


class SettingsTests(unittest.TestCase):
    def test_defaults_are_complete_and_style_specific(self):
        settings = default_settings("hormozi")
        self.assertEqual(settings["style"], "hormozi")
        self.assertEqual(settings["color"], "#FFFFFF")
        self.assertEqual(settings["highlightColor"], "#00FFFF")
        self.assertEqual(settings["captionPosition"], 10)
        self.assertIn("fontSize", settings)

    def test_normalize_clamps_numbers_and_rejects_bad_colors(self):
        settings = normalize_settings(
            "hormozi",
            {
                "fontSize": 9999,
                "fontWeight": 12,
                "x": -3,
                "y": 5,
                "backgroundOpacity": 9,
                "color": "not-a-color",
                "outlineWidth": 99,
                "captionPosition": 99,
            },
            1080,
            1920,
        )
        self.assertEqual(settings["fontSize"], 240)
        self.assertEqual(settings["fontWeight"], 100)
        self.assertEqual(settings["x"], 0.1)
        self.assertEqual(settings["captionPosition"], 90)
        self.assertAlmostEqual(settings["y"], 0.1)
        self.assertEqual(settings["backgroundOpacity"], 1.0)
        self.assertEqual(settings["outlineWidth"], 20)
        self.assertEqual(settings["color"], "#ffffff")
        self.assertEqual(settings["playResX"], 1080)
        self.assertEqual(settings["playResY"], 1920)

    def test_font_family_resolves_to_a_bundled_file(self):
        settings = normalize_settings("hormozi", {"fontId": "cairo"})
        self.assertEqual(settings["fontFamily"], "Cairo")
        self.assertEqual(settings["fontId"], "cairo")

    def test_unknown_style_falls_back_instead_of_crashing(self):
        settings = normalize_settings("removed-style", {}, 1080, 1920)
        self.assertEqual(settings["style"], DEFAULT_STYLE)


class CueTests(unittest.TestCase):
    def test_build_cues_keeps_real_word_times_and_labels_forced(self):
        cues = build_cues([
            {
                "start": 0.0,
                "end": 2.0,
                "text": "hello brave world",
                "words": [
                    {"text": "hello", "start": 0.0, "end": 0.6, "confidence": 0.9},
                    {"text": "brave", "start": 0.7, "end": 1.2},
                    {"text": "world", "start": 1.3, "end": 2.0},
                ],
            }
        ], max_words=2, max_characters=80)
        self.assertEqual(len(cues), 2)
        self.assertEqual(cues[0]["timingSource"], "forced")
        self.assertEqual(cues[0]["words"][0]["start"], 0.0)
        self.assertEqual(cues[1]["words"][-1]["end"], 2.0)

    def test_build_cues_marks_distributed_segment_timing_as_estimated(self):
        cues = build_cues([{"start": 10.0, "end": 12.0, "text": "one two three"}], max_words=5)
        self.assertEqual(len(cues), 1)
        self.assertEqual(cues[0]["timingSource"], "estimated")
        self.assertAlmostEqual(cues[0]["start"], 10.0)
        self.assertAlmostEqual(cues[0]["end"], 12.0)
        self.assertEqual([word["text"] for word in cues[0]["words"]], ["one", "two", "three"])

    def test_normalize_cue_repairs_overlaps_and_invalid_words(self):
        cue = normalize_cue({
            "start": 1,
            "end": 4,
            "text": "a b c",
            "words": [
                {"text": "a", "start": 0.4, "end": 1.4},
                {"text": "bad", "start": 2, "end": 2},
                {"text": "b", "start": 1.2, "end": 3.5},
                {"text": "c", "start": 9, "end": 10},
            ],
        })
        self.assertEqual([word["text"] for word in cue["words"]], ["a", "b", "c"])
        for index, word in enumerate(cue["words"]):
            self.assertGreaterEqual(word["start"], cue["start"])
            self.assertLessEqual(word["end"], cue["end"])
            if index:
                self.assertGreaterEqual(word["start"], cue["words"][index - 1]["end"] - 1e-9)

    def test_localize_cues_rebases_to_clip_time_and_drops_outside_cues(self):
        cues = [
            {"start": 5.0, "end": 9.0, "text": "inside", "words": [
                {"text": "inside", "start": 5.0, "end": 9.0},
            ]},
            {"start": 20.0, "end": 22.0, "text": "outside", "words": []},
        ]
        localized = localize_cues(cues, 6.0, 8.0)
        self.assertEqual(len(localized), 1)
        self.assertAlmostEqual(localized[0]["start"], 0.0)
        self.assertAlmostEqual(localized[0]["end"], 2.0)
        self.assertAlmostEqual(localized[0]["words"][0]["start"], 0.0)
        self.assertAlmostEqual(localized[0]["words"][0]["end"], 2.0)


def _sample_cues():
    return build_cues([{
        "start": 0,
        "end": 1.4,
        "text": "hello world",
        "words": [
            {"text": "hello", "start": 0.0, "end": 0.6},
            {"text": "world", "start": 0.7, "end": 1.4},
        ],
    }])


class AssTests(unittest.TestCase):
    def test_none_style_produces_no_track(self):
        cues = _sample_cues()
        self.assertIsNone(captions_to_ass(cues, default_settings(STYLE_NONE), 2, 1080, 1920))

    def test_every_capite_style_renders_events(self):
        cues = _sample_cues()
        for style_id in CAPITE_STYLE_IDS:
            with self.subTest(style=style_id):
                ass = captions_to_ass(cues, default_settings(style_id), 2, 1080, 1920)
                self.assertIsNotNone(ass)
                self.assertIn("PlayResX: 1080", ass)
                self.assertIn("PlayResY: 1920", ass)
                self.assertGreaterEqual(ass.count("Dialogue:"), 2)

    def test_highlight_style_writes_one_event_per_word_with_real_transitions(self):
        ass = captions_to_ass(_sample_cues(), default_settings("hormozi"), 2, 1080, 1920)
        self.assertIsNotNone(ass)
        self.assertEqual(ass.count("Dialogue:"), 2)
        self.assertIn(r"\pos(540,1728)", ass)
        self.assertIn("HELLO", ass)
        self.assertIn("WORLD", ass)
        self.assertIn(r"\c&H00FFFF00", ass)

    def test_position_is_percentage_from_bottom(self):
        settings = default_settings("hormozi")
        settings["captionPosition"] = 25
        ass = captions_to_ass(_sample_cues(), settings, 2, 1080, 1920)
        self.assertIn(r"\pos(540,1440)", ass)

    def test_horizontal_anchor_moves_the_caption_position(self):
        settings = default_settings("hormozi")
        settings["x"] = 0.25
        ass = captions_to_ass(_sample_cues(), settings, 2, 1080, 1920)
        self.assertIn(r"\pos(270,1728)", ass)
        settings["x"] = 0.85
        ass = captions_to_ass(_sample_cues(), settings, 2, 1080, 1920)
        self.assertIn(r"\pos(918,1728)", ass)

    def test_box_style_draws_a_background_border(self):
        ass = captions_to_ass(_sample_cues(), default_settings("crimson-pop"), 2, 1080, 1920)
        self.assertIn("Style: Default,", ass)
        style_line = next(line for line in ass.splitlines() if line.startswith("Style: Default,"))
        fields = style_line.split(",")
        self.assertEqual(fields[15], "3")  # BorderStyle
        self.assertIn(r"\3c&H00481DE1", ass)  # crimson box colour

    def test_karaoke_uses_kf_tags(self):
        ass = captions_to_ass(_sample_cues(), default_settings("karaoke"), 2, 1080, 1920)
        self.assertIn(r"\kf", ass)

    def test_arabic_text_is_preserved_and_ass_braces_are_escaped(self):
        cues = normalize_cue({
            "start": 0,
            "end": 2,
            "text": "{world}",
            "words": [{"text": "{world}", "start": 0.2, "end": 1.0}],
        })
        ass = captions_to_ass([cues], default_settings("hormozi"), 2, 1080, 1920)
        self.assertIn(r"\{WORLD\}", ass)

    def test_arabic_text_uses_the_bundled_arabic_font(self):
        cues = normalize_cue({
            "start": 0,
            "end": 2,
            "text": "مرحبا",
            "words": [{"text": "مرحبا", "start": 0.2, "end": 1.0}],
        })
        settings = default_settings("hormozi")
        settings["language"] = "ar"
        ass = captions_to_ass([cues], settings, 2, 1080, 1920)
        self.assertIn("مرحبا", ass)
        style_line = next(line for line in ass.splitlines() if line.startswith("Style: Default,"))
        self.assertIn("Noto Sans Arabic", style_line)

    def test_a_cue_without_words_gets_estimated_fallback_words(self):
        cue = {"start": 0.0, "end": 2.0, "text": "one two", "words": []}
        ass = captions_to_ass([cue], default_settings("hormozi"), 2, 1080, 1920)
        self.assertIsNotNone(ass)
        self.assertIn("ONE", ass)
        self.assertIn("TWO", ass)


if __name__ == "__main__":
    unittest.main()
