import unittest

import numpy as np

from app.audio_intel import analyze_samples, speech_rate, window_signals
from app.diarization import annotate_segments, diarize, speaker_summary
from app.main import choose_highlights, snap_to_word_boundaries, _clip_visual_metrics


SAMPLE_RATE = 16000


def _voice(partials, seconds, seed=0):
    time = np.arange(int(seconds * SAMPLE_RATE)) / SAMPLE_RATE
    signal = np.zeros_like(time)
    for frequency, amplitude in partials:
        signal += amplitude * np.sin(2 * np.pi * frequency * time)
    signal += np.random.default_rng(seed).normal(0.0, 0.012, size=time.size)
    return (0.22 * signal / max(1e-6, np.max(np.abs(signal)))).astype(np.float32)


def _conversation(blocks=8, block_seconds=2.0, gap=0.25):
    speaker_a = [(120, 1.0), (240, 0.6), (360, 0.35)]
    speaker_b = [(220, 1.0), (660, 0.7), (1100, 0.4), (1800, 0.2)]
    parts = []
    for index in range(blocks):
        parts.append(np.zeros(int(gap * SAMPLE_RATE), dtype=np.float32))
        voice = speaker_a if index % 2 == 0 else speaker_b
        parts.append(_voice(voice, block_seconds, seed=index))
    return np.concatenate(parts)


def _segments_for_blocks(blocks=8, block_seconds=2.0, gap=0.25):
    segments = []
    for index in range(blocks):
        start = index * (block_seconds + gap) + gap
        end = start + block_seconds
        words = []
        word_count = 4
        step = block_seconds / word_count
        for word_index in range(word_count):
            word_start = start + word_index * step
            words.append({
                "text": f"word{word_index}",
                "start": word_start + 0.05,
                "end": word_start + step - 0.05,
            })
        segments.append({
            "start": start,
            "end": end,
            "text": f"Speaker block {index}.",
            "words": words,
        })
    return segments


class AudioIntelligenceTests(unittest.TestCase):
    def test_silence_and_emphasis_are_measured_from_samples(self):
        quiet = np.zeros(int(1.0 * SAMPLE_RATE), dtype=np.float32)
        moderate = _voice([(180, 1.0), (360, 0.5)], 3.0, seed=4)
        # Emphasis is relative to the recording's own typical speech level: one
        # short, genuinely louder burst inside sustained speech.
        burst = np.clip(moderate[: int(0.5 * SAMPLE_RATE)] * 2.6, -1.0, 1.0).astype(np.float32)
        half = np.zeros(int(0.5 * SAMPLE_RATE), dtype=np.float32)
        samples = np.concatenate([quiet, moderate, half, burst, half])
        analysis = analyze_samples(samples, SAMPLE_RATE)

        self.assertEqual(analysis["engine"], "rms-spectral")
        self.assertGreater(analysis["silence_ratio"], 0.3)
        self.assertGreater(analysis["emphasis_ratio"], 0.0)
        self.assertGreater(analysis["peak"], 0.0)
        self.assertEqual(len(analysis["frames"]), analysis["window_count"])

        quiet_window = window_signals(analysis, 0.0, 1.0)
        loud_window = window_signals(analysis, 1.0, 2.0)
        self.assertLess(quiet_window["audio_score"], loud_window["audio_score"])
        self.assertGreater(loud_window["speech_ratio"], 0.5)
        self.assertLessEqual(quiet_window["speech_ratio"], 0.5)

    def test_empty_audio_is_handled_without_a_fake_score(self):
        analysis = analyze_samples(np.zeros(0, dtype=np.float32), SAMPLE_RATE)
        self.assertEqual(analysis["frames"], [])
        self.assertEqual(window_signals(analysis, 0, 5)["audio_score"], 0.0)
        self.assertEqual(speech_rate(0)["label"], "no speech")

    def test_speech_rate_is_only_a_rate_label(self):
        self.assertEqual(speech_rate(140)["label"], "steady")
        self.assertEqual(speech_rate(200)["label"], "brisk")
        self.assertEqual(speech_rate(30)["label"], "measured")


