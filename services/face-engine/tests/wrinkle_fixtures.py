"""Rendered faces with procedurally drawn creases of known strength (tests of the wrinkle analysis only)."""

from __future__ import annotations

import numpy as np

from face_engine.fitting.photo_fit import IRIS_DIAMETER_M
from face_engine.geometry.camera import FRONT_VIEW_ROTATION, Intrinsics, Pose
from face_engine.geometry.rotation import rotation_from_euler_yxz_degrees
from face_engine.render.synthetic import render_view

from .helpers import GroundTruthDetector, ground_truth_points, jpeg, model_and_assets, subject, texture

# Expression coefficients of the synthetic model (indices of its expression basis) that make each view.
EXPRESSIONS: dict[str, dict[int, float]] = {
    "neutral": {},
    "frown": {4: 3.5},
    "raise_brows": {3: 2.8},
    "smile": {0: 2.2},
    "squint": {5: 1.1, 6: 1.1},
}
CREASE_DEPTH = 0.45
"""Relative darkening at the centre of a crease of strength 1."""
CREASE_SIGMA_MM = 0.35


def render_expression(view: str, seed: int = 71) -> tuple[np.ndarray, np.ndarray]:
    """(RGB image, 478 ground-truth landmark points) of a frontal photo of the subject making `view`."""
    model, _ = model_and_assets()
    subj = subject(seed, 0.6)
    psi = np.zeros(model.n_expr)
    for k, v in EXPRESSIONS[view].items():
        psi[k] = v
    verts = model.shaped(subj.betas, psi)
    K = Intrinsics.from_focal_35mm(26.0, 1440, 1920)
    pose = Pose(
        FRONT_VIEW_ROTATION @ rotation_from_euler_yxz_degrees(0.0, 2.0, 0.0), np.array([0.0, 0.0, 0.42])
    )
    view_img = render_view(verts, model.faces, model.uv.coords, model.uv.faces, texture(), K, pose)
    return view_img.image.copy(), ground_truth_points(verts, K, pose)


def _segments(region: str, pts: np.ndarray, ppm: float) -> list[tuple[np.ndarray, np.ndarray]]:
    up = np.array([0.0, -1.0])
    if region == "glabella":
        mid = (pts[107, :2] + pts[336, :2]) / 2.0
        bottom = pts[168, 1] - 2.0 * ppm
        top = min(pts[107, 1], pts[336, 1]) - 4.0 * ppm
        return [
            (np.array([mid[0] + dx * ppm, bottom]), np.array([mid[0] + dx * ppm, top])) for dx in (-2.5, 2.5)
        ]
    if region == "forehead":
        brow_top = min(pts[105, 1], pts[334, 1], pts[107, 1], pts[336, 1])
        x0 = pts[105, 0] - 3.0 * ppm
        x1 = pts[334, 0] + 3.0 * ppm
        return [
            (np.array([x0, brow_top - k * 4.5 * ppm]), np.array([x1, brow_top - k * 4.5 * ppm]))
            for k in (2, 3, 4)
        ]
    left = region == "periorbital_left"
    canthus = pts[263, :2] if left else pts[33, :2]
    lateral = np.array([1.0, 0.0]) if left else np.array([-1.0, 0.0])
    out = []
    for ang in (-25.0, 0.0, 25.0):
        a = np.radians(ang)
        d = lateral * np.cos(a) + up * np.sin(a)
        out.append((canthus + d * 4.0 * ppm, canthus + d * 13.0 * ppm))
    return out


def draw_creases(rgb: np.ndarray, pts: np.ndarray, regions: tuple[str, ...], strength: float) -> np.ndarray:
    """Darken thin lines (Gaussian profile) in the given regions; strength 0 leaves the image unchanged."""
    if strength <= 0:
        return rgb
    iris = np.linalg.norm(pts[474, :2] - pts[476, :2])
    ppm = iris / (IRIS_DIAMETER_M * 1000.0)
    h, w = rgb.shape[:2]
    ys, xs = np.mgrid[0:h, 0:w]
    p = np.stack([xs, ys], axis=-1).astype(np.float64)
    shade = np.ones((h, w))
    sigma = CREASE_SIGMA_MM * ppm
    for region in regions:
        for a, b in _segments(region, pts, ppm):
            ab = b - a
            tt = np.clip(((p - a) @ ab) / float(ab @ ab), 0.0, 1.0)
            d = np.linalg.norm(p - (a + tt[..., None] * ab), axis=-1)
            shade *= 1.0 - strength * CREASE_DEPTH * np.exp(-(d**2) / (2 * sigma**2))
    return np.clip(rgb.astype(np.float64) * shade[..., None] + 0.5, 0, 255).astype(np.uint8)


ALL_REGIONS = ("glabella", "forehead", "periorbital_left", "periorbital_right")


def wrinkle_case(strength: float) -> tuple[dict[str, bytes], GroundTruthDetector]:
    """Neutral photo without creases and expression photos with creases of `strength`, plus their detector."""
    det = GroundTruthDetector()
    photos: dict[str, bytes] = {}
    for view in ("neutral", "frown", "raise_brows", "squint"):
        rgb, pts = render_expression(view)
        regions = {
            "neutral": (),
            "frown": ("glabella",),
            "raise_brows": ("forehead",),
            "squint": ("periorbital_left", "periorbital_right"),
        }[view]
        img = draw_creases(rgb, pts, regions, strength)
        data = jpeg(img, quality=97)
        det.register(data, pts)
        photos[view] = data
    return photos, det
