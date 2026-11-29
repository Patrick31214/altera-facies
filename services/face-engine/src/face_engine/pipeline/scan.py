"""TrueDepth pipeline: `.afscan` package -> precise 3D head with measured accuracy.

A package in "photos" mode is routed to the photos pipeline (labels assigned from the measured head pose).
"""

from __future__ import annotations

import math
from collections.abc import Callable
from pathlib import Path
from typing import Any

import numpy as np

from face_engine.device import Device
from face_engine.geometry.camera import ARKIT_TO_OPENCV, Pose
from face_engine.geometry.mesh import MeshQuery
from face_engine.i18n import t
from face_engine.landmarks import canonical as mp
from face_engine.landmarks.detector import detector
from face_engine.measure.hairline import SurfacePoint, cast_to_mesh, detect_hairline_pixel
from face_engine.morphable.assets import ModelAssets
from face_engine.pipeline.outputs import HeadResult, ViewRecord
from face_engine.pipeline.photos import Detect, PhotoInput, QualityRejectedError, reconstruct_photos
from face_engine.quality.gate import FRONT_MAX_YAW, ViewLabel, head_pose
from face_engine.scan.package import ScanFrame, ScanPackageError, read_scan_package
from face_engine.scan.register import (
    Landmark2D,
    displacement_map,
    encode_displacement,
    fit_to_surface,
    nonrigid_refine,
    normal_map_from_displacement,
    rigid_init,
)
from face_engine.scan.tsdf import DepthObservation, _backproject, clean_depth, fuse
from face_engine.texture.bake import BakeView, bake_texture
from face_engine.types import F64

Progress = Callable[[str, float], None]
HEAD_BOX_MIN = np.array([-0.14, -0.18, -0.15])
HEAD_BOX_MAX = np.array([0.14, 0.16, 0.17])
MAX_EXPRESSION = 0.4
MAX_TEXTURE_FRAMES = 8
ACCURACY_MAX_POINT_M = 0.01
OPENCV_4 = np.eye(4)
OPENCV_4[:3, :3] = ARKIT_TO_OPENCV


def _frame_yaw(frame: ScanFrame) -> float:
    """Yaw (degrees) of the camera seen from the face; 0 = frontal, sign as the photo gate's convention."""
    assert frame.face_transform is not None
    cam_in_face = np.linalg.inv(frame.face_transform) @ frame.camera_transform[:, 3]
    return -math.degrees(math.atan2(cam_in_face[0], cam_in_face[2]))


def _expression_level(frame: ScanFrame) -> float:
    vals = [v for k, v in frame.blend_shapes.items() if not k.startswith("eyeLook")]
    return max(vals) if vals else 0.0


def _photos_from_package(frames: list[ScanFrame], find: Detect) -> list[PhotoInput]:
    """Assign front/left/right from the measured head pose (independent of the app's yaw sign convention)."""
    import io  # noqa: PLC0415

    from PIL import Image  # noqa: PLC0415

    scored: list[tuple[float, ScanFrame]] = []
    for f in frames:
        faces = find(f.color.rgb)
        yaw = head_pose(faces[0], f.K_color)[0] if faces else 0.0
        scored.append((yaw, f))
    scored.sort(key=lambda x: abs(x[0]))
    out: list[PhotoInput] = []
    used: set[ViewLabel] = set()
    for yaw, f in scored:
        label = (
            ViewLabel.FRONT
            if abs(yaw) <= FRONT_MAX_YAW or (ViewLabel.FRONT not in used and not out)
            else (ViewLabel.LEFT if yaw < 0 else ViewLabel.RIGHT)
        )
        if label in used:
            continue
        used.add(label)
        buf = io.BytesIO()
        Image.fromarray(f.color.rgb).save(buf, format="PNG")
        out.append(PhotoInput(label, buf.getvalue()))
    return out


def _texture_frames(frames: list[ScanFrame]) -> list[ScanFrame]:
    """Up to MAX_TEXTURE_FRAMES frames spread over yaw, the most frontal first."""
    ordered = sorted(frames, key=lambda f: abs(_frame_yaw(f)))
    chosen = [ordered[0]]
    for f in ordered[1:]:
        if len(chosen) >= MAX_TEXTURE_FRAMES:
            break
        if all(abs(_frame_yaw(f) - _frame_yaw(c)) >= 8.0 for c in chosen):
            chosen.append(f)
    return chosen


