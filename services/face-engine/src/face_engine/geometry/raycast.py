"""Exact ray-triangle mesh intersection on a uniform grid (Numba, CPU, deterministic).

Triangles are binned into a uniform grid by their bounding boxes (conservative); each ray walks the grid cells it
crosses (Amanatides-Woo traversal) and tests the triangles of every cell with the Moller-Trumbore algorithm
(two-sided). Traversal stops once the nearest hit found lies before the exit of the current cell, so the answer is
the exact nearest intersection within [t_min, t_max]. Rays are independent, so results do not depend on the
number of threads.

Used to cast texels inward into anatomy structures (AR layer packs) and to transfer a scan texture along the
surface normal (head conversion).
"""

from __future__ import annotations

from dataclasses import dataclass

import numba
import numpy as np

from face_engine.types import F64, I32, I64, Arr

TARGET_TRIANGLES_PER_CELL = 3.0
MAX_GRID_DIM = 192


@dataclass(frozen=True)
class RayHits:
    t: F64
    """(N,) ray parameter of the nearest hit; +inf where the ray hits nothing."""
    face: I64
    """(N,) triangle index, -1 where nothing is hit."""
    bary: F64
    """(N, 3) barycentric coordinates of the hit point in its triangle."""

    @property
    def hit(self) -> Arr:
        return np.asarray(self.face >= 0)


@numba.njit(cache=True, nogil=True)
def _fill_cells(lo_idx: Arr, hi_idx: Arr, dims: Arr, start: Arr, items: Arr) -> None:
    n_cells = dims[0] * dims[1] * dims[2]
    cursor = start[:n_cells].copy()
    for f in range(lo_idx.shape[0]):
        for ix in range(lo_idx[f, 0], hi_idx[f, 0] + 1):
            for iy in range(lo_idx[f, 1], hi_idx[f, 1] + 1):
                for iz in range(lo_idx[f, 2], hi_idx[f, 2] + 1):
                    c = (ix * dims[1] + iy) * dims[2] + iz
                    items[cursor[c]] = f
                    cursor[c] += 1


