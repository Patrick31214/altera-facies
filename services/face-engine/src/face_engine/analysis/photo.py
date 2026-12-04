"""Photo AI: synchronous quality checks, pose, landmarks, alignment and 2D proportions for one photo.

The checks reuse the reconstruction quality gate (`quality.gate.evaluate_photo`) with the same thresholds, so a
photo that passes here passes the gate of a 3D job. Expression views (`frown`, `raise_brows`, `smile`, `squint`)
are frontal photos whose expression check is inverted: the expression must be present.

Proportions (front view only) are 2D measurements along the face's own axes (the eye line and its perpendicular),
scaled to millimetres from the iris diameter (11.7 mm):
- facial thirds from the hairline (found in the image, `measure.hairline`) or, when it is not visible, the top
  forehead landmark (`upperBoundary` says which);
- brow height per side (brow apex above the mid-point of the canthi) and the left - right difference;
- upper:lower lip vermilion heights and ratio (reference 1:1.6);
- intercanthal width (endocanthion to endocanthion) and alar width (alar bases, MediaPipe 129/358);
- a 2D symmetry index: landmarks reflected across the fitted facial midline and compared with their mirror
  partners, index = 100 * (1 - mean asymmetry / mean distance to the midline).
"""

from __future__ import annotations

import math
from collections.abc import Callable
from dataclasses import dataclass
from typing import Any, Final

import numpy as np

from face_engine.fitting.photo_fit import IRIS_DIAMETER_M
from face_engine.i18n import t
from face_engine.imaging import DecodedImage, decode_image
from face_engine.landmarks import canonical as mp
from face_engine.landmarks.detector import DetectedFace, detector
from face_engine.measure.hairline import detect_hairline_pixel
from face_engine.quality import gate
from face_engine.quality.gate import QualityResult, ViewLabel, evaluate_photo, iris_diameter_px
from face_engine.types import F64, U8

Detect = Callable[[U8], list[DetectedFace]]

VIEWS: Final = ("front", "left", "right", "frown", "raise_brows", "smile", "squint")
EXPRESSION_VIEWS: Final = ("frown", "raise_brows", "smile", "squint")
CHECK_IDS: Final = (
    "light",
    "exposure",
    "evenness",
    "sharpness",
    "angle",
    "roll",
    "pitch",
    "framing",
    "distance",
    "single_face",
    "expression",
    "resolution",
)
CANONICAL_SIZE: Final = (1024, 1280)
CANONICAL_EYE_DISTANCE_PX: Final = 320.0
CANONICAL_EYE_Y_PX: Final = 540.0
ALIGNMENT_LANDMARKS: Final = (33, 133, 362, 263, 168, 6, 197, 195, 5, 4, 1, 2, 98, 327)
MIDLINE: Final = (10, 151, 9, 168, 6, 197, 195, 5, 4, 1, 2, 0, 13, 14, 17, 18, 200, 199, 175, 152)
SQUINT_MAX_EYE_OPEN: Final = 0.20
"""Eye opening (lid gap / eye width) below which the eyes count as squinting (neutral is about 0.25 to 0.30)."""
MM: Final = 1000.0


@dataclass(frozen=True)
class Check:
    id: str
    ok: bool
    value: float | None
    target: str
    message: str

    def to_json(self) -> dict[str, Any]:
        return {
            "id": self.id,
            "ok": self.ok,
            "value": self.value,
            "target": self.target,
            "message": self.message,
        }


def _r(x: float | None, nd: int = 3) -> float | None:
    return None if x is None or not math.isfinite(x) else round(float(x), nd)


