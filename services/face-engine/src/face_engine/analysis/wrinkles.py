"""Face AI: dynamic wrinkle scale per region from a neutral photo and expression photos ("ridge-energy-v1").

Method (deterministic, CPU, no learned model; the result is an estimate and the UI labels it "estimativa"):

1. Landmarks (MediaPipe) on every photo. The neutral photo defines a working frame: upright along the eye line, at
   PX_PER_MM pixels per millimetre (scale from the iris diameter, 11.7 mm; from the 63 mm interpupillary average when
   the iris is not measurable, which lowers the confidence).
2. Each expression photo is aligned to the neutral one with the least-squares similarity of stable landmarks (eye
   corners and nose), then resampled into the same frame.
3. Region masks come from each photo's own landmarks: glabella (between the brows, above the nasion), forehead
   (above the brows, below the top of the face oval, glabella excluded) and the periorbital areas (crow's feet:
   3-16 mm lateral of each outer canthus, 9 mm below to 7 mm above it, inside the face oval).
4. Exposure normalisation: local relative contrast (L - mean) / mean with a 4 mm Gaussian mean, which removes the
   global exposure and slow shading.
5. Oriented ridge energy: Hessian eigen-analysis at three scales (0.35, 0.6, 0.9 mm); line strength
   sigma^2 * max(lambda1 - |lambda2|, 0) (dark creases), weighted by the expected crease orientation (vertical lines
   in the glabella, horizontal on the forehead, radial around the outer canthus), maximum over scales, averaged over
   the region's area. score = 1000 x energy.
6. The dynamic increase (expression score - neutral score) is graded 0-4 with the fixed thresholds GRADE_THRESHOLDS
   (calibrated on rendered faces with drawn creases of known strength; an estimate, not a clinical scale).
7. Confidence is "low" (with reasons) when a quality check of a photo used fails, the expected expression is not
   detected, the alignment residual exceeds MAX_ALIGNMENT_RESIDUAL_MM, the scale had to be estimated, or a region
   lies partly outside the photo.
"""

from __future__ import annotations

import math
from collections.abc import Callable
from dataclasses import dataclass
from typing import Any, Final

import cv2
import numpy as np
from skimage.feature import hessian_matrix

from face_engine.analysis.photo import (
    ALIGNMENT_LANDMARKS,
    EXPRESSION_VIEWS,
    _similarity,
    face_axes,
    quality_checks,
)
from face_engine.fitting.photo_fit import IRIS_DIAMETER_M
from face_engine.i18n import t
from face_engine.imaging import DecodedImage, ImageDecodeError, decode_image
from face_engine.landmarks import canonical as mp
from face_engine.landmarks.detector import DetectedFace, detector
from face_engine.quality.gate import ViewLabel, evaluate_photo, iris_diameter_px
from face_engine.types import F32, F64, U8, Arr

Detect = Callable[[U8], list[DetectedFace]]

METHOD: Final = "ridge-energy-v1"
SCALE_TEXT: Final = "0 none … 4 severe"
PX_PER_MM: Final = 4.0
MARGIN_MM: Final = 12.0
SIGMAS_MM: Final = (0.35, 0.6, 0.9)
LOCAL_MEAN_MM: Final = 4.0
ENERGY_SCALE: Final = 1000.0
GRADE_THRESHOLDS: Final = (1.0, 2.5, 4.5, 7.0)
"""Score increase (expression - neutral) at which grades 1, 2, 3 and 4 start."""
MAX_ALIGNMENT_RESIDUAL_MM: Final = 2.5
MIN_REGION_INSIDE: Final = 0.9
EDGE_MARGIN_MM: Final = 2.5
"""Glabella and forehead masks are shrunk by this much so the brows' own edges never count as creases."""
INTERPUPILLARY_MM: Final = 63.0
REGIONS: Final = ("glabella", "forehead", "periorbital_left", "periorbital_right")
REGION_VIEWS: Final[dict[str, tuple[str, ...]]] = {
    "glabella": ("frown",),
    "forehead": ("raise_brows",),
    "periorbital_left": ("squint", "smile"),
    "periorbital_right": ("squint", "smile"),
}
QUALITY_CHECKS_USED: Final = (
    "light",
    "exposure",
    "evenness",
    "sharpness",
    "angle",
    "roll",
    "pitch",
    "framing",
)
GLABELLA: Final = (107, 108, 151, 337, 336, 285, 417, 168, 193, 55)
FOREHEAD: Final = (
    70, 63, 105, 66, 107, 108, 151, 337, 336, 296, 334, 293, 300,
    284, 332, 297, 338, 10, 109, 67, 103, 54,
)  # fmt: skip