@numba.njit(cache=True, nogil=True, parallel=True)
def _cast_kernel(
    orig: Arr,
    dirs: Arr,
    t_min: Arr,
    t_max: Arr,
    V: Arr,
    F: Arr,
    lo: Arr,
    cs: Arr,
    dims: Arr,
    start: Arr,
    items: Arr,
    out_t: Arr,
    out_f: Arr,
    out_u: Arr,
    out_v: Arr,
) -> None:
    n = orig.shape[0]
    for r in numba.prange(n):
        o0 = orig[r, 0]
        o1 = orig[r, 1]
        o2 = orig[r, 2]
        d0 = dirs[r, 0]
        d1 = dirs[r, 1]
        d2 = dirs[r, 2]
        t0 = t_min[r]
        t1 = t_max[r]
        # Clip the segment to the grid box (slab test).
        hi0 = lo[0] + cs[0] * dims[0]
        hi1 = lo[1] + cs[1] * dims[1]
        hi2 = lo[2] + cs[2] * dims[2]
        ok = True
        for axis in range(3):
            o = o0 if axis == 0 else (o1 if axis == 1 else o2)
            d = d0 if axis == 0 else (d1 if axis == 1 else d2)
            a = lo[axis]
            b = hi0 if axis == 0 else (hi1 if axis == 1 else hi2)
            if abs(d) < 1e-300:
                if o < a or o > b:
                    ok = False
            else:
                ta = (a - o) / d
                tb = (b - o) / d
                if ta > tb:
                    ta, tb = tb, ta
                t0 = max(t0, ta)
                t1 = min(t1, tb)
        if not ok or t0 > t1:
            continue
        # Start cell.
        px = o0 + d0 * t0
        py = o1 + d1 * t0
        pz = o2 + d2 * t0
        ix = min(max(int(np.floor((px - lo[0]) / cs[0])), 0), dims[0] - 1)
        iy = min(max(int(np.floor((py - lo[1]) / cs[1])), 0), dims[1] - 1)
        iz = min(max(int(np.floor((pz - lo[2]) / cs[2])), 0), dims[2] - 1)
        sx = 1 if d0 > 0 else -1
        sy = 1 if d1 > 0 else -1
        sz = 1 if d2 > 0 else -1
        inf = np.inf
        if abs(d0) < 1e-300:
            tmx = inf
            tdx = inf
        else:
            nb = lo[0] + (ix + (1 if sx > 0 else 0)) * cs[0]
            tmx = (nb - o0) / d0
            tdx = cs[0] / abs(d0)
        if abs(d1) < 1e-300:
            tmy = inf
            tdy = inf
        else:
            nb = lo[1] + (iy + (1 if sy > 0 else 0)) * cs[1]
            tmy = (nb - o1) / d1
            tdy = cs[1] / abs(d1)
        if abs(d2) < 1e-300:
            tmz = inf
            tdz = inf
        else:
            nb = lo[2] + (iz + (1 if sz > 0 else 0)) * cs[2]
            tmz = (nb - o2) / d2
            tdz = cs[2] / abs(d2)
        best = inf
        best_f = -1
        best_u = 0.0
        best_v = 0.0
        while True:
            c = (ix * dims[1] + iy) * dims[2] + iz
            for k in range(start[c], start[c + 1]):
                f = items[k]
                a0 = F[f, 0]
                a1 = F[f, 1]
                a2 = F[f, 2]
                v0x = V[a0, 0]
                v0y = V[a0, 1]
                v0z = V[a0, 2]
                e1x = V[a1, 0] - v0x
                e1y = V[a1, 1] - v0y
                e1z = V[a1, 2] - v0z
                e2x = V[a2, 0] - v0x
                e2y = V[a2, 1] - v0y
                e2z = V[a2, 2] - v0z
                px = d1 * e2z - d2 * e2y
                py = d2 * e2x - d0 * e2z
                pz = d0 * e2y - d1 * e2x
                det = e1x * px + e1y * py + e1z * pz
                if abs(det) < 1e-30:
                    continue
                inv = 1.0 / det
                tx = o0 - v0x
                ty = o1 - v0y
                tz = o2 - v0z
                u = (tx * px + ty * py + tz * pz) * inv
                if u < -1e-12 or u > 1.0 + 1e-12:
                    continue
                qx = ty * e1z - tz * e1y
                qy = tz * e1x - tx * e1z
                qz = tx * e1y - ty * e1x
                v = (d0 * qx + d1 * qy + d2 * qz) * inv
                if v < -1e-12 or u + v > 1.0 + 1e-12:
                    continue
                t = (e2x * qx + e2y * qy + e2z * qz) * inv
                if t < t_min[r] or t > t_max[r]:
                    continue
                if t < best or (t == best and f < best_f):
                    best = t
                    best_f = f
                    best_u = u
                    best_v = v
            t_next = min(tmx, tmy, tmz)
            if best <= t_next or t_next > t1:
                break
            if tmx <= tmy and tmx <= tmz:
                ix += sx
                tmx += tdx
                if ix < 0 or ix >= dims[0]:
                    break
            elif tmy <= tmz:
                iy += sy
                tmy += tdy
                if iy < 0 or iy >= dims[1]:
                    break
            else:
                iz += sz
                tmz += tdz
                if iz < 0 or iz >= dims[2]:
                    break
        if best_f >= 0:
            out_t[r] = best
            out_f[r] = best_f
            out_u[r] = best_u
            out_v[r] = best_v


