"""Texture baking: project photos (or scan colour frames) into the model's UV layout.

1. For every texel, its surface point on the posed mesh is projected into each view; a z-buffer of the mesh
   decides visibility, the view angle and a feathered image-region mask give a soft weight.
2. Views are colour-matched to the reference view (robust per-channel gain and bias on shared texels).
3. Views are combined with multi-band (Laplacian pyramid) blending, which hides seams between views.
4. Unseen skin texels take the colour of their mirror-image texel when it was seen; whatever is still missing
   is filled by push-pull interpolation blended towards the subject's median skin tone.

All per-texel work runs on dense (N, N) maps with OpenCV remapping (float32), so a 2048 px atlas from three
12 MP photos bakes in about a second on four CPU cores.
"""

from __future__ import annotations

from dataclasses import dataclass

import cv2
import numpy as np

from face_engine.geometry.camera import Intrinsics, Pose, project
from face_engine.geometry.mesh import vertex_normals
from face_engine.morphable.assets import ModelAssets, UVRaster
from face_engine.render.raster import rasterize
from face_engine.texture.fill import multiband_blend, push_pull
from face_engine.texture.kernels import project_texels
from face_engine.types import F32, F64, U8, Arr

MIN_COS = 0.12
DEPTH_TOLERANCE_M = 0.004
SKIN_FILL_DISTANCE = 0.02
"""Distance (fraction of the atlas size) over which filled texels fade to the median skin tone."""


@dataclass(frozen=True)
class BakeView:
    image: U8
    """RGB image."""
    K: Intrinsics
    pose: Pose
    """Model space to camera space (OpenCV)."""
    vertices: F64
    """Posed vertices for this view (model space), model topology."""
    region_mask: Arr | None = None
    """Optional (H, W) bool mask of trustworthy pixels (e.g. the detected face oval)."""
    reference: bool = False


@dataclass(frozen=True)
class BakedTexture:
    rgb: U8
    observed: Arr
    """(N, N) texels covered by at least one view."""
    face_coverage: float
    """Fraction of face-region texels observed directly (not mirrored or filled)."""
    mirrored_fraction: float
    colour_gains: list[list[float]]


def _feather(mask: Arr, width_px: float) -> F32:
    if not mask.any():
        return np.zeros(mask.shape, dtype=np.float32)
    dist = cv2.distanceTransform(mask.astype(np.uint8), cv2.DIST_L2, 5)
    return np.asarray(np.clip(dist / max(width_px, 1.0), 0.0, 1.0), dtype=np.float32)


def _remap(image: Arr, mx: F32, my: F32) -> Arr:
    out = cv2.remap(
        np.asarray(image), mx, my, cv2.INTER_LINEAR, borderMode=cv2.BORDER_CONSTANT, borderValue=(0,)
    )
    return np.asarray(out)


def _view_maps(raster: UVRaster, assets: ModelAssets, view: BakeView) -> tuple[F32, F32]:
    """Colour (N, N, 3) in [0, 1] and weight (N, N) maps of one view."""
    model = assets.model
    size = raster.size
    cam = view.pose.apply(view.vertices)
    scale = min(1.0, 1024.0 / max(view.K.width, view.K.height))
    Kd = view.K.scaled(scale)
    zbuf = rasterize(project(cam, Kd), model.faces, Kd.height, Kd.width).depth
    zbuf = np.where(np.isfinite(zbuf), zbuf, 1e9).astype(np.float32)
    zmin = cv2.erode(zbuf, np.ones((3, 3), np.uint8))  # robust at depth edges

    normals = vertex_normals(cam, model.faces)
    mx = np.full((size, size), -1.0, dtype=np.float32)
    my = np.full((size, size), -1.0, dtype=np.float32)
    weight = np.zeros((size, size), dtype=np.float32)
    project_texels(
        raster.rows,
        raster.cols,
        raster.tri_vertices,
        raster.bary_covered,
        np.ascontiguousarray(cam),
        np.ascontiguousarray(normals),
        float(view.K.fx),
        float(view.K.fy),
        float(view.K.cx),
        float(view.K.cy),
        int(view.K.width),
        int(view.K.height),
        zmin,
        float(scale),
        DEPTH_TOLERANCE_M,
        MIN_COS,
        mx,
        my,
        weight,
    )
    colour = _remap(view.image, mx, my).astype(np.float32) / 255.0
    if view.region_mask is not None:
        feather = _feather(view.region_mask, 0.03 * max(view.K.width, view.K.height))
        weight *= _remap(feather, mx, my)
    return colour, weight