class WrinklePhotoError(Exception):
    """A photo could not be used: `reason` is "unreadable" or "no_face"."""

    def __init__(self, photo: str, reason: str) -> None:
        super().__init__(f"{photo}: {reason}")
        self.photo = photo
        self.reason = reason


@dataclass
class _Photo:
    name: str
    image: DecodedImage
    face: DetectedFace
    failed_checks: list[str]


@dataclass(frozen=True)
class _Frame:
    M: F64
    """2x3 neutral photo -> working frame."""
    size: tuple[int, int]
    mm_per_px: float
    scale_estimated: bool


def _load(name: str, data: bytes, view: str, locale: str, find: Detect) -> _Photo:
    try:
        image = decode_image(data)
    except ImageDecodeError as exc:
        raise WrinklePhotoError(name, "unreadable") from exc
    faces = find(image.rgb)
    q = evaluate_photo(ViewLabel.FRONT, image, faces, locale)
    if q.face is None:
        raise WrinklePhotoError(name, "no_face")
    checks = quality_checks(view, image, q, len(faces), locale)
    used = (*QUALITY_CHECKS_USED, "expression")
    failed = [c.id for c in checks if c.id in used and not c.ok]
    return _Photo(name, image, q.face, failed)


def _frame(neutral: _Photo) -> _Frame:
    pts = neutral.face.points[:, :2]
    across, up = face_axes(pts)
    q_yaw = 0.0
    iris = iris_diameter_px(neutral.face, q_yaw)
    if iris:
        mm_per_px = IRIS_DIAMETER_M * 1000.0 / iris
        estimated = False
    else:
        eye_r = pts[list(mp.EYE_RIGHT)].mean(axis=0)
        eye_l = pts[list(mp.EYE_LEFT)].mean(axis=0)
        mm_per_px = INTERPUPILLARY_MM / max(float(np.linalg.norm(eye_l - eye_r)), 1e-9)
        estimated = True
    k = PX_PER_MM * mm_per_px
    R = np.stack([across, -up]) * k
    oval = pts[list(mp.FACE_OVAL)] @ R.T
    lo = oval.min(axis=0) - MARGIN_MM * PX_PER_MM
    hi = oval.max(axis=0) + MARGIN_MM * PX_PER_MM
    M = np.zeros((2, 3))
    M[:, :2] = R
    M[:, 2] = -lo
    size = (math.ceil(hi[0] - lo[0]), math.ceil(hi[1] - lo[1]))
    return _Frame(M, size, mm_per_px, estimated)


def _compose(A: F64, B: F64) -> F64:
    """A after B (both 2x3)."""
    A3 = np.vstack([A, [0.0, 0.0, 1.0]])
    B3 = np.vstack([B, [0.0, 0.0, 1.0]])
    return np.asarray((A3 @ B3)[:2])


def _warp(rgb: U8, M: F64, size: tuple[int, int]) -> tuple[F32, Arr]:
    """Luma in the working frame (float32) and the mask of pixels that came from inside the photo."""
    luma: Arr = np.asarray(cv2.cvtColor(rgb, cv2.COLOR_RGB2GRAY), dtype=np.float32)
    scale = math.sqrt(abs(float(np.linalg.det(M[:, :2]))))
    if scale < 0.8:  # anti-aliasing before a downscale
        luma = np.asarray(cv2.GaussianBlur(luma, (0, 0), 0.45 / scale), dtype=np.float32)
    Mf = np.asarray(M, dtype=np.float64)
    out = cv2.warpAffine(
        luma, Mf, size, flags=cv2.INTER_LINEAR, borderMode=cv2.BORDER_CONSTANT, borderValue=(0,)
    )
    inside = cv2.warpAffine(
        np.ones(luma.shape, np.float32), Mf, size, flags=cv2.INTER_NEAREST, borderMode=cv2.BORDER_CONSTANT
    )
    return np.asarray(out, dtype=np.float32), np.asarray(inside > 0.5)


