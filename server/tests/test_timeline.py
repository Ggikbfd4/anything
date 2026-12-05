"""Unit tests for edited Reel timelines (split, delete, cue slicing)."""

import shutil
import subprocess
import tempfile
import unittest
from pathlib import Path

from app.timeline import (
    concat_list_content,
    delete_segment,
    edited_offsets,
    edited_to_original,
    normalize_segments,
    original_to_edited,
    safe_segments,
    segments_duration,
    slice_cues_for_segments,
    split_at,
    to_source_segments,
)


class SegmentTests(unittest.TestCase):
    def test_normalize_clamps_sorts_and_merges(self):
        segments = normalize_segments(
            [
                {"start": 5, "end": 8},
                {"start": 1, "end": 3},
                {"start": 2.5, "end": 4},
                {"start": 9, "end": 99},
                {"start": 20, "end": 20.1},
            ],
            10,
        )
        self.assertEqual(segments, [
            {"start": 1.0, "end": 4.0},
            {"start": 5.0, "end": 8.0},
            {"start": 9.0, "end": 10.0},
        ])
        self.assertAlmostEqual(segments_duration(segments), 7.0)

    def test_adjacent_sections_from_a_split_are_not_merged(self):
        self.assertEqual(
            normalize_segments([{"start": 0, "end": 2}, {"start": 2, "end": 4}], 6),
            [{"start": 0.0, "end": 2.0}, {"start": 2.0, "end": 4.0}],
        )

    def test_normalize_rejects_empty_and_short_timelines(self):
        with self.assertRaises(ValueError):
            normalize_segments([], 10)
        with self.assertRaises(ValueError):
            normalize_segments([{"start": 1, "end": 1.1}], 10)
        with self.assertRaises(ValueError):
            normalize_segments("nope", 10)

    def test_safe_segments_falls_back_to_the_full_window(self):
        self.assertEqual(safe_segments(None, 6), [{"start": 0.0, "end": 6.0}])
        self.assertEqual(safe_segments([{"start": 2, "end": 5}], 6), [{"start": 2.0, "end": 5.0}])

    def test_edited_and_original_time_mapping_skips_deleted_sections(self):
        segments = [{"start": 1.0, "end": 3.0}, {"start": 5.0, "end": 6.0}]
        self.assertEqual(original_to_edited(segments, 1.5), 0.5)
        self.assertEqual(original_to_edited(segments, 4.0), None)
        self.assertEqual(original_to_edited(segments, 5.5), 2.5)
        self.assertEqual(edited_to_original(segments, 0.5), 1.5)
        self.assertEqual(edited_to_original(segments, 2.5), 5.5)
        self.assertEqual(edited_to_original(segments, 9), None)
        self.assertEqual(edited_offsets(segments), [(0.0, 2.0), (2.0, 1.0)])

    def test_split_and_delete(self):
        segments = [{"start": 0.0, "end": 6.0}]
        split = split_at(segments, 2.5)
        self.assertEqual(split, [{"start": 0.0, "end": 2.5}, {"start": 2.5, "end": 6.0}])
        self.assertEqual(split_at(segments, 0.05), segments)
        self.assertEqual(delete_segment(split, 1), [{"start": 0.0, "end": 2.5}])
        # The last kept section cannot be deleted.
        self.assertEqual(delete_segment([{"start": 0.0, "end": 2.5}], 0), [{"start": 0.0, "end": 2.5}])

    def test_source_segments_add_the_original_clip_start(self):
        self.assertEqual(
            to_source_segments([{"start": 0.0, "end": 2.0}, {"start": 4.0, "end": 5.0}], 12.5),
            [{"start": 12.5, "end": 14.5}, {"start": 16.5, "end": 17.5}],
        )


class CueSliceTests(unittest.TestCase):
    def test_cues_are_split_and_rebased_per_segment(self):
        cues = [
            {"start": 0.0, "end": 2.0, "text": "one two", "words": [
                {"text": "one", "start": 0.0, "end": 1.0},
                {"text": "two", "start": 1.0, "end": 2.0},
            ]},
            {"start": 2.0, "end": 3.0, "text": "three", "words": [
                {"text": "three", "start": 2.0, "end": 3.0},
            ]},
        ]
        segments = [{"start": 0.0, "end": 1.5}, {"start": 2.5, "end": 4.0}]
        slices = slice_cues_for_segments(cues, segments)
        self.assertEqual(len(slices), 2)
        self.assertEqual([word["text"] for word in slices[0][0]["words"]], ["one", "two"])
        self.assertAlmostEqual(slices[0][0]["words"][1]["end"], 1.5)
        second_words = [word["text"] for cue in slices[1] for word in cue["words"]]
        self.assertEqual(second_words, ["two", "three"])
        self.assertAlmostEqual(slices[1][0]["words"][0]["start"], 0.0)

    def test_a_cue_spanning_a_cut_is_kept_on_both_sides(self):
        cues = [{"start": 0.0, "end": 4.0, "text": "a b", "words": [
            {"text": "a", "start": 0.0, "end": 2.0},
            {"text": "b", "start": 2.0, "end": 4.0},
        ]}]
        segments = [{"start": 0.0, "end": 2.0}, {"start": 2.0, "end": 4.0}]
        slices = slice_cues_for_segments(cues, segments)
        self.assertEqual(len(slices[0]), 1)
        self.assertEqual(len(slices[1]), 1)
        self.assertAlmostEqual(slices[0][0]["end"], 2.0)
        self.assertAlmostEqual(slices[1][0]["start"], 0.0)


class ConcatTests(unittest.TestCase):
    def test_concat_list_quotes_paths(self):
        content = concat_list_content([Path("C:/a b/clip one.mp4"), Path("C:/it's.mp4")])
        self.assertIn("file 'C:/a b/clip one.mp4'", content)
        self.assertIn("file 'C:/it'\\''s.mp4'", content)

    @unittest.skipUnless(shutil.which("ffmpeg") and shutil.which("ffprobe"), "FFmpeg is not installed")
    def test_two_parts_concat_to_their_combined_duration(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            parts = []
            for index, color in enumerate(("red", "blue")):
                part = root / f"part{index}.mp4"
                subprocess.run([
                    "ffmpeg", "-hide_banner", "-loglevel", "error", "-y",
                    "-f", "lavfi", "-i", f"color=c={color}:s=160x90:d=1.5:r=24",
                    "-f", "lavfi", "-i", "sine=frequency=440:duration=1.5",
                    "-c:v", "libx264", "-preset", "ultrafast", "-c:a", "aac", "-shortest",
                    str(part),
                ], check=True)
                parts.append(part)
            listing = root / "parts.txt"
            listing.write_text(concat_list_content(parts), encoding="utf-8")
            joined = root / "joined.mp4"
            subprocess.run([
                "ffmpeg", "-hide_banner", "-loglevel", "error", "-y",
                "-f", "concat", "-safe", "0", "-i", str(listing),
                "-c", "copy", str(joined),
            ], check=True)
            probe = subprocess.run([
                "ffprobe", "-v", "error", "-show_entries", "format=duration",
                "-of", "default=noprint_wrappers=1:nokey=1", str(joined),
            ], check=True, capture_output=True, text=True)
            self.assertAlmostEqual(float(probe.stdout.strip()), 3.0, delta=0.2)


if __name__ == "__main__":
    unittest.main()
