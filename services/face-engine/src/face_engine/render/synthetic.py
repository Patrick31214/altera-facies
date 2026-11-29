"""Renderer for synthetic ground truth: textured colour images and metric depth maps of a known head.

Used by the test-suite (render heads with known parameters, reconstruct, measure the error in millimetres) and by
`face-engine synth` to produce demonstration inputs. It is never part of a patient reconstruction.
"""

from __future__ import annotations

import itertools
from dataclasses import dataclass

import cv2
import numpy as np

from face_engine.geometry.camera import Intrinsics, Pose, project
from face_engine.geometry.mesh import barycentric_interpolate, points_in_polygon, vertex_normals
from face_engine.geometry.sampling import bilinear
from face_engine.landmarks import canonical as mp
from face_engine.morphable.assets import ModelAssets
from face_engine.morphable.model import MorphableModel
from face_engine.render.raster import RasterResult, rasterize
from face_engine.types import F32, F64, I32, U8, Arr


HAIRLINE_ABOVE_FOREHEAD_M = 0.014
"""Synthetic hairline height above MediaPipe landmark 10 on the midline (ground truth for the trichion)."""


def _inside(points_xy: F64, polygon_xy: F64) -> Arr:
    return points_in_polygon(points_xy, polygon_xy)


def _segment_distance(points: F64, polyline: F64) -> F64:
    best = np.full(len(points), np.inf)
    for a, b in itertools.pairwise(polyline):
        ab = b - a
        t = np.clip(((points - a) @ ab) / max(float(ab @ ab), 1e-18), 0.0, 1.0)
        d = np.linalg.norm(points - (a + t[:, None] * ab), axis=1)
        best = np.minimum(best, d)
    return best


def paint_synthetic_texture(
    model: MorphableModel,
    assets: ModelAssets,
    size: int,
    *,
    skin_rgb: tuple[float, float, float] = (0.80, 0.62, 0.52),
    seed: int = 7,
) -> U8:
    """A face-like albedo texture in the model's UV layout (skin, brows, lips, eyes, nostrils)."""
    raster = assets.uv_raster(size)
    (rows, cols), P = raster.surface_points(model.v_template, model.faces)
    lm = assets.landmarks(model.v_template)
    rng = np.random.default_rng(seed)
    noise = cv2.GaussianBlur(rng.normal(0.0, 1.0, (size, size)).astype(np.float32), (0, 0), size / 64.0)
    noise = noise / max(float(np.abs(noise).max()), 1e-6)
    fine = cv2.GaussianBlur(rng.normal(0.0, 1.0, (size, size)).astype(np.float32), (0, 0), 1.2)
    base = np.asarray(skin_rgb, dtype=np.float64)[None, :] * (
        1.0 + 0.06 * noise[rows, cols, None] + 0.015 * fine[rows, cols, None]
    )
    colour = base.copy()
    front = P[:, 2] > float(lm[:, 2].min()) - 0.01
    xy = P[:, :2]

    for brow in (mp.BROW_LEFT, mp.BROW_RIGHT):
        upper = lm[list(brow[5:])]
        lower = lm[list(brow[:5])]
        d = np.minimum(_segment_distance(P, upper), _segment_distance(P, lower))
        mask = front & (d < 0.0035)
        colour[mask] = colour[mask] * 0.35 + np.array([0.20, 0.13, 0.09]) * 0.65

    lip_poly = lm[list(mp.LIPS_OUTER), :2]
    lips = front & _inside(xy, lip_poly)
    colour[lips] = colour[lips] * 0.45 + np.array([0.70, 0.30, 0.32]) * 0.55
    inner = front & _inside(xy, lm[list(mp.LIPS_INNER), :2])
    colour[inner] = np.array([0.35, 0.12, 0.12])

    for eye, iris_ids in ((mp.EYE_LEFT, (473,)), (mp.EYE_RIGHT, (468,))):
        del iris_ids
        poly = lm[list(eye), :2]
        inside = front & _inside(xy, poly)
        centre = lm[list(eye)].mean(axis=0)
        width = float(np.linalg.norm(lm[eye[0]] - lm[eye[8]]))
        colour[inside] = np.array([0.92, 0.90, 0.88])
        r = np.linalg.norm(xy - centre[:2], axis=1)
        iris = inside & (r < width * 0.21)
        colour[iris] = np.array([0.33, 0.22, 0.14])
        pupil = inside & (r < width * 0.09)
        colour[pupil] = np.array([0.04, 0.04, 0.05])
        lash = front & ~inside & (_segment_distance(P, lm[[*eye[8:], eye[0]]]) < 0.0012)
        colour[lash] = np.array([0.10, 0.07, 0.06])

    for idx in (98, 327):
        c = (lm[idx] + lm[2]) / 2.0
        d = np.linalg.norm((P - c) * np.array([1.0, 1.6, 1.0]), axis=1)
        nostril = d < 0.0035
        colour[nostril] = colour[nostril] * 0.4

    # Hair: everything above a hairline curve that sits HAIRLINE_ABOVE_FOREHEAD_M above the top forehead landmark
    # on the midline and recedes at the temples, plus the back and top of the head.
    top = lm[10]
    hair_y = top[1] + HAIRLINE_ABOVE_FOREHEAD_M + 0.25 * (P[:, 0] / 0.06) ** 2 * 0.02
    hair = (P[:, 1] > hair_y) | ((P[:, 2] < top[2] - 0.11) & (P[:, 1] > lm[234, 1]))
    colour[hair] = np.array([0.16, 0.11, 0.08]) * (1.0 + 0.08 * noise[rows[hair], cols[hair], None])
    tex = np.zeros((size, size, 3), dtype=np.float64)
    tex[rows, cols] = colour
    # Pad the layout so bilinear sampling near seams never reads black.
    covered = raster.mask.astype(np.uint8)
    tex8 = np.clip(tex * 255.0 + 0.5, 0, 255).astype(np.uint8)
    pad = cv2.inpaint(tex8, (1 - covered).astype(np.uint8), 3, cv2.INPAINT_TELEA)
    pad[raster.mask] = tex8[raster.mask]
    return np.asarray(pad, dtype=np.uint8)


