"""MediaPipe face-mesh landmark detection (Apache-2.0, models shipped inside the `mediapipe` wheel).

No network access: the legacy FaceMesh solution loads its TFLite graphs from the installed package.
"""

from __future__ import annotations

import threading
from dataclasses import dataclass
from typing import Any

import cv2
import numpy as np

from face_engine.landmarks.canonical import N_WITH_IRIS
from face_engine.types import F64, U8, Arr

DETECTION_MAX_SIDE = 1920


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
    """Thread-safe wrapper; one MediaPipe graph per process."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._mesh: Any = None

    def _graph(self) -> Any:
        if self._mesh is None:
            import mediapipe as mp  # noqa: PLC0415 - heavy import, loaded on first use only

            self._mesh = mp.solutions.face_mesh.FaceMesh(
                static_image_mode=True,
                max_num_faces=3,
                refine_landmarks=True,
                min_detection_confidence=0.5,
                min_tracking_confidence=0.5,
            )
        return self._mesh

    def detect(self, image_rgb: U8) -> list[DetectedFace]:
        h, w = image_rgb.shape[:2]
        scale = min(1.0, DETECTION_MAX_SIDE / max(h, w))
        img: Arr = image_rgb
        if scale < 1.0:
            img = np.asarray(
                cv2.resize(image_rgb, (round(w * scale), round(h * scale)), interpolation=cv2.INTER_AREA)
            )
        with self._lock:
            result = self._graph().process(np.ascontiguousarray(img))
        faces: list[DetectedFace] = []
        for lms in result.multi_face_landmarks or []:
            pts = np.array([[p.x, p.y, p.z] for p in lms.landmark], dtype=np.float64)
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
            if self._mesh is not None:
                self._mesh.close()
                self._mesh = None


_DETECTOR: LandmarkDetector | None = None
_DETECTOR_LOCK = threading.Lock()


def detector() -> LandmarkDetector:
    global _DETECTOR  # noqa: PLW0603 - process-wide singleton
    with _DETECTOR_LOCK:
        if _DETECTOR is None:
            _DETECTOR = LandmarkDetector()
        return _DETECTOR