def _expression_present(view: str, m: dict[str, float]) -> tuple[bool, float, str]:
    """(present, value, target) of the expression an expression view must show."""
    if view == "frown":
        return m["innerBrowGap"] < gate.MIN_INNER_BROW_GAP, m["innerBrowGap"], f"< {gate.MIN_INNER_BROW_GAP}"
    if view == "raise_brows":
        present = m["browHeight"] > gate.MAX_BROW_HEIGHT or (
            m["browHeight"] > gate.RAISED_BROW_HEIGHT and m["eyeOpen"] > gate.WIDE_EYE_OPEN
        )
        return present, m["browHeight"], f"> {gate.MAX_BROW_HEIGHT}"
    if view == "smile":
        return m["mouthWidth"] > gate.MAX_MOUTH_WIDTH, m["mouthWidth"], f"> {gate.MAX_MOUTH_WIDTH}"
    return m["eyeOpen"] < SQUINT_MAX_EYE_OPEN, m["eyeOpen"], f"< {SQUINT_MAX_EYE_OPEN}"


def quality_checks(
    view: str, image: DecodedImage, q: QualityResult, n_faces: int, locale: str
) -> list[Check]:
    """The 12 checks of one photo, in CHECK_IDS order, from the gate's metrics and rejections."""
    codes = {r.code: r.message for r in q.rejections}
    m = q.metrics
    out: dict[str, Check] = {}

    def msg(check: str, ok: bool, **params: object) -> str:
        return t(f"analysis.check.{check}.{'ok' if ok else 'fail'}", locale, **params)

    def from_gate(
        check: str, ok: bool, gate_codes: tuple[str, ...], value: float | None, target: str
    ) -> None:
        failing = next((codes[c] for c in gate_codes if c in codes), None)
        out[check] = Check(check, ok, _r(value), target, failing if (not ok and failing) else msg(check, ok))

    long_side = max(image.width, image.height)
    from_gate("resolution", long_side >= gate.MIN_LONG_SIDE, ("resolution_too_low",), long_side, ">= 1280 px")
    if q.face is None:
        no_face = t("quality.no_face", locale)
        for c in CHECK_IDS:
            if c != "resolution":
                out[c] = Check(c, False, 0.0 if c == "single_face" else None, "", no_face)
        return [out[c] for c in CHECK_IDS]
    from_gate("single_face", "multiple_faces" not in codes, ("multiple_faces",), float(n_faces), "1")
    luma = m.get("meanLuma")
    light_ok = luma is not None and gate.MIN_LUMA <= luma <= gate.MAX_LUMA
    from_gate(
        "light",
        light_ok,
        ("underexposed",) if (luma or 0) < gate.MIN_LUMA else ("overexposed",),
        luma,
        "60–215",
    )
    high, low = m.get("clippedHigh", 0.0), m.get("clippedLow", 0.0)
    exposure_ok = high <= gate.MAX_CLIPPED_HIGH and low <= gate.MAX_CLIPPED_LOW
    from_gate(
        "exposure",
        exposure_ok,
        ("overexposed",) if high > gate.MAX_CLIPPED_HIGH else ("underexposed",),
        high + low,
        "highlights <= 8 %, shadows <= 15 %",
    )
    ratio = m.get("sideLightRatio")
    if view in ("left", "right"):
        out["evenness"] = Check(
            "evenness", True, None, "", t("analysis.check.evenness.not_applicable", locale)
        )
    else:
        from_gate("evenness", "uneven_lighting" not in codes, ("uneven_lighting",), ratio, "<= 1.45")
    from_gate("sharpness", "blurry" not in codes, ("blurry",), m.get("sharpness"), ">= 18")
    pose_codes = ("pose_front", "pose_side", "pose_wrong_side")
    angle_target = "|yaw| <= 12°" if view not in ("left", "right") else "25–65°"
    from_gate("angle", not any(c in codes for c in pose_codes), pose_codes, q.yaw, angle_target)
    from_gate("roll", "head_tilted" not in codes, ("head_tilted",), q.roll, "|roll| <= 10°")
    from_gate("pitch", "head_pitch" not in codes, ("head_pitch",), q.pitch, "|pitch| <= 15°")
    from_gate("framing", "face_cut_off" not in codes, ("face_cut_off",), m.get("ovalOutsideFraction"), "0")
    from_gate(
        "distance",
        "too_far" not in codes and "too_close" not in codes,
        ("too_far", "too_close"),
        m.get("faceFraction"),
        "0.22–0.92",
    )
    if view in EXPRESSION_VIEWS:
        present, value, target = _expression_present(view, m)
        label = t(f"analysis.view.{view}", locale)
        message = t(
            f"analysis.check.expression.{'present' if present else 'missing'}", locale, expression=label
        )
        out["expression"] = Check("expression", present, _r(value), target, message)
    else:
        from_gate(
            "expression", "expression_not_neutral" not in codes, ("expression_not_neutral",), None, "neutral"
        )
    return [out[c] for c in CHECK_IDS]


