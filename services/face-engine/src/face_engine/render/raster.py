"""Exact z-buffer triangle rasteriser (Numba, deterministic, CPU).

Used for visibility (depth maps), texture-space rasterisation (texel -> surface point) and for rendering
synthetic ground-truth images and depth maps in tests.

Conventions: pixel centres sit at integer coordinates (OpenCV); `screen[:, 0]` is x (column), `screen[:, 1]`
is y (row), `screen[:, 2]` is the camera depth z (> 0, smaller is closer). Barycentrics are perspective-correct
when `perspective=True`.
"""

from __future__ import annotations

from dataclasses import dataclass

import numba
import numpy as np

from face_engine.types import F32, F64, I32


@numba.njit(cache=True, nogil=True)  # type: ignore[misc]
def _raster_kernel(
    sx: np.ndarray,
    sy: np.ndarray,
    sz: np.ndarray,
    faces: np.ndarray,
    height: int,
    width: int,
    perspective: bool,
    tri_out: np.ndarray,
    bary_out: np.ndarray,
    depth_out: np.ndarray,
) -> None:
    for f in range(faces.shape[0]):
        i0 = faces[f, 0]
        i1 = faces[f, 1]
        i2 = faces[f, 2]
        x0 = sx[i0]
        y0 = sy[i0]
        z0 = sz[i0]
        x1 = sx[i1]
        y1 = sy[i1]
        z1 = sz[i1]
        x2 = sx[i2]
        y2 = sy[i2]
        z2 = sz[i2]
        if not (z0 > 0.0 and z1 > 0.0 and z2 > 0.0):
            continue
        area = (x1 - x0) * (y2 - y0) - (x2 - x0) * (y1 - y0)
        if abs(area) < 1e-12:
            continue
        xmin = max(int(np.ceil(min(x0, x1, x2))), 0)
        xmax = min(int(np.floor(max(x0, x1, x2))), width - 1)
        ymin = max(int(np.ceil(min(y0, y1, y2))), 0)
        ymax = min(int(np.floor(max(y0, y1, y2))), height - 1)
        if xmin > xmax or ymin > ymax:
            continue
        inv_area = 1.0 / area
        for py in range(ymin, ymax + 1):
            for px in range(xmin, xmax + 1):
                w0 = ((x1 - px) * (y2 - py) - (x2 - px) * (y1 - py)) * inv_area
                w1 = ((x2 - px) * (y0 - py) - (x0 - px) * (y2 - py)) * inv_area
                w2 = 1.0 - w0 - w1
                if w0 < -1e-9 or w1 < -1e-9 or w2 < -1e-9:
                    continue
                if perspective:
                    q0 = w0 / z0
                    q1 = w1 / z1
                    q2 = w2 / z2
                    s = q0 + q1 + q2
                    z = 1.0 / s
                    b0 = q0 * z
                    b1 = q1 * z
                    b2 = q2 * z
                else:
                    z = w0 * z0 + w1 * z1 + w2 * z2
                    b0 = w0
                    b1 = w1
                    b2 = w2
                if z < depth_out[py, px]:
                    depth_out[py, px] = z
                    tri_out[py, px] = f
                    bary_out[py, px, 0] = b0
                    bary_out[py, px, 1] = b1
                    bary_out[py, px, 2] = b2


@dataclass(frozen=True)
class RasterResult:
    tri: I32
    """(H, W) triangle index per pixel, -1 where empty."""
    bary: F32
    """(H, W, 3) barycentric coordinates of the visible triangle."""
    depth: F32
    """(H, W) camera depth, +inf where empty."""

    @property
    def mask(self) -> np.ndarray:
        return np.asarray(self.tri >= 0)


def rasterize(screen: F64, faces: I32, height: int, width: int, *, perspective: bool = True) -> RasterResult:
    screen = np.ascontiguousarray(screen, dtype=np.float64)
    tri = np.full((height, width), -1, dtype=np.int32)
    bary = np.zeros((height, width, 3), dtype=np.float32)
    depth = np.full((height, width), np.inf, dtype=np.float32)
    _raster_kernel(
        np.ascontiguousarray(screen[:, 0]),
        np.ascontiguousarray(screen[:, 1]),
        np.ascontiguousarray(screen[:, 2]),
        np.ascontiguousarray(faces, dtype=np.int64),
        int(height),
        int(width),
        bool(perspective),
        tri,
        bary,
        depth,
    )
    return RasterResult(tri, bary, depth)


def warm_up() -> None:
    """Compile the kernel ahead of the first job (Numba caches the machine code on disk)."""
    screen = np.array([[0.0, 0.0, 1.0], [3.0, 0.0, 1.0], [0.0, 3.0, 1.0]])
    rasterize(screen, np.array([[0, 1, 2]], dtype=np.int32), 4, 4)
    rasterize(screen, np.array([[0, 1, 2]], dtype=np.int32), 4, 4, perspective=False)
