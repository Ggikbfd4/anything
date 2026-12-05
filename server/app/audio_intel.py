"""Measured audio intelligence for highlight scoring.

Everything here is computed from the actual extracted audio. There is no
language model, classifier or random value: the numbers are short-window RMS,
peak, silence, emphasis and spectral measurements. They are useful on their own
and also feed the multimodal highlight score in :mod:`app.main`.

The module is deliberately dependency-free beyond numpy so it runs on the same
small CPU-only host as Whisper and FFmpeg.
"""

from __future__ import annotations

import math
import wave
from pathlib import Path
from typing import Any

import numpy as np

ENGINE = "rms-spectral"


def read_wav_mono(path: str | Path) -> tuple[np.ndarray, int]:
    """Read a PCM WAV file as mono float32 samples in [-1, 1]."""

    with wave.open(str(path), "rb") as handle:
        channels = handle.getnchannels()
        width = handle.getsampwidth()
        rate = handle.getframerate()
        raw = handle.readframes(handle.getnframes())

    if width == 1:
        data = (np.frombuffer(raw, dtype=np.uint8).astype(np.float32) - 128.0) / 128.0
    elif width == 2:
        data = np.frombuffer(raw, dtype="<i2").astype(np.float32) / 32768.0
    elif width == 4:
        data = np.frombuffer(raw, dtype="<i4").astype(np.float32) / 2147483648.0
    elif width == 3:
        # 24-bit PCM is rarely produced here, but decode it instead of failing.
        raw_bytes = np.frombuffer(raw, dtype=np.uint8).reshape(-1, 3)
        triplets = raw_bytes.astype(np.int32)
        values = triplets[:, 0] | (triplets[:, 1] << 8) | (triplets[:, 2] << 16)
        values = np.where(values & 0x800000, values - 0x1000000, values)
        data = values.astype(np.float32) / 8388608.0
    else:
        raise ValueError(f"Unsupported WAV sample width: {width * 8} bits")

    if channels > 1:
        data = data.reshape(-1, channels).mean(axis=1)

    return np.ascontiguousarray(data, dtype=np.float32), int(rate)


def _empty_analysis() -> dict[str, Any]:
    return {
        "engine": ENGINE,
        "duration": 0.0,
        "sample_rate": 0,
        "window_seconds": 0.0,
        "window_count": 0,
        "average_rms": 0.0,
        "peak": 0.0,
        "peak_rms": 0.0,
        "silence_ratio": 0.0,
        "emphasis_ratio": 0.0,
        "dynamic_range_db": 0.0,
        "frames": [],
    }


