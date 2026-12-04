"""Triangle-mesh operators: normals, areas, Laplacians, barycentric sampling, exact closest points."""

from __future__ import annotations

from dataclasses import dataclass

import numba
import numpy as np
import scipy.sparse as sp
from scipy.sparse import csgraph

from face_engine.types import F64, I32, I64, Arr


def face_normals(vertices: F64, faces: I32, *, normalize: bool = True) -> F64:
    v0 = vertices[faces[:, 0]]
    n = np.cross(vertices[faces[:, 1]] - v0, vertices[faces[:, 2]] - v0)
    if normalize:
        n = n / np.maximum(np.linalg.norm(n, axis=1, keepdims=True), 1e-20)
    return np.asarray(n, dtype=np.float64)


def face_areas(vertices: F64, faces: I32) -> F64:
    return np.asarray(0.5 * np.linalg.norm(face_normals(vertices, faces, normalize=False), axis=1))


def vertex_normals(vertices: F64, faces: I32) -> F64:
    """Area-weighted vertex normals (unit length)."""
    fn = face_normals(vertices, faces, normalize=False)
    idx = faces.reshape(-1)
    nv = len(vertices)
    n = np.stack([np.bincount(idx, weights=np.repeat(fn[:, c], 3), minlength=nv) for c in range(3)], axis=1)
    return np.asarray(n / np.maximum(np.linalg.norm(n, axis=1, keepdims=True), 1e-20))


def vertex_areas(vertices: F64, faces: I32) -> F64:
    """Barycentric (one-third) vertex areas."""
    a = face_areas(vertices, faces) / 3.0
    return np.asarray(np.bincount(faces.reshape(-1), weights=np.repeat(a, 3), minlength=len(vertices)))


def edges(faces: I32) -> I64:
    e = np.concatenate([faces[:, [0, 1]], faces[:, [1, 2]], faces[:, [2, 0]]]).astype(np.int64)
    e.sort(axis=1)
    return np.asarray(np.unique(e, axis=0), dtype=np.int64)


def uniform_laplacian(n_vertices: int, faces: I32) -> sp.csr_matrix:
    """Graph Laplacian L = D - A (positive semi-definite)."""
    e = edges(faces)
    data = np.ones(len(e) * 2)
    rows = np.concatenate([e[:, 0], e[:, 1]])
    cols = np.concatenate([e[:, 1], e[:, 0]])
    A = sp.csr_matrix((data, (rows, cols)), shape=(n_vertices, n_vertices))
    deg = np.asarray(A.sum(axis=1)).ravel()
    return sp.csr_matrix(sp.diags(deg) - A)


def cotangent_laplacian(vertices: F64, faces: I32) -> sp.csr_matrix:
    """Cotangent Laplacian (positive semi-definite), with clamped weights for robustness."""
    n = len(vertices)
    rows: list[I64] = []
    cols: list[I64] = []
    vals: list[F64] = []
    for k in range(3):
        i = faces[:, k].astype(np.int64)
        j = faces[:, (k + 1) % 3].astype(np.int64)
        o = faces[:, (k + 2) % 3].astype(np.int64)
        u = vertices[i] - vertices[o]
        v = vertices[j] - vertices[o]
        cross = np.linalg.norm(np.cross(u, v), axis=1)
        cot = (u * v).sum(1) / np.maximum(cross, 1e-20)
        w = np.clip(0.5 * cot, 0.0, 1e3)
        rows += [i, j]
        cols += [j, i]
        vals += [w, w]
    W = sp.csr_matrix((np.concatenate(vals), (np.concatenate(rows), np.concatenate(cols))), shape=(n, n))
    return sp.csr_matrix(sp.diags(np.asarray(W.sum(axis=1)).ravel()) - W)


def barycentric_interpolate(values: F64, faces: I32 | I64, face_index: I64, bary: F64) -> F64:
    """Interpolate per-vertex `values` (V, C) at surface samples given by (face, barycentric)."""
    tri = faces[face_index]
    out = (
        values[tri[:, 0]] * bary[:, 0:1] + values[tri[:, 1]] * bary[:, 1:2] + values[tri[:, 2]] * bary[:, 2:3]
    )
    return np.asarray(out, dtype=np.float64)