@dataclass(frozen=True)
class RenderedView:
    image: U8
    """(H, W, 3) RGB."""
    depth: F32
    """(H, W) metres along the camera z axis, NaN where empty."""
    raster: RasterResult


def sample_texture(texture: U8, uv: F64) -> F64:
    """Bilinear lookup of UV coordinates (OBJ convention) in an RGB texture; returns floats in [0, 1]."""
    n = texture.shape[0]
    return bilinear(texture, uv[:, 0] * n - 0.5, (1.0 - uv[:, 1]) * n - 0.5) / 255.0


def render_view(
    vertices: F64,
    faces: I32,
    uv_coords: F64,
    uv_faces: I32,
    texture: U8,
    K: Intrinsics,
    pose: Pose,
    *,
    light_dir_cam: tuple[float, float, float] = (0.3, -0.4, -1.0),
    ambient: float = 0.45,
    background: tuple[int, int, int] = (128, 128, 128),
) -> RenderedView:
    cam = pose.apply(vertices)
    screen = project(cam, K)
    r = rasterize(screen, faces, K.height, K.width)
    rows, cols = np.nonzero(r.tri >= 0)
    f = r.tri[rows, cols].astype(np.int64)
    b = r.bary[rows, cols].astype(np.float64)
    uv = barycentric_interpolate(uv_coords, uv_faces, f, b)
    albedo = sample_texture(texture, uv)
    normals = vertex_normals(cam, faces)
    n = barycentric_interpolate(normals, faces, f, b)
    n /= np.maximum(np.linalg.norm(n, axis=1, keepdims=True), 1e-12)
    light = np.asarray(light_dir_cam, dtype=np.float64)
    light = -light / np.linalg.norm(light)  # direction towards the light
    shade = ambient + (1.0 - ambient) * np.clip(n @ light, 0.0, 1.0)
    img = np.empty((K.height, K.width, 3), dtype=np.uint8)
    img[:] = np.asarray(background, dtype=np.uint8)
    img[rows, cols] = np.clip(albedo * shade[:, None] * 255.0 + 0.5, 0, 255).astype(np.uint8)
    depth = np.where(np.isfinite(r.depth), r.depth, np.nan).astype(np.float32)
    return RenderedView(img, depth, r)
