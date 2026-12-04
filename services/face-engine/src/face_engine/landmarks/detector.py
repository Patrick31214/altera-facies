"""MediaPipe Face Landmarker detection (Apache-2.0).

The engine uses the MediaPipe Tasks API (`mediapipe` ≥ 1.2) with the Face Landmarker model bundle
(`face_landmarker.task`: face detector, 478-point face mesh with iris, blend shapes), shipped inside this package
under `face_engine/data/mediapipe/` and pinned by SHA-256. No network access: the bundle is read from disk and its
digest is checked before MediaPipe sees it.
"""

from __future__ import annotations

import atexit
import hashlib
import threading
from collections.abc import Callable
from dataclasses import dataclass
from importlib import resources
from typing import Any

import cv2
import numpy as np

from face_engine.landmarks.canonical import N_WITH_IRIS
from face_engine.types import F64, U8, Arr

DETECTION_MAX_SIDE = 1920
MAX_FACES = 3

MODEL_PACKAGE = "face_engine.data.mediapipe"
MODEL_FILE = "face_landmarker.task"
# google-ai-edge "face_landmarker" float16, version 1 (the Face Landmarker v2 bundle with blend shapes).
MODEL_SHA256 = "64184e229b263107bc2b804c6625db1341ff2bb731874b0bcc2fe6544e0bc9ff"


class LandmarkModelError(RuntimeError):
    """The bundled MediaPipe model is missing or is not the pinned file."""


def load_model_bundle() -> bytes:
    """The Face Landmarker bundle, verified against the pinned digest."""
    try:
        data = resources.files(MODEL_PACKAGE).joinpath(MODEL_FILE).read_bytes()
    except (FileNotFoundError, ModuleNotFoundError) as exc:  # pragma: no cover - broken installation
        raise LandmarkModelError(f"MediaPipe model {MODEL_FILE} is missing from the installation") from exc
    digest = hashlib.sha256(data).hexdigest()
    if digest != MODEL_SHA256:
        raise LandmarkModelError(
            f"MediaPipe model {MODEL_FILE} has SHA-256 {digest}; expected {MODEL_SHA256}"
        )
    return data


@dataclass(frozen=True)
class DetectedFace:
    points: F64
    """(478, 3): x, y in full-resolution pixels; z in the same pixel scale (relative depth, MediaPipe)."""

    @property
    def xy(self) -> F64:
        return np.asarray(self.points[:, :2])

    def bbox(self) -> tuple[float, float, float, float]:
        xy = self.points[:468, :2]
        return float(xy[:, 0].min()), float(xy[:, 1].min()), float(xy[:, 0].max()), float(xy[:, 1].max())


class LandmarkDetector:
    """Thread-safe wrapper; one MediaPipe landmarker per process (image mode, CPU delegate)."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._landmarker: Any = None
        self._mp: Any = None

    def _graph(self) -> Any:
        if self._landmarker is None:
            import mediapipe as mp  # noqa: PLC0415 - heavy import, loaded on first use only
            from mediapipe.tasks.python import vision  # noqa: PLC0415
            from mediapipe.tasks.python.core.base_options import BaseOptions  # noqa: PLC0415

            options = vision.FaceLandmarkerOptions(
                base_options=BaseOptions(
                    model_asset_buffer=load_model_bundle(), delegate=BaseOptions.Delegate.CPU
                ),
                running_mode=vision.RunningMode.IMAGE,
                num_faces=MAX_FACES,
                min_face_detection_confidence=0.5,
                min_face_presence_confidence=0.5,
                min_tracking_confidence=0.5,
                output_face_blendshapes=False,
                output_facial_transformation_matrixes=False,
            )
            self._landmarker = vision.FaceLandmarker.create_from_options(options)
            self._mp = mp
        return self._landmarker

    def detect(self, image_rgb: U8) -> list[DetectedFace]:
        h, w = image_rgb.shape[:2]
        scale = min(1.0, DETECTION_MAX_SIDE / max(h, w))
        img: Arr = image_rgb
        if scale < 1.0:
            img = np.asarray(
                cv2.resize(image_rgb, (round(w * scale), round(h * scale)), interpolation=cv2.INTER_AREA)
            )
        with self._lock:
            landmarker = self._graph()
            frame = self._mp.Image(image_format=self._mp.ImageFormat.SRGB, data=np.ascontiguousarray(img))
            result = landmarker.detect(frame)
        faces: list[DetectedFace] = []
        for lms in result.face_landmarks or []:
            pts = np.array([[p.x, p.y, p.z] for p in lms], dtype=np.float64)
            if len(pts) != N_WITH_IRIS:
                continue
            # MediaPipe normalises x by width and y by height (edges at 0 and 1); z uses the width scale.
            # Convert to full-resolution pixels with pixel centres at integer coordinates.
            pts[:, 0] = pts[:, 0] * w - 0.5
            pts[:, 1] = pts[:, 1] * h - 0.5
            pts[:, 2] = pts[:, 2] * w
            faces.append(DetectedFace(pts))
        # Largest face first: deterministic order.
        faces.sort(key=lambda f: -(f.bbox()[2] - f.bbox()[0]) * (f.bbox()[3] - f.bbox()[1]))
        return faces

    def close(self) -> None:
        with self._lock:
            if self._landmarker is not None:
                landmarker, self._landmarker = self._landmarker, None
                try:
                    landmarker.close()
                except RuntimeError:
                    # At interpreter exit MediaPipe's dispatcher pool may already be stopped (its exit hook can
                    # run first, e.g. under pytest); the process is ending and the OS releases the graph. Forget
                    # the native handle so the landmarker's finaliser does not try again on a torn-down runtime.
                    landmarker._handle = None


def _register_close_at_exit(fn: Callable[[], None]) -> None:
    """Release the native landmarker before MediaPipe's dispatcher thread pool is shut down at exit.

    MediaPipe routes every C call through a `ThreadPoolExecutor`; `concurrent.futures` stops those pools from a
    `threading` exit hook, which runs before `atexit`. Closing from a later-registered `threading` exit hook (they
    run in reverse order) releases the graph while the pool still works; `atexit` is the fallback.
    """
    register = getattr(threading, "_register_atexit", None)
    if callable(register):
        try:
            register(fn)
            return
        except RuntimeError:  # pragma: no cover - interpreter already shutting down
            pass
    atexit.register(fn)  # pragma: no cover - Python builds without the threading exit hook


_DETECTOR: LandmarkDetector | None = None
_DETECTOR_LOCK = threading.Lock()


def detector() -> LandmarkDetector:
    global _DETECTOR  # noqa: PLW0603 - process-wide singleton
    with _DETECTOR_LOCK:
        if _DETECTOR is None:
            _DETECTOR = LandmarkDetector()
            _register_close_at_exit(_DETECTOR.close)
        return _DETECTOR
