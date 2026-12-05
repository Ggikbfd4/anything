"""Speaker diarization and speaker-to-face association.

This is a real, modular diarization pipeline, not a label on Whisper output:

1. the transcript is split into short speech units at word gaps;
2. every unit is described by MFCC statistics measured from the extracted audio;
3. units are grouped with average-linkage agglomerative clustering and a
   silhouette-selected speaker count;
4. transcript segments receive the speaker with the largest time overlap;
5. face tracks are associated with speaker turns by measured co-occurrence.

The embedding is a classic MFCC statistic rather than a neural speaker encoder.
That keeps the pipeline runnable on the CPU-only server with no extra download,
and the output says ``"engine": "mfcc-agglomerative"`` so it is never presented
as an ECAPA/pyannote result. A neural encoder can replace :func:`_embedding`
without changing the rest of the pipeline.
"""

from __future__ import annotations

import math
from typing import Any, Iterable

import numpy as np

ENGINE = "mfcc-agglomerative"
MAX_SPEAKERS = 4
MAX_CLUSTER_UNITS = 120
MAX_FRAMES_PER_UNIT = 320
UNIT_MAX_SECONDS = 6.0
UNIT_MIN_SECONDS = 0.25
WORD_GAP_SECONDS = 0.55

LIMITATIONS = (
    "Speaker labels come from acoustic MFCC clustering, not a neural speaker "
    "encoder. They reliably separate clearly different voices in normal "
    "conversation, but overlapping speech, music and heavy processing lower "
    "confidence. Labels are anonymous clusters, not real-world identities."
)


def _hz_to_mel(hz: np.ndarray | float) -> np.ndarray:
    return 2595.0 * np.log10(1.0 + np.asarray(hz, dtype=np.float64) / 700.0)


def _mel_to_hz(mel: np.ndarray | float) -> np.ndarray:
    return 700.0 * (10.0 ** (np.asarray(mel, dtype=np.float64) / 2595.0) - 1.0)


