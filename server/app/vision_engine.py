from __future__ import annotations

import os
from collections.abc import Callable
from pathlib import Path
from typing import Any

import cv2
import mediapipe as mp
import numpy as np
import onnxruntime as ort


VISION_DIR = Path(os.getenv(
    "CLIP_VISION_DIR",
    str(Path(__file__).resolve().parents[1] / "models" / "vision")
))

YOLO_MODEL = VISION_DIR / "yolox_nano.onnx"
FACE_MODEL = VISION_DIR / "face_detector.tflite"

INPUT_SIZE = 416
CONF_THRESHOLD = 0.30
NMS_THRESHOLD = 0.45
MAX_FRAMES = 60
SAMPLE_INTERVAL = 1.0

COCO_CLASSES = [
    "person", "bicycle", "car", "motorcycle", "airplane",
    "bus", "train", "truck", "boat", "traffic light",
    "fire hydrant", "stop sign", "parking meter", "bench",
    "bird", "cat", "dog", "horse", "sheep", "cow",
    "elephant", "bear", "zebra", "giraffe", "backpack",
    "umbrella", "handbag", "tie", "suitcase", "frisbee",
    "skis", "snowboard", "sports ball", "kite", "baseball bat",
    "baseball glove", "skateboard", "surfboard", "tennis racket",
    "bottle", "wine glass", "cup", "fork", "knife", "spoon",
    "bowl", "banana", "apple", "sandwich", "orange", "broccoli",
    "carrot", "hot dog", "pizza", "donut", "cake", "chair",
    "couch", "potted plant", "bed", "dining table", "toilet",
    "tv", "laptop", "mouse", "remote", "keyboard", "cell phone",
    "microwave", "oven", "toaster", "sink", "refrigerator",
    "book", "clock", "vase", "scissors", "teddy bear",
    "hair drier", "toothbrush"
]


def _sigmoid(x: np.ndarray) -> np.ndarray:
    x = np.clip(x, -50, 50)
    return 1.0 / (1.0 + np.exp(-x))


def _iou(a: list[float], b: list[float]) -> float:
    x1 = max(a[0], b[0])
    y1 = max(a[1], b[1])
    x2 = min(a[2], b[2])
    y2 = min(a[3], b[3])

    intersection = max(0.0, x2 - x1) * max(0.0, y2 - y1)

    area_a = max(0.0, a[2] - a[0]) * max(0.0, a[3] - a[1])
    area_b = max(0.0, b[2] - b[0]) * max(0.0, b[3] - b[1])

    return intersection / max(area_a + area_b - intersection, 1e-6)


def _nms(detections: list[dict], threshold: float) -> list[dict]:
    kept = []

    for class_id in set(d["class_id"] for d in detections):
        candidates = [
            d for d in detections if d["class_id"] == class_id
        ]
        candidates.sort(key=lambda d: d["score"], reverse=True)

        while candidates:
            best = candidates.pop(0)
            kept.append(best)

            candidates = [
                item for item in candidates
                if _iou(best["box"], item["box"]) < threshold
            ]

    return kept


def _letterbox(frame: np.ndarray):
    height, width = frame.shape[:2]

    ratio = min(
        INPUT_SIZE / width,
        INPUT_SIZE / height
    )

    new_width = int(round(width * ratio))
    new_height = int(round(height * ratio))

    resized = cv2.resize(
        frame,
        (new_width, new_height),
        interpolation=cv2.INTER_LINEAR
    )

    canvas = np.full(
        (INPUT_SIZE, INPUT_SIZE, 3),
        114,
        dtype=np.uint8
    )

    canvas[:new_height, :new_width] = resized

    tensor = np.transpose(
        canvas.astype(np.float32),
        (2, 0, 1)
    )[None, ...]

    return tensor, ratio


