"""Synthetic ground truth for the tests: known heads rendered to photos and scans, plus a ground-truth landmark
detector so accuracy can be asserted in millimetres independently of the MediaPipe detector's appearance model.
"""

from __future__ import annotations

import hashlib
import io
from dataclasses import dataclass
from functools import lru_cache
from pathlib import Path

import cv2
import numpy as np
from PIL import Image

from face_engine.fitting.photo_fit import EYE_CENTRE_TO_IRIS_M, IRIS_DIAMETER_M
from face_engine.geometry.camera import FRONT_VIEW_ROTATION, Intrinsics, Pose, project
from face_engine.geometry.rotation import rotation_from_euler_yxz_degrees
from face_engine.landmarks.canonical import N_MESH, N_WITH_IRIS
from face_engine.landmarks.detector import DetectedFace
from face_engine.morphable.assets import ModelAssets, assets_for
from face_engine.morphable.model import JOINT_EYE_LEFT, JOINT_EYE_RIGHT, MorphableModel
from face_engine.morphable.synthetic import build_synthetic_model
from face_engine.pipeline.photos import PhotoInput
from face_engine.quality.gate import ViewLabel
from face_engine.render.synthetic import paint_synthetic_texture, render_view

REPO_ROOT = Path(__file__).resolve().parents[3]
MOCKUP_CLINIC = REPO_ROOT / "docs" / "design" / "AlteraFacies_1_clinic_desktop.jpg"
VIEWS = ((ViewLabel.FRONT, 0.0), (ViewLabel.LEFT, -40.0), (ViewLabel.RIGHT, 40.0))


_OVERRIDE: list[MorphableModel] = []


def use_model(model: MorphableModel | None) -> None:
    """Run the ground-truth helpers on another model (the FLAME tests); None restores the synthetic model."""
    _OVERRIDE.clear()
    if model is not None:
        _OVERRIDE.append(model)
    _texture.cache_clear()


def model_and_assets() -> tuple[MorphableModel, ModelAssets]:
    model = _OVERRIDE[0] if _OVERRIDE else build_synthetic_model()
    return model, assets_for(model)


@lru_cache(maxsize=4)
def _texture(sha: str, size: int) -> np.ndarray:
    model, assets = model_and_assets()
    assert model.sha256 == sha
    return paint_synthetic_texture(model, assets, size)


def texture(size: int = 1024) -> np.ndarray:
    model, _ = model_and_assets()
    return _texture(model.sha256, size)


@dataclass(frozen=True)
class Subject:
    betas: np.ndarray
    vertices: np.ndarray


def subject(seed: int, scale: float = 0.8) -> Subject:
    model, _ = model_and_assets()
    betas = np.random.default_rng(seed).normal(0.0, scale, model.n_shape)
    return Subject(betas, model.shaped(betas))


def jpeg(image: np.ndarray, *, focal_35mm: float | None = 26.0, quality: int = 95) -> bytes:
    buf = io.BytesIO()
    img = Image.fromarray(image)
    if focal_35mm is None:
        img.save(buf, format="JPEG", quality=quality)
    else:
        exif = Image.Exif()
        exif.get_ifd(0x8769)[0xA405] = int(focal_35mm)
        img.save(buf, format="JPEG", quality=quality, exif=exif.tobytes())
    return buf.getvalue()


def decode_digest(data: bytes) -> str:
    from face_engine.imaging import decode_image

    return hashlib.sha256(decode_image(data).rgb.tobytes()).hexdigest()


def ground_truth_points(vertices: np.ndarray, K: Intrinsics, pose: Pose) -> np.ndarray:
    """(478, 3) MediaPipe-like points (x, y pixels; z relative, pixel scale) of the true surface landmarks."""
    model, assets = model_and_assets()
    lm = assets.landmarks(vertices)
    cam = pose.apply(lm)
    uvz = project(cam, K)
    z0 = float(cam[:, 2].mean())
    pts = np.zeros((N_WITH_IRIS, 3))
    pts[:N_MESH, :2] = uvz[:, :2]
    pts[:N_MESH, 2] = (cam[:, 2] - z0) / z0 * K.fx
    joints = model.joints(vertices)
    for start, joint in ((468, JOINT_EYE_RIGHT), (473, JOINT_EYE_LEFT)):
        centre = joints[joint] + np.array([0.0, 0.0, EYE_CENTRE_TO_IRIS_M])
        r = IRIS_DIAMETER_M / 2.0
        ring = np.array(
            [
                centre,
                centre + np.array([r, 0, 0]),
                centre + np.array([0, r, 0]),
                centre - np.array([r, 0, 0]),
                centre - np.array([0, r, 0]),
            ]
        )
        rc = pose.apply(ring)
        ruv = project(rc, K)
        pts[start : start + 5, :2] = ruv[:, :2]
        pts[start : start + 5, 2] = (rc[:, 2] - z0) / z0 * K.fx
    return pts