def _mel_filterbank(sample_rate: int, n_fft: int, n_mels: int = 40) -> np.ndarray:
    low = 20.0
    high = sample_rate / 2.0
    mel_points = np.linspace(_hz_to_mel(low), _hz_to_mel(high), n_mels + 2)
    hz_points = _mel_to_hz(mel_points)
    bins = np.floor((n_fft + 1) * hz_points / sample_rate).astype(int)
    bins = np.clip(bins, 0, n_fft // 2)

    bank = np.zeros((n_mels, n_fft // 2 + 1), dtype=np.float64)
    for index in range(1, n_mels + 1):
        left, centre, right = bins[index - 1], bins[index], bins[index + 1]
        if centre <= left:
            centre = left + 1
        if right <= centre:
            right = centre + 1
        for freq in range(left, min(centre, bank.shape[1])):
            bank[index - 1, freq] = (freq - left) / max(1, centre - left)
        for freq in range(centre, min(right, bank.shape[1])):
            bank[index - 1, freq] = (right - freq) / max(1, right - centre)
    return bank


def _dct_matrix(n_mels: int, n_mfcc: int) -> np.ndarray:
    rows = np.arange(n_mels, dtype=np.float64)[None, :]
    cols = np.arange(n_mfcc, dtype=np.float64)[:, None]
    matrix = np.cos(np.pi / n_mels * (rows + 0.5) * cols)
    matrix *= math.sqrt(2.0 / n_mels)
    matrix[0, :] *= math.sqrt(0.5)
    return matrix


def _frames(samples: np.ndarray, length: int, hop: int) -> np.ndarray:
    if samples.size == 0:
        return np.zeros((0, length), dtype=np.float32)
    if samples.size < length:
        padded = np.zeros(length, dtype=np.float32)
        padded[:samples.size] = samples
        return padded[None, :]
    view = np.lib.stride_tricks.sliding_window_view(samples, length)
    return np.ascontiguousarray(view[::hop])


def _mfcc_stats(chunk: np.ndarray, sample_rate: int) -> np.ndarray | None:
    """Return a 40-dim MFCC mean/std embedding for one speech unit."""

    if chunk.size < int(sample_rate * UNIT_MIN_SECONDS):
        return None

    window = max(32, int(round(sample_rate * 0.025)))
    hop = max(1, int(round(sample_rate * 0.010)))
    n_fft = 512
    framed = _frames(np.asarray(chunk, dtype=np.float32), window, hop)
    if framed.shape[0] < 3:
        return None

    if framed.shape[0] > MAX_FRAMES_PER_UNIT:
        picks = np.linspace(0, framed.shape[0] - 1, MAX_FRAMES_PER_UNIT).astype(int)
        framed = framed[picks]

    frame_rms = np.sqrt(np.mean(np.square(framed, dtype=np.float64), axis=1))
    threshold = max(0.0012, float(np.percentile(frame_rms, 25)) * 0.6)
    voiced = frame_rms >= threshold
    if int(voiced.sum()) < 3:
        voiced = np.ones(framed.shape[0], dtype=bool)

    windowed = framed[voiced] * np.hamming(window)[None, :]
    spectrum = np.abs(np.fft.rfft(windowed, n=n_fft, axis=1)) ** 2
    mel = spectrum @ _mel_filterbank(sample_rate, n_fft).T
    log_mel = np.log(mel + 1e-10)
    mfcc = log_mel @ _dct_matrix(40, 20).T

    mean = mfcc.mean(axis=0)
    deviation = mfcc.std(axis=0)
    return np.concatenate([mean, deviation]).astype(np.float64)


def _speech_units(segments: Iterable[dict[str, Any]]) -> list[dict[str, Any]]:
    units: list[dict[str, Any]] = []

    for segment in segments:
        try:
            segment_start = float(segment.get("start", 0.0))
            segment_end = float(segment.get("end", 0.0))
        except (TypeError, ValueError):
            continue
        if segment_end <= segment_start:
            continue

        words = [
            word for word in (segment.get("words") or [])
            if isinstance(word, dict)
        ]
        word_spans: list[tuple[float, float]] = []
        for word in words:
            try:
                start = float(word.get("start"))
                end = float(word.get("end"))
            except (TypeError, ValueError):
                continue
            if end > start:
                word_spans.append((start, end))

        if not word_spans:
            cursor = segment_start
            while cursor < segment_end - 1e-3:
                stop = min(segment_end, cursor + 4.0)
                units.append({"start": cursor, "end": stop})
                cursor = stop
            continue

        current_start, current_end = word_spans[0]
        for start, end in word_spans[1:]:
            if start - current_end > WORD_GAP_SECONDS or end - current_start > UNIT_MAX_SECONDS:
                if current_end - current_start >= UNIT_MIN_SECONDS:
                    units.append({"start": current_start, "end": current_end})
                current_start, current_end = start, end
            else:
                current_end = max(current_end, end)
        if current_end - current_start >= UNIT_MIN_SECONDS:
            units.append({"start": current_start, "end": current_end})

    units.sort(key=lambda unit: unit["start"])
    return [
        unit for unit in units
        if unit["end"] - unit["start"] >= UNIT_MIN_SECONDS
    ]


def _standardise(vectors: np.ndarray) -> np.ndarray:
    if vectors.size == 0:
        return vectors
    centre = vectors.mean(axis=0)
    scale = vectors.std(axis=0)
    scale[scale < 1e-8] = 1.0
    normalised = (vectors - centre) / scale
    norms = np.linalg.norm(normalised, axis=1, keepdims=True)
    norms[norms < 1e-8] = 1.0
    return normalised / norms


def _cosine_distance(vectors: np.ndarray) -> np.ndarray:
    similarity = vectors @ vectors.T
    return np.clip(1.0 - similarity, 0.0, 2.0).astype(np.float64)


def _silhouette(distance: np.ndarray, labels: np.ndarray) -> float:
    clusters = [value for value in np.unique(labels) if value >= 0]
    if len(clusters) < 2:
        return 0.0

    scores: list[float] = []
    for index in range(distance.shape[0]):
        own = labels == labels[index]
        own_count = int(own.sum())
        if own_count <= 1:
            scores.append(0.0)
            continue
        a = float(distance[index, own].sum() / (own_count - 1))
        b = float("inf")
        for cluster in clusters:
            if cluster == labels[index]:
                continue
            members = labels == cluster
            if not members.any():
                continue
            b = min(b, float(distance[index, members].mean()))
        if not math.isfinite(b) or max(a, b) <= 0:
            scores.append(0.0)
        else:
            scores.append((b - a) / max(a, b))
    return float(np.mean(scores)) if scores else 0.0


def _agglomerative(distance: np.ndarray, max_k: int) -> dict[int, np.ndarray]:
    """Merge clusters by average linkage and snapshot labelings at each k."""

    count = distance.shape[0]
    working = distance.astype(np.float64).copy()
    np.fill_diagonal(working, np.inf)
    sizes = np.ones(count, dtype=np.float64)
    active = np.ones(count, dtype=bool)
    members: list[list[int]] = [[index] for index in range(count)]
    snapshots: dict[int, np.ndarray] = {}
    clusters = count

    def label_array() -> np.ndarray:
        labels = np.full(count, -1, dtype=int)
        for label, member_list in enumerate(
            [members[index] for index in range(count) if active[index]]
        ):
            for member in member_list:
                labels[member] = label
        return labels

    if clusters <= max_k:
        snapshots[clusters] = label_array()

    while clusters > 1:
        masked = np.where(active[:, None] & active[None, :], working, np.inf)
        flat = int(np.argmin(masked))
        first, second = divmod(flat, count)
        if first > second:
            first, second = second, first
        if not math.isfinite(float(working[first, second])):
            break

        total = sizes[first] + sizes[second]
        working[first, :] = (
            sizes[first] * working[first, :] + sizes[second] * working[second, :]
        ) / total
        working[:, first] = working[first, :]
        working[first, first] = np.inf
        sizes[first] = total
        active[second] = False
        members[first].extend(members[second])
        working[second, :] = np.inf
        working[:, second] = np.inf
        clusters -= 1
        if clusters <= max_k:
            snapshots[clusters] = label_array()

    return snapshots


def _choose_k(distance: np.ndarray, max_k: int) -> tuple[np.ndarray, float, dict[int, float]]:
    count = distance.shape[0]
    snapshots = _agglomerative(distance, max(1, min(max_k, count)))
    scores: dict[int, float] = {}
    for k, labels in snapshots.items():
        if k < 2:
            continue
        scores[k] = _silhouette(distance, labels)

    if not scores:
        return np.zeros(count, dtype=int), 0.0, scores

    best_k = max(scores, key=lambda k: (scores[k], -k))
    if scores[best_k] < 0.08:
        return np.zeros(count, dtype=int), 0.0, scores
    return snapshots[best_k], scores[best_k], scores


def _cluster_confidence(distance: np.ndarray, labels: np.ndarray) -> dict[int, float]:
    clusters = [int(value) for value in np.unique(labels)]
    confidence: dict[int, float] = {}
    for cluster in clusters:
        own = labels == cluster
        count = int(own.sum())
        if count <= 1 or len(clusters) == 1:
            confidence[cluster] = 0.35
            continue
        intra = float(distance[np.ix_(own, own)].sum() / (count * (count - 1)))
        inter_values = []
        for other in clusters:
            if other == cluster:
                continue
            other_mask = labels == other
            if other_mask.any():
                inter_values.append(float(distance[np.ix_(own, other_mask)].mean()))
        inter = min(inter_values) if inter_values else 1.0
        score = (inter - intra) / max(inter, 1e-6)
        confidence[cluster] = round(float(np.clip(0.35 + score * 0.65, 0.05, 0.99)), 3)
    return confidence


def _nearest_cluster(
    vector: np.ndarray,
    centroids: np.ndarray,
) -> int:
    similarity = centroids @ vector
    return int(np.argmax(similarity))


def diarize(
    samples: np.ndarray,
    sample_rate: int,
    segments: Iterable[dict[str, Any]],
) -> dict[str, Any]:
    """Cluster the transcript's speech units into anonymous speakers."""

    segment_list = list(segments)
    units = _speech_units(segment_list)
    if not units:
        return {
            "engine": ENGINE,
            "reason": "No speech units were available for diarization.",
            "speakers": [],
            "turns": [],
            "assignment": [],
            "coverage": 0.0,
            "limitations": LIMITATIONS,
        }

    embeddings: list[np.ndarray] = []
    usable: list[int] = []
    for index, unit in enumerate(units):
        start = max(0, int(unit["start"] * sample_rate))
        end = min(samples.size, int(unit["end"] * sample_rate))
        if end - start < sample_rate * UNIT_MIN_SECONDS:
            continue
        vector = _mfcc_stats(samples[start:end], sample_rate)
        if vector is None or not np.all(np.isfinite(vector)):
            continue
        embeddings.append(vector)
        usable.append(index)

    if not embeddings:
        return {
            "engine": ENGINE,
            "reason": "The extracted audio had no usable voiced frames.",
            "speakers": [],
            "turns": [],
            "assignment": [],
            "coverage": 0.0,
            "limitations": LIMITATIONS,
        }

    matrix = _standardise(np.vstack(embeddings))
    cluster_indices = list(range(len(usable)))
    if len(cluster_indices) > MAX_CLUSTER_UNITS:
        # Keep a deterministic spread of long units so a long video does not make
        # the O(n^3) average-linkage step slow or memory-hungry.
        order = sorted(
            cluster_indices,
            key=lambda i: units[usable[i]]["end"] - units[usable[i]]["start"],
            reverse=True,
        )[:MAX_CLUSTER_UNITS]
        cluster_indices = sorted(order)

    subset = matrix[cluster_indices]
    distance = _cosine_distance(subset)
    labels, silhouette, k_scores = _choose_k(distance, MAX_SPEAKERS)
    confidence_by_cluster = _cluster_confidence(distance, labels)

    centroids = np.zeros((int(labels.max()) + 1, subset.shape[1]), dtype=np.float64)
    present_labels = [int(value) for value in np.unique(labels)]
    for label in present_labels:
        members = subset[labels == label]
        centroid = members.mean(axis=0)
        norm = np.linalg.norm(centroid)
        centroids[label] = centroid / norm if norm > 1e-8 else centroid

    cluster_of_unit: dict[int, int] = {}
    for position, unit_index in enumerate(usable):
        if position in cluster_indices:
            cluster_of_unit[unit_index] = int(labels[cluster_indices.index(position)])
        else:
            cluster_of_unit[unit_index] = _nearest_cluster(matrix[position], centroids)

    # Re-label clusters in order of first appearance so "Speaker 1" speaks first.
    order: list[int] = []
    for index in range(len(units)):
        if index in cluster_of_unit:
            label = cluster_of_unit[index]
            if label not in order:
                order.append(label)
    final_index = {label: position + 1 for position, label in enumerate(order)}
    for index in list(cluster_of_unit):
        cluster_of_unit[index] = final_index[cluster_of_unit[index]]

    turns: list[dict[str, Any]] = []
    for index, unit in enumerate(units):
        if index not in cluster_of_unit:
            continue
        speaker = cluster_of_unit[index]
        if turns and turns[-1]["speaker"] == speaker and unit["start"] - turns[-1]["end"] <= 0.6:
            turns[-1]["end"] = round(unit["end"], 3)
            turns[-1]["units"] += 1
        else:
            turns.append({
                "speaker": speaker,
                "start": round(unit["start"], 3),
                "end": round(unit["end"], 3),
                "units": 1,
            })

    speakers: list[dict[str, Any]] = []
    for label in sorted(final_index.values()):
        member_units = [
            unit for index, unit in enumerate(units)
            if cluster_of_unit.get(index) == label
        ]
        duration = sum(unit["end"] - unit["start"] for unit in member_units)
        cluster_turns = [turn for turn in turns if turn["speaker"] == label]
        source_cluster = next(
            (original for original, final in final_index.items() if final == label),
            None,
        )
        raw_confidence = confidence_by_cluster.get(source_cluster, 0.35) if source_cluster is not None else 0.35
        embedding_source = next(
            (
                matrix[position]
                for position, unit_index in enumerate(usable)
                if cluster_of_unit.get(unit_index) == label
            ),
            None,
        )
        speakers.append({
            "id": label,
            "label": f"Speaker {label}",
            "duration": round(duration, 3),
            "segments": len(cluster_turns),
            "units": len(member_units),
            "confidence": round(float(raw_confidence), 3),
            "embedding": (
                [round(float(value), 4) for value in embedding_source[:20]]
                if embedding_source is not None else []
            ),
            "face_track": None,
            "face_confidence": None,
        })

    assignment: list[dict[str, Any]] = []
    for segment in segment_list:
        try:
            start = float(segment.get("start", 0.0))
            end = float(segment.get("end", 0.0))
        except (TypeError, ValueError):
            start = end = 0.0
        overlap: dict[int, float] = {}
        for index, unit in enumerate(units):
            speaker = cluster_of_unit.get(index)
            if speaker is None:
                continue
            shared = max(0.0, min(end, unit["end"]) - max(start, unit["start"]))
            if shared > 0:
                overlap[speaker] = overlap.get(speaker, 0.0) + shared
        if overlap:
            speaker = max(overlap, key=lambda key: overlap[key])
            share = overlap[speaker] / max(1e-6, sum(overlap.values()))
        else:
            speaker = 0
            share = 0.0
        assignment.append({
            "speaker": speaker,
            "label": f"Speaker {speaker}" if speaker else None,
            "confidence": round(float(min(1.0, 0.4 + share * 0.6)), 3) if speaker else 0.0,
        })

    covered = sum(1 for item in assignment if item["speaker"])
    return {
        "engine": ENGINE,
        "speakers": speakers,
        "turns": turns,
        "assignment": assignment,
        "coverage": round(covered / max(1, len(assignment)), 3),
        "silhouette": round(float(silhouette), 4),
        "k_scores": {str(k): round(float(value), 4) for k, value in k_scores.items()},
        "limitations": LIMITATIONS,
    }


def annotate_segments(
    segments: list[dict[str, Any]],
    result: dict[str, Any],
) -> None:
    """Write the speaker assignment onto transcript segments in place."""

    assignment = result.get("assignment") or []
    for segment, item in zip(segments, assignment):
        speaker = item.get("speaker")
        if speaker:
            segment["speaker_id"] = speaker
            segment["speaker_label"] = item.get("label") or f"Speaker {speaker}"
            segment["speaker_confidence"] = item.get("confidence")


def speaker_summary(result: dict[str, Any] | None) -> dict[str, Any]:
    """A compact, JSON-friendly view for the job status and the UI."""

    if not result:
        return {"engine": "unavailable", "count": 0, "speakers": [], "reason": "Not analysed."}
    speakers = [
        {
            "id": speaker.get("id"),
            "label": speaker.get("label"),
            "duration": speaker.get("duration"),
            "segments": speaker.get("segments"),
            "confidence": speaker.get("confidence"),
            "face_track": speaker.get("face_track"),
            "face_confidence": speaker.get("face_confidence"),
        }
        for speaker in result.get("speakers", [])
    ]
    return {
        "engine": result.get("engine", ENGINE),
        "count": len(speakers),
        "speakers": speakers,
        "silhouette": result.get("silhouette"),
        "reason": result.get("reason"),
        "limitations": result.get("limitations"),
    }


def match_speakers_to_faces(
    result: dict[str, Any],
    vision: dict[str, Any] | None,
) -> list[dict[str, Any]]:
    """Associate speaker turns with visible face tracks by time overlap.

    This is co-occurrence evidence ("this face was visible while this speaker was
    talking"), not lip-sync or identity recognition. Confidence falls when more
    than one face is visible, and the value is stored on the speaker.
    """

    frames = (vision or {}).get("frames") or []
    turns = result.get("turns") or []
    speakers = result.get("speakers") or []
    if not frames or not turns or not speakers:
        return []

    face_frames: list[dict[str, Any]] = []
    for frame in frames:
        try:
            time_value = float(frame.get("time", 0.0))
        except (TypeError, ValueError):
            continue
        for face in frame.get("faces") or []:
            track = face.get("track_id")
            if track is None:
                continue
            box = face.get("box") or {}
            try:
                area = float(box.get("width", 0.0)) * float(box.get("height", 0.0))
            except (TypeError, ValueError):
                area = 0.0
            face_frames.append({
                "time": time_value,
                "track": str(track),
                "score": float(face.get("score", 0.0) or 0.0),
                "area": area,
            })

    if not face_frames:
        return []

    matches: list[dict[str, Any]] = []
    for speaker in speakers:
        speaker_turns = [turn for turn in turns if turn.get("speaker") == speaker.get("id")]
        if not speaker_turns:
            continue
        visible = [
            frame for frame in face_frames
            if any(
                float(turn.get("start", 0.0)) - 0.35 <= frame["time"] <= float(turn.get("end", 0.0)) + 0.35
                for turn in speaker_turns
            )
        ]
        if not visible:
            continue

        sample_times = sorted({round(frame["time"], 3) for frame in visible})
        total_samples = max(1, len(sample_times))
        by_track: dict[str, list[dict[str, Any]]] = {}
        for frame in visible:
            by_track.setdefault(frame["track"], []).append(frame)

        ranked: list[tuple[float, str, dict[str, float]]] = []
        for track, items in by_track.items():
            presence = len({round(item["time"], 3) for item in items}) / total_samples
            mean_score = sum(item["score"] for item in items) / len(items)
            mean_area = sum(item["area"] for item in items) / len(items)
            area_weight = min(1.0, mean_area / 0.18)
            combined = 0.55 * presence + 0.30 * mean_score + 0.15 * area_weight
            ranked.append((combined, track, {
                "presence": round(presence, 3),
                "score": round(mean_score, 3),
                "area": round(mean_area, 4),
            }))

        ranked.sort(key=lambda item: item[0], reverse=True)
        if not ranked:
            continue
        best_score, best_track, evidence = ranked[0]
        runner_up = ranked[1][0] if len(ranked) > 1 else 0.0
        margin = best_score - runner_up
        confidence = round(float(np.clip(
            0.35 + 0.45 * best_score + 0.20 * min(1.0, margin * 3.0),
            0.05,
            0.95,
        )), 3)
        if evidence["presence"] < 0.3:
            continue

        speaker["face_track"] = best_track
        speaker["face_confidence"] = confidence
        matches.append({
            "speaker": speaker.get("id"),
            "face_track": best_track,
            "confidence": confidence,
            "evidence": evidence,
            "method": "temporal-cooccurrence",
        })

    return matches