def reconstruct_scan(
    assets: ModelAssets,
    package_path: Path,
    *,
    locale: str,
    texture_size: int,
    device: Device,
    progress: Progress,
    detect: Detect | None = None,
) -> HeadResult:
    """`detect` replaces the MediaPipe detector (ground-truth tests); production always uses MediaPipe."""
    model = assets.model
    find = detect or detector().detect
    progress("reading_package", 0.03)
    pkg = read_scan_package(package_path)
    if pkg.mode == "photos":
        return reconstruct_photos(
            assets,
            _photos_from_package(pkg.frames, find),
            locale=locale,
            texture_size=texture_size,
            progress=progress,
            detect=detect,
        )

    frames = [f for f in pkg.frames if _expression_level(f) <= MAX_EXPRESSION]
    rejected_expression = len(pkg.frames) - len(frames)
    if len(frames) < max(3, len(pkg.frames) // 2):
        detail = t("quality.expression.smile", locale)
        raise QualityRejectedError(
            {
                "status": "rejected",
                "scan": {
                    "reasons": [
                        {
                            "code": "expression_not_neutral",
                            "message": t("quality.expression_not_neutral", locale, detail=detail),
                        }
                    ]
                },
            }
        )

    progress("fusion", 0.1)
    obs = []
    for f in frames:
        assert f.depth is not None
        assert f.K_depth is not None
        assert f.face_transform is not None
        obs.append(
            DepthObservation(
                depth=clean_depth(f.depth),
                fx=f.K_depth.fx,
                fy=f.K_depth.fy,
                cx=f.K_depth.cx,
                cy=f.K_depth.cy,
                to_camera=np.linalg.inv(f.camera_transform) @ f.face_transform,
            )
        )
    try:
        volume = fuse(obs, HEAD_BOX_MIN, HEAD_BOX_MAX, device=device)
    except ValueError as exc:
        raise ScanPackageError("scan.insufficient_depth") from exc
    surf_v, surf_f = volume.extract_mesh()
    if len(surf_f) < 2000:
        raise ScanPackageError("scan.insufficient_depth")

    progress("registration", 0.35)
    arkit = [f.face_vertices for f in frames if f.face_vertices is not None]
    target = np.median(np.stack(arkit), axis=0) if arkit else surf_v[:: max(len(surf_v) // 20000, 1)]
    G0 = rigid_init(assets, target)
    front = min(frames, key=lambda f: abs(_frame_yaw(f)))
    lm2d = None
    faces = find(front.color.rgb)
    assert front.face_transform is not None
    to_cv = OPENCV_4 @ np.linalg.inv(front.camera_transform) @ front.face_transform
    if faces:
        pts = faces[0].points[: mp.N_MESH, :2]
        iod = float(np.linalg.norm(pts[263] - pts[33]))
        lm2d = Landmark2D(
            pts, front.K_color.fx, front.K_color.fy, front.K_color.cx, front.K_color.cy, to_cv, iod * 0.025
        )
    G, betas, psi, _, rms_fit = fit_to_surface(assets, surf_v, surf_f, G0, lm2d)
    base = model.shaped(betas, psi)
    progress("non_rigid", 0.5)
    offsets_d, rms_nr, n_data = nonrigid_refine(assets, base, G, surf_v, surf_f)
    neutral = model.shaped(betas)
    offsets = (base - neutral) + offsets_d
    final = neutral + offsets

    progress("detail", 0.6)
    disp_size = max(texture_size // 2, 256)
    disp, known = displacement_map(assets, final, G, volume, disp_size)
    normal_map = normal_map_from_displacement(assets, final, disp, disp_size)

    progress("accuracy", 0.68)
    final_space = final @ G[:3, :3].T + G[:3, 3]
    q = MeshQuery(final_space, model.faces[assets.skin_face_ids])
    face_tri = assets.face_mask[model.faces[assets.skin_face_ids]].all(axis=1)
    raw = np.concatenate([_backproject(o)[::7] for o in obs])
    inside = np.all((raw >= HEAD_BOX_MIN) & (raw <= HEAD_BOX_MAX), axis=1)
    raw = raw[inside]
    cp = q.closest(raw)
    use = face_tri[cp.face_index] & (cp.distance < ACCURACY_MAX_POINT_M)
    accuracy_mm = float(np.sqrt((cp.distance[use] ** 2).mean()) * 1000.0) if use.any() else float("nan")
    sq = MeshQuery(surf_v, surf_f)
    fused_rms = float(
        np.sqrt((np.minimum(sq.closest(raw[use][::5]).distance, ACCURACY_MAX_POINT_M) ** 2).mean()) * 1000.0
    )

    progress("texture", 0.72)
    raster = assets.uv_raster(texture_size)
    texel_pts = np.asarray(raster.interp @ final_space)
    sd, wt = volume.sample(texel_pts)
    tw = np.zeros((texture_size, texture_size), dtype=np.float32)
    tw[raster.rows, raster.cols] = (np.exp(-((sd / 0.003) ** 2)) * (wt > 0)).astype(np.float32)
    views = []
    records = []
    for f in _texture_frames(frames):
        assert f.face_transform is not None
        M = OPENCV_4 @ np.linalg.inv(f.camera_transform) @ f.face_transform @ G
        pose = Pose(M[:3, :3], M[:3, 3])
        views.append(BakeView(f.color.rgb, f.K_color, pose, final, None, reference=f is front))
        records.append(ViewRecord(f"frame_{f.index:04d}", pose, f.K_color))
    baked = bake_texture(assets, views, texture_size, texel_weight=tw)

    trichion = None
    if faces:
        pixel = detect_hairline_pixel(front.color.rgb, faces[0].points[: mp.N_MESH, :2])
        if pixel is not None:
            Mf = OPENCV_4 @ np.linalg.inv(front.camera_transform) @ front.face_transform @ G
            hit = cast_to_mesh(
                pixel, front.K_color, Pose(Mf[:3, :3], Mf[:3, 3]), final, model.faces[assets.skin_face_ids]
            )
            if hit is not None:
                trichion = SurfacePoint(int(assets.skin_face_ids[hit.face_index]), hit.bary)

    yaws = [_frame_yaw(f) for f in frames]
    quality: dict[str, Any] = {
        "status": "accepted",
        "scan": {
            "device": pkg.device_model,
            "app": pkg.app_version,
            "framesTotal": len(pkg.frames),
            "framesUsed": len(frames),
            "framesRejectedExpression": rejected_expression,
            "yawRangeDeg": [round(min(yaws), 1), round(max(yaws), 1)],
        },
        "fusion": {
            "voxelMm": round(volume.voxel * 1000.0, 3),
            "truncationMm": round(volume.trunc * 1000.0, 3),
            "surfaceVertices": len(surf_v),
            "fusedSurfaceRmsMm": round(fused_rms, 3),
        },
        "registration": {
            "shapeFitRmsMm": round(rms_fit, 3),
            "nonRigidRmsMm": round(rms_nr, 3),
            "dataVertices": n_data,
            "landmarks2d": lm2d is not None,
            "anchorFromModel": [[round(float(x), 6) for x in row] for row in G],
        },
        "accuracy": {
            "rmsMm": round(accuracy_mm, 3),
            "definition": "RMS distance between the depth samples of the face region and the delivered surface",
            "samples": int(use.sum()),
        },
        "detail": {
            "displacementCoverage": round(
                float(known.sum()) / max(int((assets.uv_raster(disp_size).tri >= 0).sum()), 1), 4
            )
        },
        "texture": {
            "size": texture_size,
            "frames": len(views),
            "faceCoverage": round(baked.face_coverage, 4),
            "mirroredFraction": round(baked.mirrored_fraction, 4),
            "colourGains": baked.colour_gains,
        },
    }
    return HeadResult(
        source="patient_scan",
        fidelity="precise",
        vertices=final,
        betas=betas,
        texture=baked.rgb,
        quality=quality,
        profile_visible=max(abs(y) for y in yaws) >= 25.0,
        fitted_expression=None,
        fitted_jaw=None,
        vertex_offsets=offsets,
        normal_map=normal_map,
        displacement=encode_displacement(disp),
        accuracy_mm=round(accuracy_mm, 2),
        views=records,
        trichion=trichion,
    )


__all__ = ["F64", "reconstruct_scan"]