def _decode_yolox(
    raw: np.ndarray,
    ratio: float,
    width: int,
    height: int,
    input_size: int = INPUT_SIZE,
    conf_threshold: float = CONF_THRESHOLD,
) -> list[dict]:
    """Turns one YOLOX output tensor into pixel-space detections.

    Pure (no session) so it can be tested with synthetic tensors. The anchor
    grids are derived from the input size and strides instead of assuming one
    specific model file, and the class count comes from the tensor itself.
    """

    if raw.ndim == 3:
        raw = raw[0]
    if raw.ndim != 2 or raw.shape[1] < 6:
        raise RuntimeError(f"Unexpected YOLOX output shape: {raw.shape}")

    grids = []
    strides = []

    for stride in (8, 16, 32):
        grid_size = input_size // stride
        yv, xv = np.meshgrid(
            np.arange(grid_size),
            np.arange(grid_size),
            indexing="ij"
        )

        grid = np.stack((xv, yv), axis=-1).reshape(-1, 2)
        grids.append(grid)
        strides.append(
            np.full((len(grid), 1), stride)
        )

    grid = np.concatenate(grids, axis=0).astype(np.float32)
    stride = np.concatenate(strides, axis=0).astype(np.float32)

    if raw.shape[0] != grid.shape[0]:
        raise RuntimeError(
            f"YOLOX anchors ({raw.shape[0]}) do not match the {input_size}px grid ({grid.shape[0]})."
        )

    raw = raw.copy()
    raw[:, :2] = (raw[:, :2] + grid) * stride
    raw[:, 2:4] = np.exp(
        np.clip(raw[:, 2:4], -10, 10)
    ) * stride

    # This exported YOLOX graph already applies sigmoid to objectness and class
    # scores (verified: every value is within [0, 1]), so they are multiplied as-is.
    probabilities = raw[:, 4:]
    scores = probabilities[:, :1] * probabilities[:, 1:]

    class_ids = np.argmax(scores, axis=1)
    confidence = scores[
        np.arange(len(scores)), class_ids
    ]

    valid = confidence >= conf_threshold

    boxes = raw[valid, :4]
    confidence = confidence[valid]
    class_ids = class_ids[valid]

    detections = []

    for box, score, class_id in zip(
        boxes, confidence, class_ids
    ):
        class_index = int(class_id)
        if class_index >= len(COCO_CLASSES):
            continue

        cx, cy, bw, bh = box

        x1 = (cx - bw / 2) / ratio
        y1 = (cy - bh / 2) / ratio
        x2 = (cx + bw / 2) / ratio
        y2 = (cy + bh / 2) / ratio

        x1 = float(np.clip(x1, 0, width))
        y1 = float(np.clip(y1, 0, height))
        x2 = float(np.clip(x2, 0, width))
        y2 = float(np.clip(y2, 0, height))

        if x2 <= x1 or y2 <= y1:
            continue

        detections.append({
            "class_id": class_index,
            "label": COCO_CLASSES[class_index],
            "score": float(score),
            "box": [x1, y1, x2, y2]
        })

    return detections


class ObjectDetector:
    def __init__(self):
        if not YOLO_MODEL.exists():
            raise FileNotFoundError(
                f"YOLOX model not found: {YOLO_MODEL}"
            )

        self.session = ort.InferenceSession(
            str(YOLO_MODEL),
            providers=["CPUExecutionProvider"]
        )

        self.input_name = self.session.get_inputs()[0].name

    def detect(self, frame: np.ndarray) -> list[dict]:
        height, width = frame.shape[:2]

        tensor, ratio = _letterbox(frame)

        raw = self.session.run(
            None,
            {self.input_name: tensor}
        )[0]

        detections = _decode_yolox(raw, ratio, width, height)
        return _nms(detections, NMS_THRESHOLD)[:30]


class FaceDetector:
    def __init__(self):
        if not FACE_MODEL.exists():
            raise FileNotFoundError(
                f"MediaPipe model not found: {FACE_MODEL}"
            )

        options = mp.tasks.vision.FaceDetectorOptions(
            base_options=mp.tasks.BaseOptions(
                model_asset_path=str(FACE_MODEL)
            ),
            running_mode=mp.tasks.vision.RunningMode.IMAGE,
            min_detection_confidence=0.5
        )

        self.detector = (
            mp.tasks.vision.FaceDetector.create_from_options(
                options
            )
        )

    def detect(self, frame: np.ndarray) -> list[dict]:
        height, width = frame.shape[:2]

        rgb = cv2.cvtColor(frame, cv2.COLOR_BGR2RGB)

        image = mp.Image(
            image_format=mp.ImageFormat.SRGB,
            data=rgb
        )

        result = self.detector.detect(image)
        faces = []

        for detection in result.detections:
            bbox = detection.bounding_box

            x1 = max(0, bbox.origin_x)
            y1 = max(0, bbox.origin_y)
            x2 = min(width, x1 + bbox.width)
            y2 = min(height, y1 + bbox.height)

            if x2 <= x1 or y2 <= y1:
                continue

            score = float(detection.categories[0].score)

            faces.append({
                "score": score,
                "box": [
                    float(x1), float(y1),
                    float(x2), float(y2)
                ]
            })

        return faces

    def close(self):
        self.detector.close()


