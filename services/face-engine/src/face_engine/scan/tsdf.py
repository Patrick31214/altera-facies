"""Block-sparse truncated signed distance fusion of depth frames (Curless-Levoy running average).

Voxels are only allocated near observed surfaces (4-voxel blocks around depth samples, dilated by one block);
integration is vectorised over those voxels per frame and runs on NumPy or, when available, CuPy.
The fused surface is extracted with marching cubes (scikit-image, BSD-3-Clause).
"""

from __future__ import annotations

from dataclasses import dataclass

import numpy as np
from scipy.ndimage import map_coordinates
from skimage.measure import marching_cubes

from face_engine.device import CPU, Device
from face_engine.types import F32, F64, I32

BLOCK = 4


@dataclass(frozen=True)
class DepthObservation:
    depth: F32
    """(h, w) metres along the viewing axis, NaN where empty."""
    fx: float
    fy: float
    cx: float
    cy: float
    to_camera: F64
    """4x4 transform from the fusion space to the ARKit camera frame (x right, y up, looking down -z)."""


@dataclass
class TSDFVolume:
    voxel: float
    trunc: float
    origin: F64
    dims: tuple[int, int, int]
    tsdf: F32
    """Dense (nx, ny, nz) normalised SDF in [-1, 1]; 1 where unobserved."""
    weight: F32
    _obs: F32 | None = None
    _obs_tsdf: F32 | None = None

    def sample(self, points: F64) -> tuple[F64, F64]:
        """Trilinear signed distance (metres, positive outside) and weight at points.

        Only observed voxels contribute to the distance (normalised convolution), so unobserved space never
        pulls the zero crossing; the weight is the interpolated integration weight.
        """
        if self._obs_tsdf is None:
            obs = (self.weight > 0).astype(np.float32)
            self._obs = obs
            self._obs_tsdf = (self.tsdf * obs).astype(np.float32)
        g = ((np.asarray(points, dtype=np.float64) - self.origin) / self.voxel).T
        num = map_coordinates(self._obs_tsdf, g, order=1, mode="constant", cval=0.0)
        den = map_coordinates(self._obs, g, order=1, mode="constant", cval=0.0)
        wt = map_coordinates(self.weight, g, order=1, mode="constant", cval=0.0)
        sd = np.where(den > 1e-6, num / np.maximum(den, 1e-6), 1.0) * self.trunc
        wt = np.where(den > 0.5, wt, 0.0)
        return np.asarray(sd, dtype=np.float64), np.asarray(wt, dtype=np.float64)

    def extract_mesh(self, min_weight: float = 1.5) -> tuple[F64, I32]:
        mask = self.weight >= min_weight
        if mask.sum() < 64:
            return np.zeros((0, 3)), np.zeros((0, 3), dtype=np.int32)
        verts, faces, _, _ = marching_cubes(  # type: ignore[no-untyped-call]
            self.tsdf, level=0.0, spacing=(self.voxel,) * 3, mask=mask, allow_degenerate=False
        )
        # With the SDF positive outside, scikit-image's default winding already gives outward normals.
        return np.asarray(verts + self.origin, dtype=np.float64), np.asarray(faces, dtype=np.int32)


def backproject_depth(obs: DepthObservation) -> F64:
    """Depth samples of one frame as points in the fusion space."""
    d = obs.depth
    v, u = np.nonzero(np.isfinite(d) & (d > 0))
    z = d[v, u].astype(np.float64)
    x = (u - obs.cx) / obs.fx * z
    y = -(v - obs.cy) / obs.fy * z
    cam = np.stack([x, y, -z, np.ones_like(z)], axis=1)
    to_space = np.linalg.inv(obs.to_camera)
    return np.asarray((cam @ to_space.T)[:, :3])


def clean_depth(depth: F32, max_jump: float = 0.01) -> F32:
    """Remove flying pixels at depth discontinuities (local range above `max_jump`)."""
    import cv2  # noqa: PLC0415

    d = np.where(np.isfinite(depth), depth, np.nan).astype(np.float32)
    hi = cv2.dilate(np.nan_to_num(d, nan=0.0), np.ones((3, 3), np.uint8))
    lo = -cv2.dilate(-np.nan_to_num(d, nan=1e3), np.ones((3, 3), np.uint8))
    bad = (hi - lo) > max_jump
    return np.asarray(np.where(bad, np.nan, d), dtype=np.float32)


