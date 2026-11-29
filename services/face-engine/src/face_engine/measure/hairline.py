"""Trichion (hairline) estimation for the upper facial third.

The MediaPipe mesh stops on the forehead, below the hairline, so the trichion is found in the frontal image:
walking up the facial midline from the forehead landmarks, the first sustained change from forehead skin colour
(CIE Lab distance) marks the hairline. The pixel is then cast onto the fitted mesh, giving a surface point that
follows the head. When no hairline is visible (bald, covered by hair or a cap), nothing is invented: the
measurement falls back to the forehead landmark and says so.
"""

from __future__ import annotations

from dataclasses import dataclass

import cv2
import numpy as np

from face_engine.geometry.camera import Intrinsics, Pose
from face_engine.types import F64, U8, Arr

SKIN_DELTA_E = 16.0
SUSTAIN_FRACTION = 0.05
STRIP_HALF_WIDTH = 4


@dataclass(frozen=True)
class SurfacePoint:
    face_index: int
    bary: F64


def detect_hairline_pixel(image_rgb: U8, landmarks: F64) -> tuple[float, float] | None:
    """Hairline pixel above the forehead on the facial midline, or None when it is not visible."""
    p9, p10, p151, p168 = landmarks[9], landmarks[10], landmarks[151], landmarks[168]
    up = p10 - p168
    norm = float(np.linalg.norm(up))
    if norm < 5.0:
        return None
    up /= norm
    side = np.array([-up[1], up[0]])
    span = float(np.linalg.norm(p10 - p9))
    lab = cv2.cvtColor(image_rgb, cv2.COLOR_RGB2LAB).astype(np.float64)
    h, w = lab.shape[:2]

    def sample(points: F64) -> F64:
        xs = np.clip(np.round(points[:, 0]).astype(np.int64), 0, w - 1)
        ys = np.clip(np.round(points[:, 1]).astype(np.int64), 0, h - 1)
        return np.asarray(lab[ys, xs])

    ref_pts = np.array([p151 + side * k for k in range(-STRIP_HALF_WIDTH, STRIP_HALF_WIDTH + 1)])
    ref = np.median(sample(np.concatenate([ref_pts, ref_pts + up * span * 0.15])), axis=0)
    steps = np.linspace(0.0, 1.8 * span, max(int(1.8 * span), 20))
    start = p10 - up * 0.05 * span
    deltas = []
    for s in steps:
        c = start + up * s
        strip = np.array([c + side * k for k in range(-STRIP_HALF_WIDTH, STRIP_HALF_WIDTH + 1)])
        if (
            strip[:, 0].min() < 0
            or strip[:, 1].min() < 0
            or strip[:, 0].max() > w - 1
            or strip[:, 1].max() > h - 1
        ):
            return None
        deltas.append(float(np.linalg.norm(np.median(sample(strip), axis=0) - ref)))
    d = np.convolve(np.asarray(deltas), np.ones(3) / 3.0, mode="same")
    need = max(int(len(d) * SUSTAIN_FRACTION), 3)
    above = d > SKIN_DELTA_E
    for i in range(len(d) - need):
        if above[i : i + need].all():
            c = start + up * steps[i]
            return float(c[0]), float(c[1])
    return None


def cast_to_mesh(
    pixel: tuple[float, float], K: Intrinsics, pose: Pose, vertices: F64, faces: Arr
) -> SurfacePoint | None:
    """Nearest intersection of the pixel's viewing ray with the posed mesh (Möller-Trumbore, vectorised)."""
    d = np.array([(pixel[0] - K.cx) / K.fx, (pixel[1] - K.cy) / K.fy, 1.0])
    d /= np.linalg.norm(d)
    cam = pose.apply(vertices)
    tri = cam[faces]
    e1 = tri[:, 1] - tri[:, 0]
    e2 = tri[:, 2] - tri[:, 0]
    pvec = np.cross(d[None, :], e2)
    det = (e1 * pvec).sum(axis=1)
    ok = np.abs(det) > 1e-14
    inv = np.where(ok, 1.0 / np.where(ok, det, 1.0), 0.0)
    tvec = -tri[:, 0]
    u = (tvec * pvec).sum(axis=1) * inv
    qvec = np.cross(tvec, e1)
    v = (qvec @ d) * inv
    t = (e2 * qvec).sum(axis=1) * inv
    hit = ok & (u >= 0) & (v >= 0) & (u + v <= 1) & (t > 0)
    if not hit.any():
        return None
    idx = np.nonzero(hit)[0]
    j = idx[int(np.argmin(t[idx]))]
    return SurfacePoint(int(j), np.array([1.0 - u[j] - v[j], u[j], v[j]]))