def _center(box: list[float]) -> tuple[float, float]:
    return ((box[0] + box[2]) / 2, (box[1] + box[3]) / 2)


def _box_scale(box: list[float]) -> float:
    return max(1.0, ((box[2] - box[0]) + (box[3] - box[1])) / 2)


def _match_score(detection: dict, old: dict) -> tuple[float, float, float]:
    """Returns (rank, iou, normalized center distance) for one pair."""

    box = detection["box"]
    old_box = old["box"]
    overlap = _iou(box, old_box)
    (cx, cy), (ox, oy) = _center(box), _center(old_box)
    scale = max(_box_scale(box), _box_scale(old_box))
    distance = ((cx - ox) ** 2 + (cy - oy) ** 2) ** 0.5 / scale
    # IoU dominates when boxes overlap; near boxes still match a moving subject.
    rank = overlap + 0.5 * max(0.0, 1.0 - min(distance, 2.0))
    return rank, overlap, distance


def _associate(
    detections: list[dict],
    previous: list[dict],
    next_id: int,
    iou_threshold: float,
    max_distance: float,
    require_class: bool,
) -> tuple[list[dict], int]:
    """Greedy one-to-one association by IoU, then by normalized center distance."""

    pairs = []
    for detection_index, detection in enumerate(detections):
        for previous_index, old in enumerate(previous):
            if require_class and detection.get("class_id") != old.get("class_id"):
                continue
            rank, overlap, distance = _match_score(detection, old)
            if overlap < iou_threshold and distance > max_distance:
                continue
            pairs.append((rank, detection_index, previous_index))

    pairs.sort(reverse=True)
    used_detections: set[int] = set()
    used_previous: set[int] = set()
    assigned: dict[int, int] = {}

    for _rank, detection_index, previous_index in pairs:
        if detection_index in used_detections or previous_index in used_previous:
            continue
        used_detections.add(detection_index)
        used_previous.add(previous_index)
        assigned[detection_index] = previous_index

    for index, detection in enumerate(detections):
        if index in assigned:
            detection["track_id"] = previous[assigned[index]]["track_id"]
        else:
            detection["track_id"] = next_id
            next_id += 1

    return detections, next_id


def _assign_track_ids(
    detections: list[dict],
    previous: list[dict],
    next_id: int,
    threshold: float = 0.25
):
    return _associate(detections, previous, next_id, threshold, 1.0, True)


def _assign_face_ids(
    detections: list[dict],
    previous: list[dict],
    next_id: int
):
    # Faces have no class id; a face may move a whole box between samples.
    return _associate(detections, previous, next_id, 0.20, 1.4, False)


def _normalized_box(box, width, height):
    x1, y1, x2, y2 = box

    return {
        "x": round(x1 / width, 6),
        "y": round(y1 / height, 6),
        "width": round((x2 - x1) / width, 6),
        "height": round((y2 - y1) / height, 6)
    }