def closest_point_on_triangles(p: F64, a: F64, b: F64, c: F64) -> tuple[F64, F64]:
    """Closest points on triangles (a, b, c) to points p (all (N, 3)); returns (points, barycentrics)."""
    ab = b - a
    ac = c - a
    ap = p - a
    d1 = (ab * ap).sum(1)
    d2 = (ac * ap).sum(1)
    bp = p - b
    d3 = (ab * bp).sum(1)
    d4 = (ac * bp).sum(1)
    cp = p - c
    d5 = (ab * cp).sum(1)
    d6 = (ac * cp).sum(1)
    vc = d1 * d4 - d3 * d2
    vb = d5 * d2 - d1 * d6
    va = d3 * d6 - d5 * d4

    n = len(p)
    bary = np.zeros((n, 3))
    done = np.zeros(n, dtype=bool)

    def assign(mask: Arr, w: F64) -> None:
        m = mask & ~done
        bary[m] = w[m]
        done[m] = True

    ones = np.ones(n)
    zeros = np.zeros(n)
    assign((d1 <= 0) & (d2 <= 0), np.stack([ones, zeros, zeros], 1))
    assign((d3 >= 0) & (d4 <= d3), np.stack([zeros, ones, zeros], 1))
    with np.errstate(divide="ignore", invalid="ignore"):
        v_ab = d1 / (d1 - d3)
        assign((vc <= 0) & (d1 >= 0) & (d3 <= 0), np.stack([1 - v_ab, v_ab, zeros], 1))
        assign((d6 >= 0) & (d5 <= d6), np.stack([zeros, zeros, ones], 1))
        w_ac = d2 / (d2 - d6)
        assign((vb <= 0) & (d2 >= 0) & (d6 <= 0), np.stack([1 - w_ac, zeros, w_ac], 1))
        w_bc = (d4 - d3) / ((d4 - d3) + (d5 - d6))
        assign((va <= 0) & ((d4 - d3) >= 0) & ((d5 - d6) >= 0), np.stack([zeros, 1 - w_bc, w_bc], 1))
        denom = 1.0 / (va + vb + vc)
    v = vb * denom
    w = vc * denom
    assign(np.ones(n, dtype=bool), np.stack([1 - v - w, v, w], 1))
    bary = np.asarray(np.nan_to_num(bary, nan=1.0 / 3.0), dtype=np.float64)
    pts = np.asarray(a * bary[:, 0:1] + b * bary[:, 1:2] + c * bary[:, 2:3], dtype=np.float64)
    return pts, bary


@dataclass(frozen=True)
class ClosestPoints:
    points: F64
    face_index: I64
    bary: F64
    distance: F64


@numba.njit(cache=True, nogil=True)
def _closest_on_triangle(
    px: float, py: float, pz: float, V: Arr, F: Arr, f: int
) -> tuple[float, float, float]:
    """Barycentrics (Ericson, Real-Time Collision Detection 5.1.5) of the closest point of triangle f to p."""
    i0, i1, i2 = F[f, 0], F[f, 1], F[f, 2]
    ax, ay, az = V[i0, 0], V[i0, 1], V[i0, 2]
    abx, aby, abz = V[i1, 0] - ax, V[i1, 1] - ay, V[i1, 2] - az
    acx, acy, acz = V[i2, 0] - ax, V[i2, 1] - ay, V[i2, 2] - az
    apx, apy, apz = px - ax, py - ay, pz - az
    d1 = abx * apx + aby * apy + abz * apz
    d2 = acx * apx + acy * apy + acz * apz
    if d1 <= 0.0 and d2 <= 0.0:
        return 1.0, 0.0, 0.0
    bpx, bpy, bpz = px - V[i1, 0], py - V[i1, 1], pz - V[i1, 2]
    d3 = abx * bpx + aby * bpy + abz * bpz
    d4 = acx * bpx + acy * bpy + acz * bpz
    if d3 >= 0.0 and d4 <= d3:
        return 0.0, 1.0, 0.0
    vc = d1 * d4 - d3 * d2
    if vc <= 0.0 and d1 >= 0.0 and d3 <= 0.0:
        v = d1 / (d1 - d3)
        return 1.0 - v, v, 0.0
    cpx, cpy, cpz = px - V[i2, 0], py - V[i2, 1], pz - V[i2, 2]
    d5 = abx * cpx + aby * cpy + abz * cpz
    d6 = acx * cpx + acy * cpy + acz * cpz
    if d6 >= 0.0 and d5 <= d6:
        return 0.0, 0.0, 1.0
    vb = d5 * d2 - d1 * d6
    if vb <= 0.0 and d2 >= 0.0 and d6 <= 0.0:
        w = d2 / (d2 - d6)
        return 1.0 - w, 0.0, w
    va = d3 * d6 - d5 * d4
    if va <= 0.0 and (d4 - d3) >= 0.0 and (d5 - d6) >= 0.0:
        w = (d4 - d3) / ((d4 - d3) + (d5 - d6))
        return 0.0, 1.0 - w, w
    denom = va + vb + vc
    if denom == 0.0:
        return 1.0 / 3.0, 1.0 / 3.0, 1.0 / 3.0
    v = vb / denom
    w = vc / denom
    return 1.0 - v - w, v, w