def _poly_mask(size: tuple[int, int], poly: F64) -> Arr:
    mask = np.zeros((size[1], size[0]), np.uint8)
    cv2.fillPoly(mask, [np.round(poly).astype(np.int32)], (1,))
    return np.asarray(mask.astype(bool))


def _region_mask(region: str, pts: F64, size: tuple[int, int]) -> tuple[Arr, F64 | None]:
    """Mask in the working frame (from landmarks already in the frame) and, for periorbital areas, the canthus."""
    r = round(EDGE_MARGIN_MM * PX_PER_MM)
    kernel = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (2 * r + 1, 2 * r + 1))
    if region in ("glabella", "forehead"):
        poly = GLABELLA if region == "glabella" else FOREHEAD
        mask = _poly_mask(size, pts[list(poly)])
        if region == "forehead":
            mask &= ~_poly_mask(size, pts[list(GLABELLA)])
        return np.asarray(cv2.erode(mask.astype(np.uint8), kernel) > 0), None
    left = region == "periorbital_left"
    canthus = pts[263] if left else pts[33]
    lateral = 1.0 if left else -1.0  # the subject's left is +x in the upright frame of a frontal photo
    ys, xs = np.mgrid[0 : size[1], 0 : size[0]]
    dx = (xs - canthus[0]) * lateral / PX_PER_MM
    dy = -(ys - canthus[1]) / PX_PER_MM
    box = (dx >= 3.0) & (dx <= 16.0) & (dy >= -9.0) & (dy <= 7.0)
    return box & _poly_mask(size, pts[list(mp.FACE_OVAL)]), np.asarray(canthus)


def _ridge(luma: F32, region: str, canthus: F64 | None) -> F32:
    mean = cv2.GaussianBlur(luma, (0, 0), LOCAL_MEAN_MM * PX_PER_MM)
    contrast = ((luma - mean) / np.maximum(mean, 10.0)).astype(np.float64)
    h, w = luma.shape
    best = np.zeros((h, w), dtype=np.float64)
    if canthus is not None:
        ys, xs = np.mgrid[0:h, 0:w]
        rx, ry = xs - canthus[0], ys - canthus[1]
        rn = np.maximum(np.hypot(rx, ry), 1e-6)
        tx, ty = -ry / rn, rx / rn  # tangential direction around the canthus
    for s_mm in SIGMAS_MM:
        s = s_mm * PX_PER_MM
        Hrr, Hrc, Hcc = hessian_matrix(  # type: ignore[no-untyped-call]
            contrast, sigma=s, order="rc", use_gaussian_derivatives=False
        )
        tr = Hrr + Hcc
        disc = np.sqrt((Hrr - Hcc) ** 2 + 4.0 * Hrc**2)
        l1 = (tr + disc) / 2.0
        l2 = (tr - disc) / 2.0
        line = s * s * np.maximum(l1 - np.abs(l2), 0.0)
        # Across-line direction (x = column, y = row) of the dominant eigenvalue.
        nx, ny = l1 - Hrr, Hrc
        nn = np.maximum(np.hypot(nx, ny), 1e-12)
        nx, ny = nx / nn, ny / nn
        if region == "glabella":
            weight = nx * nx  # vertical creases: across-direction horizontal
        elif region == "forehead":
            weight = ny * ny
        else:
            weight = (nx * tx + ny * ty) ** 2  # radial creases: across-direction tangential
        best = np.maximum(best, line * weight)
    return np.asarray(best, dtype=np.float32)


def _score(luma: F32, inside: Arr, region: str, pts: F64, size: tuple[int, int]) -> tuple[float, float]:
    """(score, fraction of the region inside the photo)."""
    mask, canthus = _region_mask(region, pts, size)
    area = int(mask.sum())
    if area == 0:
        return 0.0, 0.0
    valid = mask & inside
    ridge = _ridge(luma, region, canthus)
    energy = float(ridge[valid].sum()) / max(int(valid.sum()), 1)
    return ENERGY_SCALE * energy, int(valid.sum()) / area


def grade(increase: float) -> int:
    return int(sum(increase >= th for th in GRADE_THRESHOLDS))