def _similarity(src: F64, dst: F64) -> F64:
    """Least-squares 2D similarity (2x3) mapping src points onto dst points (Umeyama)."""
    ms, md = src.mean(axis=0), dst.mean(axis=0)
    a, b = src - ms, dst - md
    cov = b.T @ a / len(src)
    U, S, Vt = np.linalg.svd(cov)
    D = np.eye(2)
    if np.linalg.det(U) * np.linalg.det(Vt) < 0:
        D[1, 1] = -1.0
    R = U @ D @ Vt
    scale = float(np.trace(np.diag(S) @ D) / max((a**2).sum() / len(src), 1e-12))
    M = np.zeros((2, 3))
    M[:, :2] = scale * R
    M[:, 2] = md - scale * R @ ms
    return M


def canonical_frame_points() -> F64:
    """(468, 2) canonical face landmarks in the canonical photo frame (pixels, image axes)."""
    v = mp.canonical_face().vertices * 100.0  # cm
    eye_r = v[list(mp.EYE_RIGHT)].mean(axis=0)
    eye_l = v[list(mp.EYE_LEFT)].mean(axis=0)
    k = CANONICAL_EYE_DISTANCE_PX / float(np.linalg.norm(eye_l[:2] - eye_r[:2]))
    eye_y = (eye_l[1] + eye_r[1]) / 2.0
    x = CANONICAL_SIZE[0] / 2.0 + v[:, 0] * k
    y = CANONICAL_EYE_Y_PX - (v[:, 1] - eye_y) * k
    return np.stack([x, y], axis=1)


def alignment(points: F64) -> dict[str, Any]:
    """Similarity mapping the photo to the canonical frame, and the eye line."""
    ids = list(ALIGNMENT_LANDMARKS)
    M = _similarity(points[ids], canonical_frame_points()[ids])
    eye_r = points[list(mp.EYE_RIGHT)].mean(axis=0)
    eye_l = points[list(mp.EYE_LEFT)].mean(axis=0)
    d = eye_l - eye_r
    return {
        "matrix": [round(float(x), 6) for x in M.reshape(-1)],
        "canonicalSize": list(CANONICAL_SIZE),
        "eyeLine": {
            "right": [round(float(c), 2) for c in eye_r],
            "left": [round(float(c), 2) for c in eye_l],
            "angleDeg": round(math.degrees(math.atan2(float(d[1]), float(d[0]))), 2),
        },
    }


def face_axes(points: F64) -> tuple[F64, F64]:
    """(across, up) unit vectors of the face in the image: along the eye line (towards the subject's left) and
    perpendicular to it, pointing to the forehead."""
    eye_r = points[list(mp.EYE_RIGHT)].mean(axis=0)
    eye_l = points[list(mp.EYE_LEFT)].mean(axis=0)
    across = (eye_l - eye_r) / max(float(np.linalg.norm(eye_l - eye_r)), 1e-9)
    up = np.array([across[1], -across[0]])
    if (points[10] - points[152]) @ up < 0:
        up = -up
    return across, up