class TriangleGrid:
    """Triangles binned into a uniform grid by their bounding boxes (CSR cell lists)."""

    def __init__(
        self, vertices: F64, faces: I32 | I64, target_per_cell: float = TARGET_TRIANGLES_PER_CELL
    ) -> None:
        V = np.ascontiguousarray(vertices, dtype=np.float64)
        F = np.ascontiguousarray(faces, dtype=np.int64)
        if F.ndim != 2 or F.shape[1] != 3 or len(F) == 0:
            raise ValueError("a non-empty triangle mesh is required")
        self.vertices = V
        self.faces = F
        tri = V[F]
        tlo = tri.min(axis=1)
        thi = tri.max(axis=1)
        lo = tlo.min(axis=0)
        hi = thi.max(axis=0)
        ext = np.maximum(hi - lo, 1e-9)
        pad = ext * 1e-6 + 1e-9
        lo = lo - pad
        ext = ext + 2 * pad
        cell = float(np.cbrt(np.prod(ext) * target_per_cell / len(F)))
        dims = np.clip(np.ceil(ext / max(cell, 1e-12)), 1, MAX_GRID_DIM).astype(np.int64)
        cs = ext / dims
        lo_idx = np.clip(np.floor((tlo - lo) / cs), 0, dims - 1).astype(np.int64)
        hi_idx = np.clip(np.floor((thi - lo) / cs), 0, dims - 1).astype(np.int64)
        span = hi_idx - lo_idx + 1
        per_tri = span.prod(axis=1)
        n_cells = int(dims.prod())
        counts = np.zeros(n_cells, dtype=np.int64)
        # Count per cell with a vectorised expansion over the (small) per-triangle cell boxes.
        for dx in range(int(span[:, 0].max())):
            for dy in range(int(span[:, 1].max())):
                for dz in range(int(span[:, 2].max())):
                    m = (dx < span[:, 0]) & (dy < span[:, 1]) & (dz < span[:, 2])
                    if not m.any():
                        continue
                    c = ((lo_idx[m, 0] + dx) * dims[1] + (lo_idx[m, 1] + dy)) * dims[2] + (lo_idx[m, 2] + dz)
                    counts += np.bincount(c, minlength=n_cells)
        start = np.zeros(n_cells + 1, dtype=np.int64)
        np.cumsum(counts, out=start[1:])
        items = np.zeros(int(per_tri.sum()), dtype=np.int64)
        _fill_cells(lo_idx, hi_idx, dims, start, items)
        self.lo = lo
        self.cs = cs
        self.dims = dims
        self.start = start
        self.items = items


class RayCaster:
    """Nearest ray hits against one fixed triangle mesh."""

    def __init__(self, vertices: F64, faces: I32 | I64) -> None:
        grid = TriangleGrid(vertices, faces)
        self.vertices = grid.vertices
        self.faces = grid.faces
        self._lo = grid.lo
        self._cs = grid.cs
        self._dims = grid.dims
        self._start = grid.start
        self._items = grid.items

    def cast(self, origins: F64, directions: F64, t_max: float | F64, t_min: float | F64 = 0.0) -> RayHits:
        o = np.ascontiguousarray(origins, dtype=np.float64).reshape(-1, 3)
        d = np.ascontiguousarray(directions, dtype=np.float64).reshape(-1, 3)
        n = len(o)
        tmin = np.ascontiguousarray(np.broadcast_to(np.asarray(t_min, dtype=np.float64), (n,)))
        tmax = np.ascontiguousarray(np.broadcast_to(np.asarray(t_max, dtype=np.float64), (n,)))
        out_t = np.full(n, np.inf)
        out_f = np.full(n, -1, dtype=np.int64)
        out_u = np.zeros(n)
        out_v = np.zeros(n)
        if n:
            _cast_kernel(
                o,
                d,
                tmin,
                tmax,
                self.vertices,
                self.faces,
                self._lo,
                self._cs,
                self._dims,
                self._start,
                self._items,
                out_t,
                out_f,
                out_u,
                out_v,
            )
        bary = np.stack([1.0 - out_u - out_v, out_u, out_v], axis=1)
        bary[out_f < 0] = 0.0
        return RayHits(out_t, out_f, bary)

    def cast_both_ways(self, origins: F64, directions: F64, max_distance: float) -> tuple[RayHits, F64]:
        """Nearest hit along +direction or -direction within `max_distance`; returns (hits, signed t)."""
        fwd = self.cast(origins, directions, max_distance)
        bwd = self.cast(origins, -np.asarray(directions), max_distance)
        use_b = bwd.t < fwd.t
        t = np.where(use_b, -bwd.t, fwd.t)
        face = np.where(use_b, bwd.face, fwd.face)
        bary = np.where(use_b[:, None], bwd.bary, fwd.bary)
        return RayHits(np.where(face >= 0, np.abs(t), np.inf), face, bary), np.where(face >= 0, t, np.nan)
