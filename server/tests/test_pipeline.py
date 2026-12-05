import unittest

import numpy as np

from app.main import (
    JobCancelled,
    _tracking_crop_expressions,
    build_clip_command,
    choose_highlights,
    smooth_track_points,
    validate_youtube_url,
)
from app.vision_engine import (
    _assign_face_ids,
    _assign_track_ids,
    _decode_yolox,
)


def _segment(start, end, text):
    return {"start": start, "end": end, "text": text, "words": []}


class YoutubeUrlTests(unittest.TestCase):
    def test_accepts_real_shapes_and_normalizes(self):
        expected = "https://www.youtube.com/watch?v=dQw4w9WgXcQ"
        for url in (
            "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
            "https://youtu.be/dQw4w9WgXcQ?t=5",
            "https://m.youtube.com/watch?v=dQw4w9WgXcQ&x=1",
            "https://www.youtube.com/shorts/dQw4w9WgXcQ",
            "https://www.youtube.com/embed/dQw4w9WgXcQ",
        ):
            self.assertEqual(validate_youtube_url(url), expected)

    def test_rejects_other_hosts_schemes_and_bad_ids(self):
        for url in (
            "https://vimeo.com/123",
            "javascript:alert(1)",
            "https://www.youtube.com/watch?v=short",
            "https://www.youtube.com/",
        ):
            with self.assertRaises(ValueError):
                validate_youtube_url(url)


class HighlightTests(unittest.TestCase):
    def test_prefers_dense_complete_windows_without_overlap(self):
        segments = [
            _segment(0.0, 8.0, "Welcome to the show."),
            _segment(9.0, 18.0, "Today we talk about editing."),
            _segment(19.0, 28.0, "This is the important part!"),
            _segment(30.0, 40.0, "Thanks for watching."),
        ]
        clips = choose_highlights(segments, 40.0, "short")
        self.assertEqual(len(clips), 1)
        self.assertGreaterEqual(clips[0]["end"] - clips[0]["start"], 15)
        self.assertLessEqual(clips[0]["end"] - clips[0]["start"], 30)
        self.assertIn("score", clips[0])
        self.assertIn("speech", clips[0]["score_breakdown"])

    def test_returns_nothing_without_speech(self):
        self.assertEqual(choose_highlights([], 30.0, "short"), [])

    def test_max_clips_bounds_the_selection(self):
        segments = [
            _segment(index * 10.0, index * 10.0 + 9.0, f"Part {index} of the story.")
            for index in range(12)
        ]
        clips = choose_highlights(segments, 120.0, "short", max_clips=2)
        self.assertEqual(len(clips), 2)
        for clip in clips:
            self.assertGreaterEqual(clip["end"] - clip["start"], 15)

    def test_short_source_falls_back_to_the_whole_speech_range(self):
        clips = choose_highlights([_segment(1.0, 5.0, "Tiny clip.")], 10.0, "long")
        self.assertEqual(len(clips), 1)
        self.assertEqual(clips[0]["start"], 1.0)
        self.assertEqual(clips[0]["end"], 5.0)


class CropCommandTests(unittest.TestCase):
    def test_center_crop_when_nothing_is_tracked(self):
        x, y, info = _tracking_crop_expressions({}, 0, 10, "9:16", 1920, 1080)
        self.assertEqual(x, "(in_w-out_w)/2")
        self.assertEqual(y, "(in_h-out_h)/2")
        self.assertEqual(info["mode"], "center")

    def test_a_moving_face_produces_a_real_timed_expression(self):
        vision = {"frames": [
            {"time": 1.0, "faces": [{"score": 0.9, "track_id": 4, "box": {"x": 0.1, "y": 0.3, "width": 0.2, "height": 0.3}}], "objects": []},
            {"time": 5.0, "faces": [{"score": 0.9, "track_id": 4, "box": {"x": 0.7, "y": 0.3, "width": 0.2, "height": 0.3}}], "objects": []},
        ]}
        x, y, info = _tracking_crop_expressions(vision, 0, 10, "9:16", 1920, 1080)
        self.assertEqual(info["mode"], "tracked")
        self.assertEqual(info["subject_track"], "4")
        self.assertIn("if(lt(t", x)
        self.assertNotEqual(x, y)

    def test_invalid_dimensions_do_not_crash(self):
        _x, _y, info = _tracking_crop_expressions({}, 0, 10, "16:9", 0, 0)
        self.assertEqual(info["reason"], "invalid_dimensions")

    def test_command_keeps_audio_and_targets_the_requested_ratio(self):
        command = build_clip_command(
            source=__import__("pathlib").Path("in.mp4"),
            target=__import__("pathlib").Path("out.mp4"),
            subtitle=None,
            start=1.5,
            end=8.25,
            ratio="16:9",
            vision={},
            source_width=1920,
            source_height=1080,
        )
        joined = " ".join(command)
        self.assertIn("scale=1920:1080", joined)
        self.assertIn("-ss 1.500", joined)
        self.assertIn("-t 6.750", joined)
        self.assertIn("-c:a aac", joined)
        self.assertNotIn("subtitles=", joined)