def proportions(rgb: U8, face: DetectedFace, yaw: float) -> tuple[dict[str, Any], float | None]:
    pts = face.points[:, :2]
    across, up = face_axes(pts)
    iris = iris_diameter_px(face, yaw)
    scale = IRIS_DIAMETER_M * MM / iris if iris else None

    def mm(px: float) -> float | None:
        return None if scale is None else round(px * scale, 2)

    def height(a: F64, b: F64) -> float:
        return float((a - b) @ up)

    hair = detect_hairline_pixel(rgb, pts[: mp.N_MESH])
    top = np.asarray(hair) if hair is not None else pts[10]
    upper = height(top, pts[9])
    middle = height(pts[9], pts[2])
    lower = height(pts[2], pts[152])
    total = max(upper + middle + lower, 1e-9)

    def brow(apex: int, outer: int, inner: int) -> float:
        return height(pts[apex], (pts[outer] + pts[inner]) / 2.0)

    right = brow(105, 33, 133)
    left = brow(334, 263, 362)
    upper_lip = abs(height(pts[0], pts[13]))
    lower_lip = abs(height(pts[14], pts[17]))

    # 2D symmetry across the fitted midline.
    mid = pts[list(MIDLINE)]
    c = mid.mean(axis=0)
    _, _, vt = np.linalg.svd(mid - c)
    direction = vt[0]
    normal = np.array([-direction[1], direction[0]])
    p = pts[: mp.N_MESH]
    s = (p - c) @ normal
    reflected = p - 2.0 * s[:, None] * normal
    mirror = mp.mirror_index()
    asym = np.linalg.norm(reflected - p[mirror], axis=1)
    lateral = np.abs(s)
    index = 100.0 * (1.0 - float(asym.mean()) / max(float(lateral.mean()), 1e-9))
    doc = {
        "facialThirds": {
            "upperPercent": round(100.0 * upper / total, 1),
            "middlePercent": round(100.0 * middle / total, 1),
            "lowerPercent": round(100.0 * lower / total, 1),
            "upperMm": mm(upper),
            "middleMm": mm(middle),
            "lowerMm": mm(lower),
            "upperBoundary": "hairline_detected" if hair is not None else "forehead_landmark",
        },
        "browHeight": {
            "rightMm": mm(right),
            "leftMm": mm(left),
            "differenceMm": mm(left - right),
            "higherSide": "left" if left > right else "right",
        },
        "lipRatio": {
            "upperMm": mm(upper_lip),
            "lowerMm": mm(lower_lip),
            "lowerPerUpper": round(lower_lip / max(upper_lip, 1e-9), 2),
            "reference": "1:1.6",
        },
        "intercanthalWidthMm": mm(abs(float((pts[362] - pts[133]) @ across))),
        "alarWidthMm": mm(abs(float((pts[358] - pts[129]) @ across))),
        "symmetry": {"index2d": round(index, 1), "meanAsymmetryMm": mm(float(asym.mean()))},
    }
    return doc, scale


def analyse_photo(view: str, data: bytes, locale: str, *, detect: Detect | None = None) -> dict[str, Any]:
    """Raises imaging.ImageDecodeError when the bytes are not a readable JPEG/PNG/HEIC image."""
    if view not in VIEWS:
        raise ValueError(f"unknown view {view}")
    image = decode_image(data)
    faces = (detect or detector().detect)(image.rgb)
    label = ViewLabel(view) if view in ("front", "left", "right") else ViewLabel.FRONT
    q = evaluate_photo(label, image, faces, locale)
    checks = quality_checks(view, image, q, len(faces), locale)
    out: dict[str, Any] = {
        "view": view,
        "passed": all(c.ok for c in checks),
        "checks": [c.to_json() for c in checks],
        "pose": None,
        "imageSize": [image.width, image.height],
        "landmarks": [],
        "alignment": None,
        "proportions": None,
        "scaleMmPerPx": None,
    }
    if q.face is None:
        return out
    pts = q.face.points[:, :2]
    out["pose"] = {"yawDeg": _r(q.yaw, 1), "pitchDeg": _r(q.pitch, 1), "rollDeg": _r(q.roll, 1)}
    out["landmarks"] = [[round(float(x), 2), round(float(y), 2)] for x, y in pts]
    out["alignment"] = alignment(pts)
    iris = iris_diameter_px(q.face, q.yaw or 0.0)
    out["scaleMmPerPx"] = None if not iris else round(IRIS_DIAMETER_M * MM / iris, 5)
    if view == "front":
        out["proportions"], _ = proportions(image.rgb, q.face, q.yaw or 0.0)
    return out
