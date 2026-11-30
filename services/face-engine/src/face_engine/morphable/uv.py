"""UV layouts.

The FLAME UV layout is used when its template OBJ is configured (`FACE_ENGINE_FLAME_UV_PATH`). Otherwise the
engine builds its own deterministic layout for the model topology ("af-spherical-v1"): an equirectangular map
around the head centre with the seam at the back of the head, plus one square per eyeball.
"""

from __future__ import annotations

from pathlib import Path

import numpy as np

from face_engine.morphable.model import UVLayout
from face_engine.numerics import aligned_copy
from face_engine.types import F64, I32, Arr

LAYOUT_NAME = "af-spherical-v1"
_HEAD_V_RANGE = (0.14, 0.995)
_EYE_SQUARES = ((0.02, 0.005, 0.12), (0.155, 0.005, 0.12))  # (u0, v0, size) for left and right eyes


def _sphere_uv(points: F64, centre: F64) -> tuple[F64, F64]:
    """Azimuth around +y (0 towards +z, the face) and polar angle from +y.

    NumPy's SIMD arctan2/arccos process the elements before the first vector-aligned address on a different code
    path, so their last bits depend on where the arrays happen to be allocated; evaluating them on 64-byte-aligned
    buffers makes the layout identical in every run.
    """
    d = points - centre
    d = d / np.maximum(np.linalg.norm(d, axis=1, keepdims=True), 1e-12)
    x, y, z = aligned_copy(d[:, 0]), aligned_copy(np.clip(d[:, 1], -1.0, 1.0)), aligned_copy(d[:, 2])
    phi = np.arctan2(x, z, out=aligned_copy(np.zeros(len(d))))
    theta = np.arccos(y, out=aligned_copy(np.zeros(len(d))))
    return np.array(phi), np.array(theta)


def build_spherical_layout(vertices: F64, faces: I32, eyeball_mask: Arr, centre: F64) -> UVLayout:
    """Deterministic layout for a head mesh in model space (y up, z out of the face)."""
    n = len(vertices)
    head = ~eyeball_mask
    phi, theta = _sphere_uv(vertices, centre)
    u = 0.5 + phi / (2.0 * np.pi)
    th_head = theta[head]
    t0, t1 = float(th_head.min()), float(th_head.max())
    v_lo, v_hi = _HEAD_V_RANGE
    v = v_hi - (theta - t0) / max(t1 - t0, 1e-9) * (v_hi - v_lo)
    coords = np.stack([u, v], axis=1)

    # Eyeballs: one square each, spherical map around the eyeball centre looking forward.
    eye_ids = _eye_components(vertices, eyeball_mask)
    for k, ids in enumerate(eye_ids[:2]):
        c = vertices[ids].mean(axis=0)
        ephi, etheta = _sphere_uv(vertices[ids], c)
        u0, v0, size = _EYE_SQUARES[k]
        coords[ids, 0] = u0 + (0.5 + ephi / (2.0 * np.pi)) * size
        coords[ids, 1] = v0 + (1.0 - etheta / np.pi) * size

    # Split UVs along the back seam: triangles whose u range wraps get a shifted copy of their vertices.
    uv_list = [coords]
    uv_faces = faces.astype(np.int64).copy()
    tri_u = coords[faces, 0]
    span = tri_u.max(axis=1) - tri_u.min(axis=1)
    is_eye_tri = eyeball_mask[faces].any(axis=1)
    wrap = (span > 0.5) & ~is_eye_tri
    extra: dict[int, int] = {}
    next_index = n
    shifted: list[F64] = []
    for f in np.nonzero(wrap)[0]:
        for k in range(3):
            vid = int(faces[f, k])
            if coords[vid, 0] < 0.5:
                if vid not in extra:
                    extra[vid] = next_index
                    shifted.append(np.array([coords[vid, 0] + 1.0, coords[vid, 1]]))
                    next_index += 1
                uv_faces[f, k] = extra[vid]
    if shifted:
        uv_list.append(np.stack(shifted))
    all_uv = np.concatenate(uv_list)
    # Squeeze the head into u in [0.0, 1.0] after the wrap copies (which live in (1, 1.5]).
    head_ids = np.concatenate([np.nonzero(head)[0], np.arange(n, len(all_uv))])
    u_head = all_uv[head_ids, 0]
    lo, hi = float(u_head.min()), float(u_head.max())
    all_uv[head_ids, 0] = 0.005 + (u_head - lo) / max(hi - lo, 1e-9) * 0.99
    # Keep the eye squares clear of the head region: the head starts at v=0.14 so nothing overlaps.
    return UVLayout(all_uv.astype(np.float64), uv_faces.astype(np.int32), LAYOUT_NAME)


def _eye_components(vertices: F64, eyeball_mask: Arr) -> list[Arr]:
    ids = np.nonzero(eyeball_mask)[0]
    if len(ids) == 0:
        return []
    # Two eyes: split by the sign of x (model space is symmetric about x = 0). Left eye first (+x).
    left = ids[vertices[ids, 0] >= 0]
    right = ids[vertices[ids, 0] < 0]
    return [g for g in (left, right) if len(g)]


def load_obj_uv(path: Path, faces: I32, n_vertices: int) -> UVLayout:
    """Read `vt` and the texture indices of `f` records from an OBJ whose topology must match the model."""
    vts: list[tuple[float, float]] = []
    vcount = 0
    tri_v: list[tuple[int, int, int]] = []
    tri_t: list[tuple[int, int, int]] = []
    with path.open("r", encoding="utf-8", errors="strict") as fh:
        for line in fh:
            parts = line.split()
            if not parts:
                continue
            if parts[0] == "v":
                vcount += 1
            elif parts[0] == "vt":
                vts.append((float(parts[1]), float(parts[2])))
            elif parts[0] == "f":
                if len(parts) != 4:
                    raise ValueError("UV template must be triangulated")
                vi: list[int] = []
                ti: list[int] = []
                for p in parts[1:]:
                    fields = p.split("/")
                    if len(fields) < 2 or not fields[1]:
                        raise ValueError("UV template faces must carry texture indices")
                    vi.append(int(fields[0]) - 1)
                    ti.append(int(fields[1]) - 1)
                tri_v.append((vi[0], vi[1], vi[2]))
                tri_t.append((ti[0], ti[1], ti[2]))
    if vcount != n_vertices:
        raise ValueError(f"UV template has {vcount} vertices, the model has {n_vertices}")
    fv = np.asarray(tri_v, dtype=np.int32)
    if fv.shape != faces.shape or not np.array_equal(fv, faces):
        raise ValueError("UV template faces do not match the model faces")
    coords = np.asarray(vts, dtype=np.float64)
    if coords.min() < -1e-6 or coords.max() > 1 + 1e-6:
        raise ValueError("UV coordinates must lie in [0, 1]")
    return UVLayout(coords, np.asarray(tri_t, dtype=np.int32), "flame2023_open")
