"""Photo quality gate: runs before any reconstruction; every rejection carries a clear pt-BR reason.

Checks per photo: readable image and resolution, exactly one face, face fully in frame, distance (face size and
iris-based camera distance), head pose for the labelled view, sharpness, exposure, even lighting and a neutral
expression. Thresholds are constants below and are covered by tests.
"""

from __future__ import annotations

import math
from dataclasses import dataclass, field
from enum import StrEnum

import cv2
import numpy as np

from face_engine.fitting.photo_fit import IRIS_DIAMETER_M, initial_pose
from face_engine.geometry.camera import DEFAULT_FOCAL_35MM, FRONT_VIEW_ROTATION, Intrinsics
from face_engine.geometry.rotation import euler_yxz_degrees
from face_engine.i18n import t
from face_engine.imaging import DecodedImage
from face_engine.landmarks import canonical as mp
from face_engine.landmarks.detector import DetectedFace
from face_engine.types import F64, U8, Arr


class ViewLabel(StrEnum):
    FRONT = "front"
    LEFT = "left"
    RIGHT = "right"


# Head yaw convention (degrees, model rotation about +y): negative shows the subject's LEFT cheek to the camera.
EXPECTED_YAW = {ViewLabel.FRONT: 0.0, ViewLabel.LEFT: -45.0, ViewLabel.RIGHT: 45.0}
FRONT_MAX_YAW = 12.0
SIDE_MIN_YAW = 25.0
SIDE_MAX_YAW = 65.0
MAX_ROLL = 10.0
MAX_PITCH = 15.0
MIN_LONG_SIDE = 1280
MIN_FACE_FRACTION = 0.22
"""Face height (hairline landmark to chin) relative to the image's short side."""
MAX_FACE_FRACTION = 0.92
MIN_CAMERA_DISTANCE_M = 0.28
MIN_SHARPNESS = 18.0
MIN_LUMA = 60.0
MAX_LUMA = 215.0
MAX_CLIPPED_HIGH = 0.08
MAX_CLIPPED_LOW = 0.15
MAX_SIDE_RATIO = 1.45
MAX_MOUTH_OPEN = 0.06
MIN_EYE_OPEN = 0.13
MAX_MOUTH_WIDTH = 0.72
# Brow-to-eye height varies a lot between people (measured 0.11-0.13 on real neutral faces, up to 0.18 on
# naturally high brows); raising the brows adds roughly 40 % and also opens the eyes wider. A brow is "raised"
# when it is above the natural range, or high *and* the eyes are wide open, so naturally high brows pass.
MAX_BROW_HEIGHT = 0.19
RAISED_BROW_HEIGHT = 0.16
WIDE_EYE_OPEN = 0.29
MIN_INNER_BROW_GAP = 0.56
SECOND_FACE_MIN_AREA = 0.15


@dataclass(frozen=True)
class Rejection:
    code: str
    message: str
    params: dict[str, object] = field(default_factory=dict)


@dataclass
class QualityResult:
    label: ViewLabel
    accepted: bool
    rejections: list[Rejection]
    metrics: dict[str, float]
    face: DetectedFace | None
    intrinsics: Intrinsics | None
    focal_known: bool
    yaw: float | None = None
    pitch: float | None = None
    roll: float | None = None

    def to_report(self) -> dict[str, object]:
        return {
            "view": self.label.value,
            "accepted": self.accepted,
            "reasons": [{"code": r.code, "message": r.message} for r in self.rejections],
            "pose": None
            if self.yaw is None
            else {
                "yawDeg": round(self.yaw, 1),
                "pitchDeg": round(self.pitch or 0.0, 1),
                "rollDeg": round(self.roll or 0.0, 1),
            },
            "metrics": {k: round(v, 4) for k, v in sorted(self.metrics.items())},
            "focalSource": "exif" if self.focal_known else "assumed",
        }


def _dist(p: F64, a: int, b: int) -> float:
    return float(np.linalg.norm(p[a] - p[b]))


def expression_metrics(points3d: F64) -> dict[str, float]:
    """Scale- and rotation-invariant expression measures from 3D MediaPipe landmarks."""
    p = points3d
    height = _dist(p, 10, 152)
    outer = _dist(p, 33, 263)
    inner = _dist(p, 133, 362)
    return {
        "mouthOpen": _dist(p, 13, 14) / height,
        "eyeOpen": (_dist(p, 159, 145) + _dist(p, 386, 374)) / (_dist(p, 33, 133) + _dist(p, 263, 362)),
        "mouthWidth": _dist(p, 61, 291) / outer,
        "browHeight": (_dist(p, 105, 159) + _dist(p, 334, 386)) / 2.0 / height,
        "innerBrowGap": _dist(p, 107, 336) / inner,
    }