@numba.njit(cache=True, nogil=True, parallel=True)
def _closest_kernel(
    P: Arr, V: Arr, F: Arr, lo: Arr, cs: Arr, dims: Arr, start: Arr, items: Arr,
    out_f: Arr, out_b: Arr, out_d2: Arr,
) -> None:  # fmt: skip
    n = P.shape[0]
    cs_min = min(cs[0], cs[1], cs[2])
    max_ring = max(dims[0], dims[1], dims[2])
    for i in numba.prange(n):
        px, py, pz = P[i, 0], P[i, 1], P[i, 2]
        cx = min(max(int(np.floor((px - lo[0]) / cs[0])), 0), dims[0] - 1)
        cy = min(max(int(np.floor((py - lo[1]) / cs[1])), 0), dims[1] - 1)
        cz = min(max(int(np.floor((pz - lo[2]) / cs[2])), 0), dims[2] - 1)
        best = np.inf
        best_f = -1
        b0 = 1.0
        b1 = 0.0
        b2 = 0.0
        for ring in range(max_ring + 1):
            # Cells of ring k are at least (k - 1) cells away from the query point's cell.
            if best_f >= 0 and ring >= 1:
                gap = (ring - 1) * cs_min
                if best <= gap * gap:
                    break
            for ix in range(cx - ring, cx + ring + 1):
                if ix < 0 or ix >= dims[0]:
                    continue
                for iy in range(cy - ring, cy + ring + 1):
                    if iy < 0 or iy >= dims[1]:
                        continue
                    on_x = ix == cx - ring or ix == cx + ring
                    on_y = iy == cy - ring or iy == cy + ring
                    for iz in range(cz - ring, cz + ring + 1):
                        if iz < 0 or iz >= dims[2]:
                            continue
                        if not (on_x or on_y or iz == cz - ring or iz == cz + ring):
                            continue
                        c = (ix * dims[1] + iy) * dims[2] + iz
                        for k in range(start[c], start[c + 1]):
                            f = items[k]
                            u0, u1, u2 = _closest_on_triangle(px, py, pz, V, F, f)
                            qx = V[F[f, 0], 0] * u0 + V[F[f, 1], 0] * u1 + V[F[f, 2], 0] * u2
                            qy = V[F[f, 0], 1] * u0 + V[F[f, 1], 1] * u1 + V[F[f, 2], 1] * u2
                            qz = V[F[f, 0], 2] * u0 + V[F[f, 1], 2] * u1 + V[F[f, 2], 2] * u2
                            d2 = (qx - px) ** 2 + (qy - py) ** 2 + (qz - pz) ** 2
                            if d2 < best or (d2 == best and f < best_f):
                                best = d2
                                best_f = f
                                b0 = u0
                                b1 = u1
                                b2 = u2
        out_f[i] = best_f
        out_b[i, 0] = b0
        out_b[i, 1] = b1
        out_b[i, 2] = b2
        out_d2[i] = best


class MeshQuery:
    """Exact closest-point queries on a fixed triangle mesh.

    Triangles are binned into a uniform grid; each query searches rings of cells around its own cell until the
    best distance found is below the distance to the next ring, so the answer is exact, not approximate. Ties are
    broken by the lowest triangle index (deterministic, independent of the number of threads).
    """

    def __init__(self, vertices: F64, faces: I32) -> None:
        from face_engine.geometry.raycast import TriangleGrid  # noqa: PLC0415 - avoids an import cycle

        self.vertices = np.asarray(vertices, dtype=np.float64)
        self.faces = np.asarray(faces, dtype=np.int32)
        self._grid = TriangleGrid(self.vertices, self.faces, target_per_cell=2.0)

    def closest(self, points: F64) -> ClosestPoints:
        p = np.ascontiguousarray(np.asarray(points, dtype=np.float64).reshape(-1, 3))
        n = len(p)
        g = self._grid
        out_f = np.full(n, -1, dtype=np.int64)
        out_b = np.zeros((n, 3))
        out_d2 = np.full(n, np.inf)
        if n:
            _closest_kernel(
                p, g.vertices, g.faces, g.lo, g.cs, g.dims, g.start, g.items, out_f, out_b, out_d2
            )
        tri = self.vertices[self.faces[out_f]]
        pts = np.asarray(
            tri[:, 0] * out_b[:, 0:1] + tri[:, 1] * out_b[:, 1:2] + tri[:, 2] * out_b[:, 2:3],
            dtype=np.float64,
        )
        return ClosestPoints(pts, out_f, out_b, np.linalg.norm(pts - p, axis=1))


def farthest_point_sampling(points: F64, count: int, start: int = 0) -> I64:
    """Deterministic farthest-point sampling (indices)."""
    n = len(points)
    count = min(count, n)
    chosen = np.empty(count, dtype=np.int64)
    chosen[0] = start
    dist = np.linalg.norm(points - points[start], axis=1)
    for i in range(1, count):
        nxt = int(np.argmax(dist))
        chosen[i] = nxt
        dist = np.minimum(dist, np.linalg.norm(points - points[nxt], axis=1))
    return chosen