def analyze_samples(
    samples: np.ndarray,
    sample_rate: int,
    window_seconds: float = 0.5,
) -> dict[str, Any]:
    """Measure energy, silence and emphasis on real audio samples."""

    samples = np.asarray(samples, dtype=np.float32)
    if sample_rate <= 0 or samples.size == 0:
        return _empty_analysis()

    # Remove DC offset so silence thresholds are not skewed by a biased ADC.
    samples = samples - float(np.mean(samples))

    window = max(1, int(sample_rate * max(0.05, window_seconds)))
    count = int(math.ceil(samples.size / window))

    rms = np.zeros(count, dtype=np.float64)
    peak = np.zeros(count, dtype=np.float64)

    for index in range(count):
        chunk = samples[index * window:(index + 1) * window]
        if chunk.size == 0:
            continue
        rms[index] = float(np.sqrt(np.mean(np.square(chunk, dtype=np.float64))))
        peak[index] = float(np.max(np.abs(chunk)))

    positive = rms[rms > 0]
    noise_floor = float(np.percentile(rms, 20)) if rms.size else 0.0
    loud = float(np.percentile(rms, 95)) if positive.size else 0.0

    # A frame is silence only when it is quiet in absolute terms *and* relative
    # to this recording's own noise floor, so quiet microphones still work.
    silence_threshold = max(0.0032, noise_floor * 1.9, loud * 0.035)
    voiced = rms[~((rms > 0) & (rms <= silence_threshold))]
    voiced_average = float(np.mean(voiced)) if voiced.size else 0.0
    emphasis_threshold = max(
        float(np.percentile(voiced, 85)) if voiced.size else 0.0,
        voiced_average * 1.35,
        silence_threshold * 1.2,
    )

    frames: list[dict[str, Any]] = []
    emphasis_count = 0
    silence_count = 0

    for index in range(count):
        start = index * window / sample_rate
        end = min(samples.size, (index + 1) * window) / sample_rate
        is_silence = bool(rms[index] <= silence_threshold)
        is_emphasis = bool(
            not is_silence and rms[index] >= emphasis_threshold and peak[index] > 0.02
        )
        silence_count += int(is_silence)
        emphasis_count += int(is_emphasis)
        frames.append({
            "start": round(start, 3),
            "end": round(end, 3),
            "rms": round(float(rms[index]), 5),
            "peak": round(float(peak[index]), 5),
            "silence": is_silence,
            "emphasis": is_emphasis,
        })

    dynamic_range = 0.0
    if loud > 0 and noise_floor > 0:
        dynamic_range = 20.0 * math.log10(loud / noise_floor)

    return {
        "engine": ENGINE,
        "duration": round(samples.size / sample_rate, 3),
        "sample_rate": int(sample_rate),
        "window_seconds": round(window / sample_rate, 3),
        "window_count": count,
        "average_rms": round(float(np.mean(rms)) if rms.size else 0.0, 5),
        "peak": round(float(np.max(peak)) if peak.size else 0.0, 5),
        "peak_rms": round(loud, 5),
        "noise_floor": round(noise_floor, 5),
        "silence_ratio": round(silence_count / max(1, count), 4),
        "emphasis_ratio": round(emphasis_count / max(1, count), 4),
        "dynamic_range_db": round(dynamic_range, 2),
        "frames": frames,
    }


def analyze_wav(path: str | Path, window_seconds: float = 0.5) -> dict[str, Any]:
    samples, rate = read_wav_mono(path)
    return analyze_samples(samples, rate, window_seconds)


def window_signals(
    analysis: dict[str, Any] | None,
    start: float,
    end: float,
) -> dict[str, float]:
    """Summarise measured audio for one candidate window (all values 0..1)."""

    empty = {
        "audio_score": 0.0,
        "speech_ratio": 0.0,
        "silence_ratio": 0.0,
        "energy": 0.0,
        "emphasis_rate": 0.0,
        "rms": 0.0,
    }
    if not analysis:
        return empty

    frames = [
        frame for frame in analysis.get("frames", [])
        if float(frame.get("end", 0)) > start and float(frame.get("start", 0)) < end
    ]
    if not frames:
        return empty

    duration = max(0.001, end - start)
    silence_ratio = sum(1 for frame in frames if frame.get("silence")) / len(frames)
    speech_ratio = 1.0 - silence_ratio
    peer = float(analysis.get("peak_rms") or analysis.get("average_rms") or 0.0)
    rms = sum(float(frame.get("rms", 0.0)) for frame in frames) / len(frames)
    energy = min(1.0, rms / peer) if peer > 0 else 0.0
    emphasis_count = sum(1 for frame in frames if frame.get("emphasis"))
    emphasis_rate = min(1.0, emphasis_count / max(1.0, duration / 4.0))

    # Speech presence dominates, with loudness and emphasis adding momentum.
    score = 0.50 * speech_ratio + 0.30 * energy + 0.20 * emphasis_rate

    return {
        "audio_score": round(min(1.0, max(0.0, score)), 4),
        "speech_ratio": round(speech_ratio, 4),
        "silence_ratio": round(silence_ratio, 4),
        "energy": round(energy, 4),
        "emphasis_rate": round(emphasis_rate, 4),
        "rms": round(rms, 5),
    }


def speech_rate(words_per_minute: float) -> dict[str, Any]:
    """Classify a measured word rate without pretending to detect emotion."""

    rate = max(0.0, float(words_per_minute))
    if rate <= 0:
        label = "no speech"
    elif rate < 110:
        label = "measured"
    elif rate < 170:
        label = "steady"
    else:
        label = "brisk"
    return {"words_per_minute": round(rate, 1), "label": label}
