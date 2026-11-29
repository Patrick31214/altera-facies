"""Photos pipeline: 1-3 photos (front required, left/right optional) -> estimated 3D head."""

from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass
from typing import Any

import cv2
import numpy as np

from face_engine.fitting.photo_fit import ViewObservation, fit_photos
from face_engine.imaging import DecodedImage, ImageDecodeError, decode_image
from face_engine.landmarks import canonical as mp
from face_engine.landmarks.detector import DetectedFace, detector
from face_engine.measure.hairline import SurfacePoint, cast_to_mesh, detect_hairline_pixel
from face_engine.morphable.assets import ModelAssets
from face_engine.morphable.model import JOINT_JAW, N_JOINTS
from face_engine.pipeline.outputs import HeadResult, ViewRecord
from face_engine.quality.gate import QualityResult, ViewLabel, evaluate_photo, iris_diameter_px
from face_engine.texture.bake import BakeView, bake_texture
from face_engine.types import U8

Progress = Callable[[str, float], None]
Detect = Callable[[U8], list[DetectedFace]]
VIEW_ORDER = (ViewLabel.FRONT, ViewLabel.LEFT, ViewLabel.RIGHT)


class QualityRejectedError(Exception):
    def __init__(self, report: dict[str, Any]) -> None:
        super().__init__("quality_rejected")
        self.report = report


@dataclass(frozen=True)
class PhotoInput:
    label: ViewLabel
    data: bytes


def run_quality_gate(
    photos: list[PhotoInput], locale: str, detect: Detect | None = None
) -> tuple[list[QualityResult], dict[ViewLabel, DecodedImage]]:
    find = detect or detector().detect
    results: list[QualityResult] = []
    images: dict[ViewLabel, DecodedImage] = {}
    for photo in sorted(photos, key=lambda p: VIEW_ORDER.index(p.label)):
        try:
            img: DecodedImage | None = decode_image(photo.data)
        except ImageDecodeError:
            img = None
        faces = find(img.rgb) if img is not None else []
        q = evaluate_photo(photo.label, img, faces, locale)
        results.append(q)
        if img is not None:
            images[photo.label] = img
    return results, images


def reconstruct_photos(
    assets: ModelAssets,
    photos: list[PhotoInput],
    *,
    locale: str,
    texture_size: int,
    progress: Progress,
    detect: Detect | None = None,
) -> HeadResult:
    """`detect` replaces the MediaPipe detector (ground-truth tests); production always uses MediaPipe."""
    model = assets.model
    progress("quality_gate", 0.05)
    gate, images = run_quality_gate(photos, locale, detect)
    gate_report = [q.to_report() for q in gate]
    accepted = [q for q in gate if q.accepted]
    front_ok = any(q.label is ViewLabel.FRONT for q in accepted)
    if not front_ok:
        raise QualityRejectedError({"photos": gate_report, "status": "rejected"})

    progress("fitting", 0.2)
    observations = []
    for q in accepted:
        assert q.face is not None
        assert q.intrinsics is not None
        observations.append(
            ViewObservation(
                label=q.label.value,
                K=q.intrinsics,
                landmarks=np.ascontiguousarray(q.face.points[: mp.N_MESH, :2]),
                iris_diameter_px=iris_diameter_px(q.face, q.yaw or 0.0),
                focal_known=q.focal_known,
            )
        )
    fit = fit_photos(assets, observations)

    progress("texture", 0.5)
    pose = np.zeros((N_JOINTS, 3))
    pose[JOINT_JAW] = fit.jaw_fitted
    posed = model.lbs(fit.betas, fit.psi_fitted, pose)
    bake_views = []
    for q, vf in zip(accepted, fit.views, strict=True):
        img = images[q.label]
        assert q.face is not None
        oval = np.round(q.face.points[list(mp.FACE_OVAL), :2]).astype(np.int32)
        mask = np.zeros((img.height, img.width), dtype=np.uint8)
        cv2.fillPoly(mask, [oval], (1,))
        bake_views.append(
            BakeView(
                image=img.rgb,
                K=vf.K,
                pose=vf.pose,
                vertices=posed,
                region_mask=mask.astype(bool),
                reference=q.label is ViewLabel.FRONT,
            )
        )
    baked = bake_texture(assets, bake_views, texture_size)

    trichion = None
    for q, vf in zip(accepted, fit.views, strict=True):
        if q.label is ViewLabel.FRONT and q.face is not None:
            pixel = detect_hairline_pixel(images[q.label].rgb, q.face.points[: mp.N_MESH, :2])
            if pixel is not None:
                hit = cast_to_mesh(pixel, vf.K, vf.pose, posed, model.faces[assets.skin_face_ids])
                if hit is not None:
                    trichion = SurfacePoint(int(assets.skin_face_ids[hit.face_index]), hit.bary)

    quality = {
        "status": "accepted" if len(accepted) == len(gate) else "partial",
        "photos": gate_report,
        "fit": {
            "iterations": fit.iterations,
            "focalScale": round(fit.focal_scale, 5),
            "views": [
                {
                    "view": v.label,
                    "reprojectionRmsPx": round(v.rms_px, 3),
                    "reprojectionRmsRelative": round(v.rms_normalized, 5),
                    "inlierFraction": round(v.inlier_fraction, 4),
                    "landmarksUsed": v.used_landmarks,
                }
                for v in fit.views
            ],
        },
        "texture": {
            "size": texture_size,
            "faceCoverage": round(baked.face_coverage, 4),
            "mirroredFraction": round(baked.mirrored_fraction, 4),
            "colourGains": baked.colour_gains,
        },
        "scale": {
            "irisPrior": all(o.iris_diameter_px for o in observations),
            "focalFromExif": all(o.focal_known for o in observations),
        },
    }
    profile_visible = any(q.label is not ViewLabel.FRONT for q in accepted)
    return HeadResult(
        source="patient_photos",
        fidelity="estimated",
        vertices=fit.vertices,
        betas=fit.betas,
        texture=baked.rgb,
        quality=quality,
        profile_visible=profile_visible,
        fitted_expression=fit.psi_fitted,
        fitted_jaw=fit.jaw_fitted,
        views=[ViewRecord(v.label, v.pose, v.K) for v in fit.views],
        trichion=trichion,
    )