def expression_issues(m: dict[str, float]) -> list[str]:
    issues: list[str] = []
    if m["mouthOpen"] > MAX_MOUTH_OPEN:
        issues.append("mouth_open")
    if m["mouthWidth"] > MAX_MOUTH_WIDTH:
        issues.append("smile")
    if m["eyeOpen"] < MIN_EYE_OPEN:
        issues.append("eyes_closed")
    if m["browHeight"] > MAX_BROW_HEIGHT or (
        m["browHeight"] > RAISED_BROW_HEIGHT and m["eyeOpen"] > WIDE_EYE_OPEN
    ):
        issues.append("brows_raised")
    if m["innerBrowGap"] < MIN_INNER_BROW_GAP:
        issues.append("brows_furrowed")
    return issues


def head_pose(face: DetectedFace, K: Intrinsics) -> tuple[float, float, float, F64]:
    """(yaw, pitch, roll) in degrees and the translation (metres) from the canonical face."""
    canon = mp.canonical_face().vertices
    pose = initial_pose(canon, face.points[: mp.N_MESH, :2], K)
    R_head = FRONT_VIEW_ROTATION.T @ pose.R
    yaw, pitch, roll = euler_yxz_degrees(R_head)
    return yaw, pitch, roll, pose.t


def _polygon_mask(shape: tuple[int, int], polygon: F64) -> Arr:
    mask = np.zeros(shape, dtype=np.uint8)
    cv2.fillPoly(mask, [np.round(polygon).astype(np.int32)], (1,))
    return np.asarray(mask.astype(bool))


def _luma(rgb: U8) -> F64:
    return np.asarray(rgb[..., 0] * 0.2126 + rgb[..., 1] * 0.7152 + rgb[..., 2] * 0.0722, dtype=np.float64)


def sharpness(rgb: U8, face: DetectedFace) -> float:
    """Variance of the Laplacian over the face, resampled so the face is 256 px wide (scale invariant)."""
    x0, y0, x1, y1 = face.bbox()
    h, w = rgb.shape[:2]
    x0i, y0i = max(int(x0), 0), max(int(y0), 0)
    x1i, y1i = min(math.ceil(x1), w), min(math.ceil(y1), h)
    crop = rgb[y0i:y1i, x0i:x1i]
    if crop.size == 0:
        return 0.0
    scale = 256.0 / max(crop.shape[1], 1)
    resized = cv2.resize(crop, (256, max(round(crop.shape[0] * scale), 1)), interpolation=cv2.INTER_AREA)
    gray = np.asarray(cv2.cvtColor(resized, cv2.COLOR_RGB2GRAY), dtype=np.float64)
    inner = face.points[: mp.N_MESH, :2].copy()
    inner[:, 0] = (inner[:, 0] - x0i) * scale
    inner[:, 1] = (inner[:, 1] - y0i) * scale
    mask = _polygon_mask((int(gray.shape[0]), int(gray.shape[1])), inner[list(mp.FACE_OVAL)])
    lap = cv2.Laplacian(gray, cv2.CV_64F, ksize=3)
    vals = lap[mask]
    return float(vals.var()) if vals.size else 0.0


