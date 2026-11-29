"""Synthetic TrueDepth scan packages (`.afscan` v1) of a known head, following ARKit conventions exactly.

Used by the tests (ground truth in millimetres) and by `face-engine synth` for demonstrations.
The camera stays still and the head turns, as in the scanning screen of the iOS app.
"""

from __future__ import annotations

import io
import json
import zipfile
from dataclasses import dataclass

import numpy as np
from PIL import Image

from face_engine.geometry.camera import ARKIT_TO_OPENCV, Intrinsics, Pose
from face_engine.geometry.mesh import farthest_point_sampling
from face_engine.geometry.rotation import rotation_from_euler_yxz_degrees
from face_engine.morphable.assets import ModelAssets
from face_engine.render.synthetic import render_view
from face_engine.types import F64, U8

ARKIT_BLEND_SHAPES = (
    "browDownLeft", "browDownRight", "browInnerUp", "browOuterUpLeft", "browOuterUpRight", "cheekPuff",
    "cheekSquintLeft", "cheekSquintRight", "eyeBlinkLeft", "eyeBlinkRight", "eyeLookDownLeft", "eyeLookDownRight",
    "eyeLookInLeft", "eyeLookInRight", "eyeLookOutLeft", "eyeLookOutRight", "eyeLookUpLeft", "eyeLookUpRight",
    "eyeSquintLeft", "eyeSquintRight", "eyeWideLeft", "eyeWideRight", "jawForward", "jawLeft", "jawOpen",
    "jawRight", "mouthClose", "mouthDimpleLeft", "mouthDimpleRight", "mouthFrownLeft", "mouthFrownRight",
    "mouthFunnel", "mouthLeft", "mouthLowerDownLeft", "mouthLowerDownRight", "mouthPressLeft", "mouthPressRight",
    "mouthPucker", "mouthRight", "mouthRollLower", "mouthRollUpper", "mouthShrugLower", "mouthShrugUpper",
    "mouthSmileLeft", "mouthSmileRight", "mouthStretchLeft", "mouthStretchRight", "mouthUpperUpLeft",
    "mouthUpperUpRight", "noseSneerLeft", "noseSneerRight", "tongueOut",
)  # fmt: skip


@dataclass(frozen=True)
class SynthScanSpec:
    yaws_deg: tuple[float, ...] = (-40.0, -28.0, -16.0, -6.0, 0.0, 6.0, 16.0, 28.0, 40.0)
    pitch_deg: float = 3.0
    camera_distance_m: float = 0.32
    color_size: tuple[int, int] = (960, 1280)
    depth_size: tuple[int, int] = (480, 640)
    depth_noise_m: float = 0.0004
    seed: int = 11
    model_to_anchor: tuple[float, float, float, float] = (0.0, -0.015, 0.02, 2.0)
    """Translation (x, y, z) in metres and a pitch in degrees between model space and ARKit face-anchor space."""
    expression_level: float = 0.0
    """Value written to every ARKit blend shape (tests of the neutral-expression check)."""


def _col_major(m: F64) -> list[float]:
    return [float(x) for x in np.asarray(m).T.reshape(-1)]


def anchor_from_model(spec: SynthScanSpec) -> F64:
    G = np.eye(4)
    G[:3, :3] = rotation_from_euler_yxz_degrees(0.0, spec.model_to_anchor[3], 0.0)
    G[:3, 3] = spec.model_to_anchor[:3]
    return G