def _reason(code: str, locale: str, **params: object) -> dict[str, str]:
    return {"code": code, "message": t(f"wrinkle.reason.{code}", locale, **params)}


def analyse_wrinkles(
    photos: dict[str, bytes], locale: str, *, detect: Detect | None = None
) -> dict[str, Any]:
    """`photos`: "neutral" (required) and any of frown, raise_brows, smile, squint. Raises WrinklePhotoError."""
    find = detect or detector().detect
    if "neutral" not in photos or not any(v in photos for v in EXPRESSION_VIEWS):
        raise ValueError("a neutral photo and at least one expression photo are required")
    neutral = _load("neutral", photos["neutral"], "front", locale, find)
    expressions: dict[str, _Photo] = {
        v: _load(v, photos[v], v, locale, find) for v in EXPRESSION_VIEWS if v in photos
    }
    frame = _frame(neutral)
    n_pts = neutral.face.points[:, :2]
    n_luma, n_inside = _warp(neutral.image.rgb, frame.M, frame.size)
    n_frame_pts = n_pts @ frame.M[:, :2].T + frame.M[:, 2]
    warped: dict[str, tuple[F32, Arr, F64, float]] = {}
    for name, ph in expressions.items():
        e_pts = ph.face.points[:, :2]
        ids = list(ALIGNMENT_LANDMARKS)
        S = _similarity(e_pts[ids], n_pts[ids])
        moved = e_pts[ids] @ S[:, :2].T + S[:, 2]
        residual_mm = float(np.sqrt(((moved - n_pts[ids]) ** 2).sum(axis=1).mean())) * frame.mm_per_px
        M = _compose(frame.M, S)
        luma, inside = _warp(ph.image.rgb, M, frame.size)
        warped[name] = (luma, inside, e_pts @ M[:, :2].T + M[:, 2], residual_mm)

    regions: list[dict[str, Any]] = []
    skipped: list[dict[str, str]] = []
    for region in REGIONS:
        view = next((v for v in REGION_VIEWS[region] if v in warped), None)
        if view is None:
            skipped.append(
                {
                    "id": region,
                    "reason": "expression_photo_missing",
                    "message": t(
                        "wrinkle.skipped.expression_photo_missing",
                        locale,
                        expression=t(f"analysis.view.{REGION_VIEWS[region][0]}", locale),
                    ),
                }
            )
            continue
        luma, inside, e_frame_pts, residual_mm = warped[view]
        neutral_score, n_frac = _score(n_luma, n_inside, region, n_frame_pts, frame.size)
        expr_score, e_frac = _score(luma, inside, region, e_frame_pts, frame.size)
        increase = expr_score - neutral_score
        reasons: list[dict[str, str]] = []
        for photo in (neutral, expressions[view]):
            for check in photo.failed_checks:
                code = (
                    "expression_not_detected"
                    if (check == "expression" and photo is not neutral)
                    else "quality"
                )
                reasons.append(
                    _reason(
                        code,
                        locale,
                        photo=t(f"analysis.view.{'front' if photo is neutral else photo.name}", locale),
                        check=t(f"analysis.check_label.{check}", locale),
                    )
                )
        if residual_mm > MAX_ALIGNMENT_RESIDUAL_MM:
            reasons.append(_reason("alignment_residual", locale, residualMm=round(residual_mm, 1)))
        if frame.scale_estimated:
            reasons.append(_reason("scale_estimated", locale))
        if min(n_frac, e_frac) < MIN_REGION_INSIDE:
            reasons.append(_reason("region_outside_image", locale))
        regions.append(
            {
                "id": region,
                "grade": grade(increase),
                "score": round(increase, 3),
                "neutralScore": round(neutral_score, 3),
                "expressionScore": round(expr_score, 3),
                "view": view,
                "confidence": "low" if reasons else "ok",
                "reasons": reasons,
            }
        )
    return {
        "regions": regions,
        "skipped": skipped,
        "method": METHOD,
        "scale": SCALE_TEXT,
        "gradeLabels": [t(f"wrinkle.grade.{g}", locale) for g in range(5)],
        "estimate": True,
        "labelKey": "label.wrinkle_estimate",
        "label": t("label.wrinkle_estimate", locale),
        "scaleMmPerPx": round(frame.mm_per_px, 5),
    }
