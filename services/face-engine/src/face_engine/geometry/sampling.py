"""Scattered bilinear sampling of images (any size, any channel count)."""

from __future__ import annotations

import numpy as np

from face_engine.types import F64


def bilinear(image: np.ndarray, x: F64, y: F64) -> F64:
    """Sample `image` (H, W[, C]) at pixel coordinates (x = column, y = row); edges are clamped.

    NaN values in float images propagate to the samples that touch them.
    """
    img = np.asarray(image)
    h, w = img.shape[:2]
    xc = np.clip(np.asarray(x, dtype=np.float64), 0.0, w - 1.0)
    yc = np.clip(np.asarray(y, dtype=np.float64), 0.0, h - 1.0)
    x0 = np.floor(xc).astype(np.int64)
    y0 = np.floor(yc).astype(np.int64)
    x1 = np.minimum(x0 + 1, w - 1)
    y1 = np.minimum(y0 + 1, h - 1)
    fx = xc - x0
    fy = yc - y0
    if img.ndim == 3:
        fx = fx[:, None]
        fy = fy[:, None]
    a = img[y0, x0].astype(np.float64)
    b = img[y0, x1].astype(np.float64)
    c = img[y1, x0].astype(np.float64)
    d = img[y1, x1].astype(np.float64)
    top = a + (b - a) * fx
    bottom = c + (d - c) * fx
    return np.asarray(top + (bottom - top) * fy)