def fuse(
    observations: list[DepthObservation],
    bounds_min: F64,
    bounds_max: F64,
    *,
    voxel: float = 0.001,
    trunc: float = 0.004,
    device: Device = CPU,
) -> TSDFVolume:
    pts_all = [p for p in (backproject_depth(o) for o in observations) if len(p)]
    if not pts_all:
        raise ValueError("no depth samples")
    pts = np.concatenate(pts_all)
    inside = np.all((pts >= bounds_min) & (pts <= bounds_max), axis=1)
    pts = pts[inside]
    if len(pts) < 1000:
        raise ValueError("not enough depth samples inside the head volume")
    origin = pts.min(axis=0) - 3 * trunc
    top = pts.max(axis=0) + 3 * trunc
    dims_v = np.ceil((top - origin) / voxel).astype(np.int64) + 1
    dims_v = (dims_v + BLOCK - 1) // BLOCK * BLOCK
    nb = dims_v // BLOCK
    blocks = np.unique(np.floor((pts - origin) / (voxel * BLOCK)).astype(np.int64), axis=0)
    offs = np.stack(np.meshgrid([-1, 0, 1], [-1, 0, 1], [-1, 0, 1], indexing="ij"), -1).reshape(-1, 3)
    blocks = np.unique((blocks[:, None, :] + offs[None, :, :]).reshape(-1, 3), axis=0)
    blocks = blocks[np.all((blocks >= 0) & (blocks < nb), axis=1)]
    local = np.stack(np.meshgrid(*[np.arange(BLOCK)] * 3, indexing="ij"), -1).reshape(-1, 3)
    vox = (blocks[:, None, :] * BLOCK + local[None, :, :]).reshape(-1, 3)
    centres = origin + (vox + 0.0) * voxel

    xp = device.xp
    c = xp.asarray(centres)
    tsdf = xp.ones(len(vox), dtype=xp.float32)
    weight = xp.zeros(len(vox), dtype=xp.float32)
    ones = xp.ones((len(vox), 1))
    ch = xp.concatenate([c, ones], axis=1)
    for o in observations:
        depth = xp.asarray(o.depth)
        h, w = o.depth.shape
        M = xp.asarray(o.to_camera)
        pc = ch @ M.T
        zc = -pc[:, 2]
        front = zc > 1e-3
        u = xp.round(o.fx * pc[:, 0] / xp.where(front, zc, 1.0) + o.cx).astype(xp.int64)
        v = xp.round(-o.fy * pc[:, 1] / xp.where(front, zc, 1.0) + o.cy).astype(xp.int64)
        inb = front & (u >= 0) & (u < w) & (v >= 0) & (v < h)
        d = xp.full(len(vox), xp.nan, dtype=xp.float32)
        d[inb] = depth[v[inb], u[inb]]
        sdf = d - zc
        upd = inb & xp.isfinite(d) & (sdf > -trunc)
        val = xp.clip(sdf / trunc, -1.0, 1.0).astype(xp.float32)
        new_w = weight + upd.astype(xp.float32)
        tsdf = xp.where(upd, (tsdf * weight + val) / xp.maximum(new_w, 1e-6), tsdf).astype(xp.float32)
        weight = new_w
    dense_t = np.ones(tuple(int(x) for x in dims_v), dtype=np.float32)
    dense_w = np.zeros(tuple(int(x) for x in dims_v), dtype=np.float32)
    dense_t[vox[:, 0], vox[:, 1], vox[:, 2]] = device.to_host(tsdf)
    dense_w[vox[:, 0], vox[:, 1], vox[:, 2]] = device.to_host(weight)
    return TSDFVolume(
        voxel, trunc, origin, (int(dims_v[0]), int(dims_v[1]), int(dims_v[2])), dense_t, dense_w
    )