def _gain_bias(src: Arr, ref: Arr, w: Arr) -> tuple[F64, F64]:
    """Robust per-channel affine colour transfer src -> ref (Huber IRLS)."""
    gains = np.ones(3)
    biases = np.zeros(3)
    for c in range(3):
        x, y = src[:, c].astype(np.float64), ref[:, c].astype(np.float64)
        a, bb = 1.0, 0.0
        for _ in range(6):
            r = y - (a * x + bb)
            s = max(float(np.median(np.abs(r))) * 1.4826, 1e-3)
            hw = w * np.minimum(1.0, 1.5 * s / np.maximum(np.abs(r), 1e-12))
            A = np.stack([x, np.ones_like(x)], axis=1) * np.sqrt(hw)[:, None]
            sol, *_ = np.linalg.lstsq(A, y * np.sqrt(hw), rcond=None)
            a, bb = float(np.clip(sol[0], 0.5, 2.0)), float(np.clip(sol[1], -0.3, 0.3))
        gains[c], biases[c] = a, bb
    return gains, biases


def bake_texture(
    assets: ModelAssets, views: list[BakeView], size: int, *, texel_weight: F32 | None = None
) -> BakedTexture:
    """`texel_weight` (N, N) optionally down-weights texels everywhere (e.g. where the geometry was not scanned)."""
    raster = assets.uv_raster(size)
    maps = [_view_maps(raster, assets, v) for v in views]
    if texel_weight is not None:
        maps = [(c, w * texel_weight) for c, w in maps]
    ref_index = next(
        (i for i, v in enumerate(views) if v.reference), int(np.argmax([m[1].sum() for m in maps]))
    )
    ref_c, ref_w = maps[ref_index]
    gains_report: list[list[float]] = []
    colour_maps: list[F32] = []
    weight_maps: list[F32] = []
    feather_sigma = max(size / 512.0, 1.0)
    for i, (c, w) in enumerate(maps):
        if i != ref_index:
            shared = (w > 0.2) & (ref_w > 0.2)
            if int(shared.sum()) >= 200:
                step = max(
                    int(shared.sum()) // 50_000, 1
                )  # a deterministic subsample is plenty for 6 numbers
                gains, biases = _gain_bias(
                    c[shared][::step],
                    ref_c[shared][::step],
                    np.minimum(w, ref_w)[shared][::step].astype(np.float64),
                )
                c = np.clip(c * gains.astype(np.float32) + biases.astype(np.float32), 0.0, 1.0)  # noqa: PLW2901
                gains_report.append([round(float(g), 4) for g in gains])
            else:
                gains_report.append([1.0, 1.0, 1.0])
        else:
            gains_report.append([1.0, 1.0, 1.0])
        valid = w > 1e-3
        wm = cv2.GaussianBlur(w, (0, 0), feather_sigma) * valid
        colour_maps.append(push_pull(c, valid))
        weight_maps.append(wm.astype(np.float32))
    blended, total = multiband_blend(colour_maps, weight_maps, levels=max(3, int(np.log2(size)) - 4))
    observed = total > 1e-3
    result = np.where(observed[..., None], blended, 0.0).astype(np.float32)

    # Mirror fill for unseen texels whose mirror image was seen.
    need = raster.mask & ~observed
    mx = np.where(need, raster.mirror_xy[..., 0], -1.0).astype(np.float32)
    my = np.where(need, raster.mirror_xy[..., 1], -1.0).astype(np.float32)
    mx = np.nan_to_num(mx, nan=-1.0)
    my = np.nan_to_num(my, nan=-1.0)
    src_obs = _remap(observed.astype(np.float32), mx, my) > 0.99
    mirrored = need & src_obs
    mirror_colour = _remap(result, mx, my)
    result = np.where(mirrored[..., None], mirror_colour, result)
    known = observed | mirrored

    face_texels = _face_texel_mask(assets, raster.tri)
    filled = push_pull(result, known)
    skin_ref = known & face_texels
    if skin_ref.any():
        tone = np.median(result[skin_ref], axis=0).astype(np.float32)
        dist = cv2.distanceTransform((~known).astype(np.uint8), cv2.DIST_L2, 5)
        alpha = np.exp(-dist / (SKIN_FILL_DISTANCE * size))[..., None].astype(np.float32)
        filled = np.where(known[..., None], filled, alpha * filled + (1.0 - alpha) * tone)
    rgb = np.clip(filled * 255.0 + 0.5, 0, 255).astype(np.uint8)
    n_face = max(int(face_texels.sum()), 1)
    return BakedTexture(
        rgb=rgb,
        observed=observed,
        face_coverage=float((observed & face_texels).sum() / n_face),
        mirrored_fraction=float((mirrored & face_texels).sum() / n_face),
        colour_gains=gains_report,
    )


def _face_texel_mask(assets: ModelAssets, tri: Arr) -> Arr:
    face_tri = assets.face_mask[assets.model.faces].all(axis=1)
    out = np.zeros(tri.shape, dtype=bool)
    covered = tri >= 0
    out[covered] = face_tri[tri[covered]]
    return out