class CancellationTests(unittest.TestCase):
    def test_job_cancelled_is_an_exception_type(self):
        self.assertTrue(issubclass(JobCancelled, Exception))


class CropSmoothingTests(unittest.TestCase):
    def test_zero_or_one_point_is_unchanged(self):
        self.assertEqual(smooth_track_points([]), [])
        self.assertEqual(smooth_track_points([(1.0, 5.0, 6.0)]), [(1.0, 5.0, 6.0)])

    def test_jitter_is_damped_and_times_are_kept(self):
        raw = [(float(i), 100.0 if i % 2 else 0.0, 50.0) for i in range(8)]
        smoothed = smooth_track_points(raw)
        self.assertEqual([p[0] for p in smoothed], [p[0] for p in raw])
        raw_swing = max(p[1] for p in raw) - min(p[1] for p in raw)
        smooth_swing = max(p[1] for p in smoothed) - min(p[1] for p in smoothed)
        self.assertLess(smooth_swing, raw_swing)

    def test_a_single_bad_detection_cannot_teleport_the_crop(self):
        points = [(0.0, 0.0, 0.0), (0.1, 10_000.0, 10_000.0)]
        smoothed = smooth_track_points(points)
        self.assertLessEqual(smoothed[1][1], 0.35 * 0.1 + 1e-9)
        self.assertLessEqual(smoothed[1][2], 0.35 * 0.1 + 1e-9)


class YoloxDecodeTests(unittest.TestCase):
    def _empty_raw(self):
        return np.zeros((3549, 85), dtype=np.float32)

    def test_zero_tensor_yields_nothing(self):
        self.assertEqual(_decode_yolox(self._empty_raw(), 1.0, 640, 480), [])

    def test_one_anchor_with_objectness_and_class_becomes_a_pixel_box(self):
        raw = self._empty_raw()
        raw[0, 4] = 0.9     # objectness
        raw[0, 5] = 0.9     # person class
        detections = _decode_yolox(raw, 1.0, 100, 100)
        self.assertEqual(len(detections), 1)
        self.assertEqual(detections[0]["label"], "person")
        self.assertAlmostEqual(detections[0]["score"], 0.81, places=5)
        self.assertEqual(detections[0]["box"], [0.0, 0.0, 4.0, 4.0])

    def test_anchor_mismatch_is_reported(self):
        with self.assertRaises(RuntimeError):
            _decode_yolox(np.zeros((10, 85), dtype=np.float32), 1.0, 100, 100)


class TrackingAssociationTests(unittest.TestCase):
    @staticmethod
    def _box(x, y, size=40, class_id=0):
        return {"class_id": class_id, "score": 0.9, "box": [x, y, x + size, y + size]}

    def test_a_moving_subject_keeps_its_track_id(self):
        first, next_id = _assign_track_ids([self._box(100, 100)], [], 1)
        self.assertEqual(first[0]["track_id"], 1)
        moved, _ = _assign_track_ids([self._box(124, 100)], first, next_id)
        self.assertEqual(moved[0]["track_id"], 1)

    def test_an_unrelated_box_gets_a_new_id(self):
        first, next_id = _assign_track_ids([self._box(0, 0)], [], 1)
        far, _ = _assign_track_ids([self._box(900, 600)], first, next_id)
        self.assertNotEqual(far[0]["track_id"], first[0]["track_id"])

    def test_a_class_change_is_not_the_same_track(self):
        first, next_id = _assign_track_ids([self._box(10, 10, class_id=0)], [], 1)
        other, _ = _assign_track_ids([self._box(10, 10, class_id=2)], first, next_id)
        self.assertNotEqual(other[0]["track_id"], first[0]["track_id"])

    def test_two_detections_cannot_share_one_previous_track(self):
        first, next_id = _assign_track_ids([self._box(100, 100)], [], 1)
        detections, next_id = _assign_track_ids(
            [self._box(102, 100), self._box(104, 100)], first, next_id,
        )
        ids = [detection["track_id"] for detection in detections]
        self.assertEqual(ids[0], 1)
        self.assertNotEqual(ids[1], 1)
        self.assertEqual(len(set(ids)), 2)

    def test_faces_match_across_a_larger_move(self):
        first, next_id = _assign_face_ids(
            [{"score": 0.9, "box": [100, 100, 140, 140]}], [], 1,
        )
        moved, _ = _assign_face_ids(
            [{"score": 0.9, "box": [150, 100, 190, 140]}], first, next_id,
        )
        self.assertEqual(moved[0]["track_id"], first[0]["track_id"])


if __name__ == "__main__":
    unittest.main()