def analyze_video(
    video_path: str | Path,
    sample_interval: float = SAMPLE_INTERVAL,
    max_frames: int = MAX_FRAMES,
    on_progress: Callable[[int, int], None] | None = None,
) -> dict[str, Any]:

    path = Path(video_path)

    if not path.exists():
        raise FileNotFoundError(str(path))

    cap = cv2.VideoCapture(str(path))

    if not cap.isOpened():
        raise RuntimeError("Could not open video for vision analysis.")

    fps = cap.get(cv2.CAP_PROP_FPS)
    frame_count = cap.get(cv2.CAP_PROP_FRAME_COUNT)

    if fps <= 0 or frame_count <= 0:
        cap.release()
        raise RuntimeError("Could not read video frame information.")

    duration = frame_count / fps
    interval = max(0.5, float(sample_interval))

    missing = [path.name for path in (YOLO_MODEL, FACE_MODEL) if not path.exists()]
    if missing:
        cap.release()
        return {
            "engine": "unavailable",
            "reason": (
                f"Vision models not found in {VISION_DIR}: {', '.join(missing)}. "
                "Clips are still rendered from the transcript; place the models "
                "there or set CLIP_VISION_DIR to enable face/object tracking."
            ),
            "sample_interval": interval,
            "frames_analyzed": 0,
            "duration": round(duration, 3),
            "frames": [],
        }

    detector = ObjectDetector()
    face_detector = FaceDetector()

    frames = []
    previous_objects = []
    previous_faces = []
    previous_gray = None
    previous_hist = None
    scene_changes: list[float] = []

    next_object_id = 1
    next_face_id = 1

    try:
        timestamps = np.arange(
            0,
            duration,
            interval
        )[:max_frames]

        for timestamp in timestamps:
            cap.set(
                cv2.CAP_PROP_POS_MSEC,
                float(timestamp) * 1000
            )

            ok, frame = cap.read()

            if not ok:
                continue

            height, width = frame.shape[:2]

            # Coarse, real frame signals. They are measured on a small grey
            # copy so they stay cheap on the CPU worker; they describe motion
            # and cuts between sampled frames, not optical flow or OCR.
            gray = cv2.cvtColor(frame, cv2.COLOR_BGR2GRAY)
            small = cv2.GaussianBlur(
                cv2.resize(gray, (64, 36), interpolation=cv2.INTER_AREA),
                (3, 3),
                0,
            )
            brightness = float(small.mean()) / 255.0
            contrast = float(small.std()) / 128.0
            motion = 0.0
            scene_change = False
            if previous_gray is not None:
                difference = cv2.absdiff(small, previous_gray)
                # A 10-level mean difference between sampled frames is treated
                # as strong motion for scoring purposes.
                motion = min(1.0, (float(difference.mean()) / 255.0) / 0.10)
                histogram = cv2.calcHist([small], [0], None, [32], [0, 256])
                histogram = cv2.normalize(histogram, histogram, 0, 1, cv2.NORM_MINMAX).flatten()
                if previous_hist is not None:
                    correlation = float(cv2.compareHist(
                        previous_hist, histogram, cv2.HISTCMP_CORREL
                    ))
                    scene_change = bool(correlation < 0.55 and motion > 0.25)
                previous_hist = histogram
            previous_gray = small
            if scene_change:
                scene_changes.append(round(float(timestamp), 3))

            # Run both models sequentially, never concurrently.
            objects = detector.detect(frame)
            faces = face_detector.detect(frame)

            objects, next_object_id = _assign_track_ids(
                objects,
                previous_objects,
                next_object_id
            )

            faces, next_face_id = _assign_face_ids(
                faces,
                previous_faces,
                next_face_id
            )

            for item in objects:
                item["box"] = _normalized_box(
                    item["box"], width, height
                )

            for item in faces:
                item["box"] = _normalized_box(
                    item["box"], width, height
                )

            frames.append({
                "time": round(float(timestamp), 3),
                "width": width,
                "height": height,
                "objects": objects,
                "faces": faces,
                "motion": round(float(motion), 4),
                "scene_change": scene_change,
                "brightness": round(brightness, 4),
                "contrast": round(float(contrast), 4),
            })

            previous_objects = [
                {
                    "class_id": item["class_id"],
                    "track_id": item["track_id"],
                    "box": [
                        item["box"]["x"] * width,
                        item["box"]["y"] * height,
                        (item["box"]["x"] + item["box"]["width"]) * width,
                        (item["box"]["y"] + item["box"]["height"]) * height
                    ]
                }
                for item in objects
            ]

            previous_faces = [
                {
                    "track_id": item["track_id"],
                    "box": [
                        item["box"]["x"] * width,
                        item["box"]["y"] * height,
                        (item["box"]["x"] + item["box"]["width"]) * width,
                        (item["box"]["y"] + item["box"]["height"]) * height
                    ]
                }
                for item in faces
            ]

            if on_progress is not None:
                on_progress(len(frames), len(timestamps))

    finally:
        cap.release()
        face_detector.close()

    return {
        "engine": "YOLOX-Nano + MediaPipe",
        "sample_interval": interval,
        "frames_analyzed": len(frames),
        "duration": round(duration, 3),
        "scene_changes": scene_changes,
        "frames": frames
    }
