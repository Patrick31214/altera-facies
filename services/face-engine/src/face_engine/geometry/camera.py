"""Pinhole cameras and rigid poses (OpenCV convention: x right, y down, z forward)."""

from __future__ import annotations

import math
from dataclasses import dataclass

import numpy as np

from face_engine.types import F64

# Model (head) space: y up, z out of the face, x towards the subject's left; metres.
# A camera in front of the face therefore uses this base rotation (180 degrees about x).
FRONT_VIEW_ROTATION: F64 = np.diag([1.0, -1.0, -1.0])

# ARKit cameras look down -Z with y up; converting to the OpenCV camera frame flips y and z.
ARKIT_TO_OPENCV: F64 = np.diag([1.0, -1.0, -1.0])

FULL_FRAME_DIAGONAL_MM = math.hypot(36.0, 24.0)
DEFAULT_FOCAL_35MM = 26.0  # typical main camera of a phone; used only when EXIF and intrinsics are absent


@dataclass(frozen=True)
class Intrinsics:
    fx: float
    fy: float
    cx: float
    cy: float
    width: int
    height: int

    @property
    def K(self) -> F64:  # noqa: N802 - standard notation for the intrinsic matrix
        return np.array([[self.fx, 0.0, self.cx], [0.0, self.fy, self.cy], [0.0, 0.0, 1.0]])

    def scaled(self, factor: float) -> Intrinsics:
        return Intrinsics(
            self.fx * factor,
            self.fy * factor,
            (self.cx + 0.5) * factor - 0.5,
            (self.cy + 0.5) * factor - 0.5,
            round(self.width * factor),
            round(self.height * factor),
        )

    @staticmethod
    def from_matrix(values: list[float] | F64, width: int, height: int, *, column_major: bool) -> Intrinsics:
        m = np.asarray(values, dtype=np.float64).reshape(3, 3)
        if column_major:
            m = m.T
        return Intrinsics(float(m[0, 0]), float(m[1, 1]), float(m[0, 2]), float(m[1, 2]), width, height)

    @staticmethod
    def from_focal_35mm(focal_35mm: float, width: int, height: int) -> Intrinsics:
        diag_px = math.hypot(width, height)
        f = focal_35mm * diag_px / FULL_FRAME_DIAGONAL_MM
        return Intrinsics(f, f, (width - 1) / 2.0, (height - 1) / 2.0, width, height)


@dataclass(frozen=True)
class Pose:
    """Rigid transform from model space to camera space: X_cam = R @ X + t."""

    R: F64
    t: F64

    def apply(self, points: F64) -> F64:
        return np.asarray(points @ self.R.T + self.t, dtype=np.float64)

    def inverse(self) -> Pose:
        return Pose(self.R.T, -self.R.T @ self.t)

    @property
    def camera_center(self) -> F64:
        return np.asarray(-self.R.T @ self.t, dtype=np.float64)

    def matrix(self) -> F64:
        m = np.eye(4)
        m[:3, :3] = self.R
        m[:3, 3] = self.t
        return m


def project(points_cam: F64, K: Intrinsics) -> F64:
    """Project camera-space points to pixel coordinates (x, y) plus depth z as a third column."""
    z = points_cam[:, 2]
    safe = np.where(np.abs(z) < 1e-12, 1e-12, z)
    u = K.fx * points_cam[:, 0] / safe + K.cx
    v = K.fy * points_cam[:, 1] / safe + K.cy
    return np.stack([u, v, z], axis=1)


def backproject(u: F64, v: F64, depth: F64, K: Intrinsics) -> F64:
    x = (u - K.cx) / K.fx * depth
    y = (v - K.cy) / K.fy * depth
    return np.stack([x, y, depth], axis=-1)