def evaluate_photo(
    label: ViewLabel,
    image: DecodedImage | None,
    faces: list[DetectedFace],
    locale: str,
) -> QualityResult:
    rejections: list[Rejection] = []
    metrics: dict[str, float] = {}

    def reject(code: str, **params: object) -> None:
        rejections.append(Rejection(code, t(f"quality.{code}", locale, **params), dict(params)))

    if image is None:
        reject("unreadable_image")
        return QualityResult(label, False, rejections, metrics, None, None, False)
    h, w = image.height, image.width
    focal_known = image.focal_35mm is not None
    K = Intrinsics.from_focal_35mm(image.focal_35mm or DEFAULT_FOCAL_35MM, w, h)
    if max(h, w) < MIN_LONG_SIDE:
        reject("resolution_too_low", width=w, height=h)
    if not faces:
        reject("no_face")
        return QualityResult(label, False, rejections, metrics, None, K, focal_known)
    face = faces[0]
    x0, y0, x1, y1 = face.bbox()
    area0 = (x1 - x0) * (y1 - y0)
    for other in faces[1:]:
        ox0, oy0, ox1, oy1 = other.bbox()
        if (ox1 - ox0) * (oy1 - oy0) >= SECOND_FACE_MIN_AREA * area0:
            reject("multiple_faces")
            break
    pts = face.points
    oval = pts[list(mp.FACE_OVAL), :2]
    margin = 2.0
    outside = (
        (oval[:, 0] < margin)
        | (oval[:, 0] > w - 1 - margin)
        | (oval[:, 1] < margin)
        | (oval[:, 1] > h - 1 - margin)
    )
    metrics["ovalOutsideFraction"] = float(outside.mean())
    if outside.mean() > 0.0:
        reject("face_cut_off")

    yaw, pitch, roll, trans = head_pose(face, K)
    metrics.update({"yawDeg": yaw, "pitchDeg": pitch, "rollDeg": roll})

    face_height = float(np.linalg.norm(pts[10, :2] - pts[152, :2]))
    face_fraction = face_height / min(h, w)
    metrics["faceFraction"] = face_fraction
    iris_d = iris_diameter_px(face, yaw)
    if iris_d:
        metrics["irisDiameterPx"] = iris_d
        distance = K.fx * IRIS_DIAMETER_M / iris_d
    else:
        distance = float(trans[2])
    metrics["cameraDistanceM"] = distance
    if face_fraction < MIN_FACE_FRACTION:
        reject("too_far")
    elif face_fraction > MAX_FACE_FRACTION or (distance < MIN_CAMERA_DISTANCE_M and focal_known):
        reject("too_close")

    view_name = t(f"quality.label.{label.value}", locale)
    if label is ViewLabel.FRONT:
        if abs(yaw) > FRONT_MAX_YAW:
            reject("pose_front", yaw=round(abs(yaw)))
    else:
        expected = EXPECTED_YAW[label]
        if yaw * expected < 0 and abs(yaw) > FRONT_MAX_YAW:
            reject("pose_wrong_side", view=view_name)
        elif not (SIDE_MIN_YAW <= abs(yaw) <= SIDE_MAX_YAW) or yaw * expected < 0:
            reject("pose_side", view=view_name, yaw=round(abs(yaw)))
    if abs(roll) > MAX_ROLL:
        reject("head_tilted", roll=round(abs(roll)))
    if abs(pitch) > MAX_PITCH:
        # Positive pitch (rotation about +x) tips the face downwards in model space.
        direction = t("quality.head_pitch.down" if pitch > 0 else "quality.head_pitch.up", locale)
        reject("head_pitch", direction=direction, pitch=round(abs(pitch)))

    sharp = sharpness(image.rgb, face)
    metrics["sharpness"] = sharp
    if sharp < MIN_SHARPNESS:
        reject("blurry")

    luma = _luma(image.rgb)
    face_mask = _polygon_mask((h, w), oval)
    skin = face_mask.copy()
    for contour in (mp.EYE_LEFT, mp.EYE_RIGHT, mp.LIPS_OUTER):
        skin &= ~_polygon_mask((h, w), pts[list(contour), :2])
    vals = luma[skin]
    if vals.size:
        mean_l = float(vals.mean())
        high = float((vals >= 250).mean())
        low = float((vals <= 8).mean())
        metrics.update({"meanLuma": mean_l, "clippedHigh": high, "clippedLow": low})
        if mean_l < MIN_LUMA or low > MAX_CLIPPED_LOW:
            reject("underexposed")
        elif mean_l > MAX_LUMA or high > MAX_CLIPPED_HIGH:
            reject("overexposed")
    if label is ViewLabel.FRONT and abs(yaw) <= FRONT_MAX_YAW:
        sides = []
        for ids in ((50, 101, 36, 205, 187, 123), (280, 330, 266, 425, 411, 352)):
            poly = pts[list(ids), :2]
            m = _polygon_mask((h, w), poly)
            if m.any():
                sides.append(float(luma[m].mean()))
        if len(sides) == 2 and min(sides) > 0:
            ratio = max(sides) / min(sides)
            metrics["sideLightRatio"] = ratio
            if ratio > MAX_SIDE_RATIO:
                reject("uneven_lighting")

    expr = expression_metrics(np.asarray(pts[: mp.N_MESH], dtype=np.float64))
    metrics.update(expr)
    issues = expression_issues(expr)
    if issues:
        detail = ", ".join(t(f"quality.expression.{i}", locale) for i in issues)
        reject("expression_not_neutral", detail=detail)

    return QualityResult(
        label,
        not rejections,
        rejections,
        metrics,
        face,
        K,
        focal_known,
        yaw,
        pitch,
        roll,
    )


def iris_diameter_px(face: DetectedFace, yaw: float) -> float | None:
    """Horizontal iris diameter of the eye nearer the camera (less foreshortened)."""
    pts = face.points
    if len(pts) < mp.N_WITH_IRIS:
        return None
    # Negative yaw shows the subject's left side, so the left eye is the nearer one.
    ids = mp.IRIS_LEFT if yaw <= 0 else mp.IRIS_RIGHT
    ring = pts[list(ids[1:]), :2]
    # The iris ring has four points: horizontal pair and vertical pair; take the larger extent (unforeshortened).
    d1 = float(np.linalg.norm(ring[0] - ring[2]))
    d2 = float(np.linalg.norm(ring[1] - ring[3]))
    d = max(d1, d2)
    return d if d > 2.0 else None