class DiarizationTests(unittest.TestCase):
    def test_two_alternating_voices_are_clustered_consistently(self):
        samples = _conversation()
        segments = _segments_for_blocks()

        result = diarize(samples, SAMPLE_RATE, segments)
        self.assertEqual(result["engine"], "mfcc-agglomerative")
        self.assertEqual(len(result["speakers"]), 2)
        self.assertEqual(len(result["assignment"]), len(segments))
        self.assertGreater(result["silhouette"], 0.0)

        first = {item["speaker"] for item in result["assignment"][0::2]}
        second = {item["speaker"] for item in result["assignment"][1::2]}
        self.assertEqual(len(first), 1)
        self.assertEqual(len(second), 1)
        self.assertNotEqual(first, second)
        self.assertTrue(all(item["speaker"] for item in result["assignment"]))

        annotate_segments(segments, result)
        self.assertTrue(all(segment.get("speaker_label") for segment in segments))
        summary = speaker_summary(result)
        self.assertEqual(summary["count"], 2)
        self.assertEqual(len(summary["speakers"]), 2)

    def test_no_speech_returns_an_honest_empty_result(self):
        result = diarize(np.zeros(SAMPLE_RATE, dtype=np.float32), SAMPLE_RATE, [])
        self.assertEqual(result["speakers"], [])
        self.assertEqual(result["assignment"], [])
        self.assertIn("reason", result)


class HighlightBoundaryTests(unittest.TestCase):
    @staticmethod
    def _segments():
        return [
            {
                "start": 0.0,
                "end": 3.0,
                "text": "Hello there friend. This is a test.",
                "words": [
                    {"text": "Hello", "start": 0.0, "end": 0.5},
                    {"text": "there", "start": 0.55, "end": 1.0},
                    {"text": "friend.", "start": 1.05, "end": 1.6},
                    {"text": "This", "start": 1.8, "end": 2.1},
                    {"text": "is", "start": 2.15, "end": 2.4},
                    {"text": "a", "start": 2.45, "end": 2.55},
                    {"text": "test.", "start": 2.6, "end": 3.0},
                ],
            },
        ]

    def test_edges_inside_words_move_to_the_word_edge(self):
        start, end = snap_to_word_boundaries(0.3, 2.3, self._segments(), 10.0, 0.5, 5.0)
        self.assertEqual(start, 0.0)
        self.assertEqual(end, 2.4)

    def test_duration_limits_always_win(self):
        start, end = snap_to_word_boundaries(0.0, 2.9, self._segments(), 10.0, 0.5, 2.0)
        self.assertEqual((start, end), (0.0, 2.9))

    def test_highlights_report_audio_and_speaker_evidence(self):
        segments = _segments_for_blocks(blocks=12, block_seconds=2.0, gap=0.25)
        samples = _conversation(blocks=12)
        analysis = analyze_samples(samples, SAMPLE_RATE)
        result = diarize(samples, SAMPLE_RATE, segments)
        annotate_segments(segments, result)

        clips = choose_highlights(
            segments,
            duration=float(len(samples)) / SAMPLE_RATE,
            clip_length="short",
            audio_analysis=analysis,
            speaker_result=result,
            max_clips=2,
        )
        self.assertTrue(clips)
        for clip in clips:
            self.assertIn("reasons", clip)
            self.assertIn("audio", clip)
            self.assertIn("audio", clip["score_breakdown"])
            self.assertIn("speaker", clip["score_breakdown"])
            self.assertGreaterEqual(clip["end"] - clip["start"], 15)


class VisualSignalTests(unittest.TestCase):
    def test_motion_scene_and_brightness_are_summarised_from_frames(self):
        vision = {
            "frames": [
                {
                    "time": 1.0,
                    "motion": 0.8,
                    "scene_change": True,
                    "brightness": 0.4,
                    "faces": [{"score": 0.9, "track_id": 1, "box": {"width": 0.2, "height": 0.2}}],
                    "objects": [],
                },
                {
                    "time": 2.0,
                    "motion": 0.2,
                    "scene_change": False,
                    "brightness": 0.6,
                    "faces": [],
                    "objects": [],
                },
            ]
        }
        metrics = _clip_visual_metrics(vision, 0.0, 3.0)
        self.assertAlmostEqual(metrics["motion"], 0.5)
        self.assertEqual(metrics["scene_changes"], 1.0)
        self.assertAlmostEqual(metrics["brightness"], 0.5)
        self.assertAlmostEqual(metrics["face_ratio"], 0.5)

        empty = _clip_visual_metrics(None, 0.0, 3.0)
        self.assertEqual(empty["motion"], 0.0)
        self.assertEqual(empty["scene_changes"], 0.0)


if __name__ == "__main__":
    unittest.main()