class GroundTruthDetector:
    """Returns the projected true landmarks (plus optional noise) for images it rendered itself."""

    def __init__(self) -> None:
        self.table: dict[str, np.ndarray] = {}

    def register(self, image_bytes: bytes, points: np.ndarray) -> None:
        self.table[decode_digest(image_bytes)] = points

    def register_rgb(self, rgb: np.ndarray, points: np.ndarray) -> None:
        self.table[hashlib.sha256(np.ascontiguousarray(rgb).tobytes()).hexdigest()] = points

    def __call__(self, rgb: np.ndarray) -> list[DetectedFace]:
        pts = self.table.get(hashlib.sha256(np.ascontiguousarray(rgb).tobytes()).hexdigest())
        return [] if pts is None else [DetectedFace(pts.copy())]


@dataclass(frozen=True)
class RenderedPhoto:
    label: ViewLabel
    data: bytes
    K: Intrinsics
    pose: Pose
    points: np.ndarray


def render_photos(
    subj: Subject,
    *,
    views: tuple[tuple[ViewLabel, float], ...] = VIEWS,
    size: tuple[int, int] = (1440, 1920),
    distance: float = 0.45,
    pitch: float = 2.0,
    focal_35mm: float = 26.0,
    landmark_noise_px: float = 0.0,
    seed: int = 0,
) -> list[RenderedPhoto]:
    model, _ = model_and_assets()
    K = Intrinsics.from_focal_35mm(focal_35mm, size[0], size[1])
    rng = np.random.default_rng(seed)
    out = []
    for label, yaw in views:
        R = FRONT_VIEW_ROTATION @ rotation_from_euler_yxz_degrees(yaw, pitch, 0.0)
        pose = Pose(R, np.array([0.0, 0.0, distance]))
        view = render_view(subj.vertices, model.faces, model.uv.coords, model.uv.faces, texture(), K, pose)
        pts = ground_truth_points(subj.vertices, K, pose)
        pts[:N_MESH, :2] += rng.normal(0.0, landmark_noise_px, (N_MESH, 2))
        # The iris ring is fitted as a circle by the detector: much less noisy than single mesh points.
        pts[N_MESH:, :2] += rng.normal(0.0, landmark_noise_px * 0.25, (N_WITH_IRIS - N_MESH, 2))
        out.append(RenderedPhoto(label, jpeg(view.image, focal_35mm=focal_35mm), K, pose, pts))
    return out


def photo_inputs(photos: list[RenderedPhoto]) -> list[PhotoInput]:
    return [PhotoInput(p.label, p.data) for p in photos]


def gt_detector_for(photos: list[RenderedPhoto]) -> GroundTruthDetector:
    det = GroundTruthDetector()
    for p in photos:
        det.register(p.data, p.points)
    return det


def real_face_rgb(
    variant: str = "man", height: int = 760, canvas: tuple[int, int] = (1440, 1920)
) -> np.ndarray:
    """A real-photo-style face from the approved mockups (screen 3), placed on a phone-sized canvas."""
    boxes = {"man": (735, 975, 175, 370), "woman": (1225, 1555, 1625, 1890)}
    y0, y1, x0, x1 = boxes[variant]
    s = 1.7  # the mockup was reviewed at 1/1.7 scale
    img = cv2.cvtColor(cv2.imread(str(MOCKUP_CLINIC)), cv2.COLOR_BGR2RGB)
    crop = img[int(y0 * s) : int(y1 * s), int(x0 * s) : int(x1 * s)]
    crop = cv2.resize(
        crop, None, fx=height / crop.shape[0], fy=height / crop.shape[0], interpolation=cv2.INTER_CUBIC
    )
    w, h = canvas
    out = np.full((h, w, 3), 200, dtype=np.uint8)
    ch, cw = crop.shape[:2]
    oy, ox = (h - ch) // 2, (w - cw) // 2
    out[oy : oy + ch, ox : ox + cw] = crop
    return out