def connected_components(n_vertices: int, faces: I32) -> I64:
    e = edges(faces)
    A = sp.csr_matrix((np.ones(len(e)), (e[:, 0], e[:, 1])), shape=(n_vertices, n_vertices))
    _, labels = csgraph.connected_components(A, directed=False)
    return np.asarray(labels, dtype=np.int64)


def points_in_polygon(points: F64, polygon: F64) -> Arr:
    """Even-odd rule point-in-polygon test for (N, 2) points against a closed (M, 2) polygon."""
    x = points[:, 0][:, None]
    y = points[:, 1][:, None]
    px = polygon[:, 0][None, :]
    py = polygon[:, 1][None, :]
    qx = np.roll(polygon[:, 0], -1)[None, :]
    qy = np.roll(polygon[:, 1], -1)[None, :]
    straddles = (py > y) != (qy > y)
    with np.errstate(divide="ignore", invalid="ignore"):
        x_cross = px + (y - py) * (qx - px) / (qy - py)
    crossings = straddles & (x < x_cross)
    return np.asarray(crossings.sum(axis=1) % 2 == 1)


class SignedDistance:
    """Signed distance to a triangle mesh with angle-weighted pseudo-normals (Bærentzen and Aanæs, 2005).

    The sign is decided by the pseudo-normal of the closest feature (face, edge or vertex), which is correct for
    closed manifold meshes even at creases, where an interpolated vertex normal can point the wrong way.
    Negative values are inside (behind the outward-oriented surface).
    """

    def __init__(self, vertices: F64, faces: I32) -> None:
        self.vertices = np.asarray(vertices, dtype=np.float64)
        self.faces = np.asarray(faces, dtype=np.int64)
        self.query = MeshQuery(self.vertices, self.faces.astype(np.int32))
        tri = self.vertices[self.faces]
        fn = np.cross(tri[:, 1] - tri[:, 0], tri[:, 2] - tri[:, 0])
        self.face_n = fn / np.maximum(np.linalg.norm(fn, axis=1, keepdims=True), 1e-20)
        vn = np.zeros_like(self.vertices)
        for k in range(3):
            a = tri[:, (k + 1) % 3] - tri[:, k]
            b = tri[:, (k + 2) % 3] - tri[:, k]
            cosang = (a * b).sum(1) / np.maximum(np.linalg.norm(a, axis=1) * np.linalg.norm(b, axis=1), 1e-20)
            ang = np.arccos(np.clip(cosang, -1.0, 1.0))
            for c in range(3):
                vn[:, c] += np.bincount(self.faces[:, k], weights=ang * self.face_n[:, c], minlength=len(vn))
        self.vertex_n = vn
        e = np.concatenate([self.faces[:, [0, 1]], self.faces[:, [1, 2]], self.faces[:, [2, 0]]])
        e.sort(axis=1)
        keys = e[:, 0] * len(self.vertices) + e[:, 1]
        uniq, inv = np.unique(keys, return_inverse=True)
        en = np.zeros((len(uniq), 3))
        fn3 = np.concatenate([self.face_n, self.face_n, self.face_n])
        for c in range(3):
            en[:, c] = np.bincount(inv, weights=fn3[:, c], minlength=len(uniq))
        self._edge_keys = uniq
        self._edge_n = en

    def __call__(self, points: F64, eps: float = 1e-6) -> tuple[F64, ClosestPoints]:
        p = np.asarray(points, dtype=np.float64).reshape(-1, 3)
        cp = self.query.closest(p)
        f = self.faces[cp.face_index]
        b = cp.bary
        normal = self.face_n[cp.face_index].copy()
        near_zero = b < eps
        n_zero = near_zero.sum(axis=1)
        vertex_case = n_zero >= 2
        if vertex_case.any():
            k = np.argmax(b[vertex_case], axis=1)
            normal[vertex_case] = self.vertex_n[f[vertex_case, k]]
        edge_case = n_zero == 1
        if edge_case.any():
            zero_k = np.argmax(near_zero[edge_case], axis=1)
            fe = f[edge_case]
            a = fe[np.arange(len(fe)), (zero_k + 1) % 3]
            c = fe[np.arange(len(fe)), (zero_k + 2) % 3]
            keys = np.minimum(a, c) * len(self.vertices) + np.maximum(a, c)
            normal[edge_case] = self._edge_n[np.searchsorted(self._edge_keys, keys)]
        sign = np.where(((p - cp.points) * normal).sum(axis=1) < 0.0, -1.0, 1.0)
        return np.asarray(sign * cp.distance, dtype=np.float64), cp