def make_scan_package(
    assets: ModelAssets, vertices: F64, texture: U8, spec: SynthScanSpec | None = None
) -> bytes:
    spec = spec or SynthScanSpec()
    model = assets.model
    rng = np.random.default_rng(spec.seed)
    G = anchor_from_model(spec)
    cw, ch = spec.color_size
    dw, dh = spec.depth_size
    f_color = 0.95 * max(cw, ch)
    Kc = Intrinsics(f_color, f_color, (cw - 1) / 2.0, (ch - 1) / 2.0, cw, ch)
    Kd = Kc.scaled(dw / cw)
    T_cam = np.eye(4)
    T_cam[:3, 3] = [0.0, 0.0, spec.camera_distance_m]
    face_ids = np.nonzero(assets.face_mask)[0]
    pick = face_ids[farthest_point_sampling(vertices[face_ids], 1220)]
    if len(pick) < 1220:
        pick = np.resize(pick, 1220)
    arkit_vertices = (vertices[pick] @ G[:3, :3].T) + G[:3, 3]

    buf = io.BytesIO()
    frames = []
    with zipfile.ZipFile(buf, "w") as zf:
        for i, yaw in enumerate(spec.yaws_deg):
            T_face = np.eye(4)
            T_face[:3, :3] = rotation_from_euler_yxz_degrees(yaw, spec.pitch_deg, 0.0)
            M = ARKIT_TO_OPENCV_4 @ np.linalg.inv(T_cam) @ T_face @ G
            pose = Pose(M[:3, :3], M[:3, 3])
            color = render_view(vertices, model.faces, model.uv.coords, model.uv.faces, texture, Kc, pose)
            depth = render_view(
                vertices, model.faces, model.uv.coords, model.uv.faces, texture, Kd, pose
            ).depth
            depth = depth + rng.normal(0.0, spec.depth_noise_m, depth.shape).astype(np.float32)
            jpg = io.BytesIO()
            Image.fromarray(color.image).save(jpg, format="JPEG", quality=95)
            prefix = f"frames/{i:04d}_"
            zf.writestr(
                zipfile.ZipInfo(prefix + "color.jpg"), jpg.getvalue(), compress_type=zipfile.ZIP_STORED
            )
            zf.writestr(
                prefix + "depth.bin", depth.astype("<f4").tobytes(), compress_type=zipfile.ZIP_DEFLATED
            )
            face = {
                "imageWidth": cw,
                "imageHeight": ch,
                "cameraIntrinsics": [Kc.fx, 0.0, Kc.cx, 0.0, Kc.fy, Kc.cy, 0.0, 0.0, 1.0],
                "cameraTransform": _col_major(T_cam),
                "faceTransform": _col_major(T_face),
                "faceVertices": [[round(float(c), 6) for c in p] for p in arkit_vertices],
                "blendShapes": dict.fromkeys(ARKIT_BLEND_SHAPES, spec.expression_level),
                "depthWidth": dw,
                "depthHeight": dh,
                "depthIntrinsics": [Kd.fx, 0.0, Kd.cx, 0.0, Kd.fy, Kd.cy, 0.0, 0.0, 1.0],
                "lightEstimate": {"ambientIntensity": 1000.0, "ambientColorTemperature": 6500.0},
            }
            zf.writestr(prefix + "face.json", json.dumps(face), compress_type=zipfile.ZIP_DEFLATED)
            frames.append(
                {
                    "index": i,
                    "timestamp": round(0.2 * i, 3),
                    "yawDeg": float(yaw),
                    "pitchDeg": spec.pitch_deg,
                    "color": prefix + "color.jpg",
                    "depth": prefix + "depth.bin",
                    "face": prefix + "face.json",
                }
            )
        manifest = {
            "format": "afscan",
            "version": 1,
            "createdAt": "2026-11-29T18:02:11Z",
            "app": {"version": "1.0.0 (1)"},
            "device": {"model": "iPhone16,1", "os": "18.1"},
            "mode": "truedepth",
            "subjectRef": "synthetic",
            "expressionCheck": {
                "neutral": spec.expression_level < 0.4,
                "maxBlendShape": spec.expression_level,
            },
            "frames": frames,
        }
        zf.writestr("manifest.json", json.dumps(manifest), compress_type=zipfile.ZIP_DEFLATED)
    return buf.getvalue()


ARKIT_TO_OPENCV_4 = np.eye(4)
ARKIT_TO_OPENCV_4[:3, :3] = ARKIT_TO_OPENCV


def frame_poses(spec: SynthScanSpec | None = None) -> list[Pose]:
    """Model-space -> OpenCV colour-camera pose of every frame (ground truth for tests)."""
    spec = spec or SynthScanSpec()
    G = anchor_from_model(spec)
    T_cam = np.eye(4)
    T_cam[:3, 3] = [0.0, 0.0, spec.camera_distance_m]
    out = []
    for yaw in spec.yaws_deg:
        T_face = np.eye(4)
        T_face[:3, :3] = rotation_from_euler_yxz_degrees(yaw, spec.pitch_deg, 0.0)
        M = ARKIT_TO_OPENCV_4 @ np.linalg.inv(T_cam) @ T_face @ G
        out.append(Pose(M[:3, :3], M[:3, 3]))
    return out


def make_photos_package(images: list[tuple[bytes, Intrinsics]]) -> bytes:
    """A `.afscan` in "photos" mode (1-3 JPEG frames, no depth)."""
    buf = io.BytesIO()
    frames = []
    with zipfile.ZipFile(buf, "w") as zf:
        for i, (jpg, K) in enumerate(images):
            prefix = f"frames/{i:04d}_"
            zf.writestr(zipfile.ZipInfo(prefix + "color.jpg"), jpg, compress_type=zipfile.ZIP_STORED)
            face = {
                "imageWidth": K.width,
                "imageHeight": K.height,
                "cameraIntrinsics": [K.fx, 0.0, K.cx, 0.0, K.fy, K.cy, 0.0, 0.0, 1.0],
            }
            zf.writestr(prefix + "face.json", json.dumps(face), compress_type=zipfile.ZIP_DEFLATED)
            frames.append(
                {
                    "index": i,
                    "timestamp": float(i),
                    "color": prefix + "color.jpg",
                    "depth": None,
                    "face": prefix + "face.json",
                }
            )
        manifest = {
            "format": "afscan",
            "version": 1,
            "createdAt": "2026-11-29T18:02:11Z",
            "app": {"version": "1.0.0 (1)"},
            "device": {"model": "iPhone16,1", "os": "18.1"},
            "mode": "photos",
            "subjectRef": "synthetic",
            "frames": frames,
        }
        zf.writestr("manifest.json", json.dumps(manifest), compress_type=zipfile.ZIP_DEFLATED)
    return buf.getvalue()
