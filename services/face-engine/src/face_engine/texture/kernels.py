"""Numba kernels for per-texel projection (parallel over texels, deterministic: no reductions across texels)."""

from __future__ import annotations

import numba
import numpy as np


@numba.njit(cache=True, parallel=True, nogil=True)  # type: ignore[misc]
def project_texels(
    rows: np.ndarray,
    cols: np.ndarray,
    tri_v: np.ndarray,
    bary: np.ndarray,
    cam: np.ndarray,
    normals: np.ndarray,
    fx: float,
    fy: float,
    cx: float,
    cy: float,
    width: int,
    height: int,
    zmin: np.ndarray,
    zscale: float,
    depth_tol: float,
    min_cos: float,
    map_x: np.ndarray,
    map_y: np.ndarray,
    weight: np.ndarray,
) -> None:
    """For each covered texel: its pixel position in the view and a visibility/obliquity weight."""
    zh = zmin.shape[0]
    zw = zmin.shape[1]
    for i in numba.prange(rows.shape[0]):
        r = rows[i]
        c = cols[i]
        a = tri_v[i, 0]
        b = tri_v[i, 1]
        d = tri_v[i, 2]
        w0 = bary[i, 0]
        w1 = bary[i, 1]
        w2 = bary[i, 2]
        px = w0 * cam[a, 0] + w1 * cam[b, 0] + w2 * cam[d, 0]
        py = w0 * cam[a, 1] + w1 * cam[b, 1] + w2 * cam[d, 1]
        pz = w0 * cam[a, 2] + w1 * cam[b, 2] + w2 * cam[d, 2]
        nx = w0 * normals[a, 0] + w1 * normals[b, 0] + w2 * normals[d, 0]
        ny = w0 * normals[a, 1] + w1 * normals[b, 1] + w2 * normals[d, 1]
        nz = w0 * normals[a, 2] + w1 * normals[b, 2] + w2 * normals[d, 2]
        map_x[r, c] = -1.0
        map_y[r, c] = -1.0
        weight[r, c] = 0.0
        if pz <= 1e-6:
            continue
        u = fx * px / pz + cx
        v = fy * py / pz + cy
        map_x[r, c] = u
        map_y[r, c] = v
        if u < 0.0 or v < 0.0 or u > width - 1 or v > height - 1:
            continue
        zi = int(np.floor((v + 0.5) * zscale - 0.5 + 0.5))
        zj = int(np.floor((u + 0.5) * zscale - 0.5 + 0.5))
        zi = min(max(zi, 0), zh - 1)
        zj = min(max(zj, 0), zw - 1)
        if pz > zmin[zi, zj] + depth_tol + 0.01 * pz:
            continue
        nn = np.sqrt(nx * nx + ny * ny + nz * nz)
        pn = np.sqrt(px * px + py * py + pz * pz)
        if nn < 1e-12 or pn < 1e-12:
            continue
        cos = -(nx * px + ny * py + nz * pz) / (nn * pn)
        t = (cos - min_cos) / (1.0 - min_cos)
        if t <= 0.0:
            continue
        if t > 1.0:
            t = 1.0
        border = min(min(u, v), min(width - 1 - u, height - 1 - v))
        fb = border / 8.0
        if fb > 1.0:
            fb = 1.0
        weight[r, c] = t * t * fb
