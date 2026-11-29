"""Reader for scan package v1 (`.afscan`, contracts.md section 5), with strict validation.

Safety: only the documented entry names are accepted (no absolute paths, no `..`), the archive and each entry
are size-limited, and compression ratios are bounded (zip-bomb protection). Nothing is extracted to disk.
"""

from __future__ import annotations

import json
import math
import re
import zipfile
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import numpy as np

from face_engine.geometry.camera import Intrinsics
from face_engine.imaging import DecodedImage, ImageDecodeError, decode_image
from face_engine.types import F32, F64

MAX_PACKAGE_BYTES = 150 * 1024 * 1024
MAX_UNCOMPRESSED_BYTES = 600 * 1024 * 1024
MAX_ENTRY_RATIO = 200.0
MAX_FRAMES = 60
N_ARKIT_VERTICES = 1220
_ENTRY = re.compile(r"^(manifest\.json|frames/\d{4}_(color\.(jpg|jpeg|heic)|depth\.bin|face\.json))$")


class ScanPackageError(ValueError):
    def __init__(self, key: str, **params: object) -> None:
        super().__init__(key)
        self.key = key
        self.params = params


@dataclass(frozen=True)
class ScanFrame:
    index: int
    timestamp: float
    yaw_deg: float | None
    pitch_deg: float | None
    color: DecodedImage
    K_color: Intrinsics
    camera_transform: F64
    """4x4 camera -> ARKit world."""
    face_transform: F64 | None
    """4x4 face anchor -> ARKit world."""
    face_vertices: F64 | None
    """(1220, 3) face-anchor space, metres."""
    blend_shapes: dict[str, float]
    depth: F32 | None
    """(h, w) metres, NaN where empty."""
    K_depth: Intrinsics | None


@dataclass(frozen=True)
class ScanPackage:
    mode: str
    created_at: str
    device_model: str
    app_version: str
    neutral_declared: bool | None
    frames: list[ScanFrame]


def _matrix4(values: Any, name: str, index: int) -> F64:
    arr = np.asarray(values, dtype=np.float64)
    if arr.shape != (16,) or not np.all(np.isfinite(arr)):
        raise ScanPackageError("scan.bad_face_json", index=index, detail=f"{name} must have 16 numbers")
    m = arr.reshape(4, 4).T  # column-major
    if not np.allclose(m[3], [0.0, 0.0, 0.0, 1.0], atol=1e-4):
        raise ScanPackageError("scan.bad_face_json", index=index, detail=f"{name} is not a rigid transform")
    R = m[:3, :3]
    if not np.allclose(R @ R.T, np.eye(3), atol=2e-3) or np.linalg.det(R) < 0:
        raise ScanPackageError("scan.bad_face_json", index=index, detail=f"{name} is not a rotation")
    return m


def intrinsics_from_list(values: Any, width: int, height: int, index: int, name: str) -> Intrinsics:
    arr = np.asarray(values, dtype=np.float64)
    if arr.shape != (9,) or not np.all(np.isfinite(arr)):
        raise ScanPackageError("scan.bad_face_json", index=index, detail=f"{name} must have 9 numbers")
    # The contract lists [fx, 0, cx, 0, fy, cy, 0, 0, 1] (row-major); a column-major ARKit dump puts cx, cy at
    # positions 6 and 7. Accept both, unambiguously.
    if arr[2] > 1.0 and arr[5] > 1.0 and abs(arr[6]) < 1e-9 and abs(arr[7]) < 1e-9:
        K = Intrinsics.from_matrix(arr, width, height, column_major=False)
    elif arr[6] > 1.0 and arr[7] > 1.0 and abs(arr[2]) < 1e-9 and abs(arr[5]) < 1e-9:
        K = Intrinsics.from_matrix(arr, width, height, column_major=True)
    else:
        raise ScanPackageError("scan.bad_face_json", index=index, detail=f"{name} is not a pinhole matrix")
    if K.fx <= 0 or K.fy <= 0:
        raise ScanPackageError("scan.bad_face_json", index=index, detail=f"{name} has a non-positive focal")
    return K


def _int_field(doc: dict[str, Any], key: str, index: int) -> int:
    v = doc.get(key)
    if not isinstance(v, int) or isinstance(v, bool) or not 1 <= v <= 20000:
        raise ScanPackageError("scan.bad_face_json", index=index, detail=f"{key} must be a positive integer")
    return v


def read_scan_package(path: Path) -> ScanPackage:
    size = path.stat().st_size
    if size > MAX_PACKAGE_BYTES:
        raise ScanPackageError("scan.too_large")
    try:
        zf = zipfile.ZipFile(path)
    except (zipfile.BadZipFile, OSError) as exc:
        raise ScanPackageError("scan.not_zip") from exc
    with zf:
        infos = {}
        total = 0
        for info in zf.infolist():
            name = info.filename
            if info.is_dir():
                continue
            if not _ENTRY.match(name):
                raise ScanPackageError("scan.unsafe_entry", name=name[:80])
            if name in infos:
                raise ScanPackageError("scan.unsafe_entry", name=name[:80])
            total += info.file_size
            if total > MAX_UNCOMPRESSED_BYTES:
                raise ScanPackageError("scan.too_large")
            if info.compress_size > 0 and info.file_size / info.compress_size > MAX_ENTRY_RATIO:
                raise ScanPackageError("scan.unsafe_entry", name=name[:80])
            infos[name] = info

        def read(name: str) -> bytes:
            if name not in infos:
                raise ScanPackageError("scan.missing_entry", name=name)
            data = zf.read(infos[name])
            if len(data) != infos[name].file_size:
                raise ScanPackageError("scan.unsafe_entry", name=name)
            return data

        try:
            manifest = json.loads(read("manifest.json"))
        except ValueError as exc:
            raise ScanPackageError("scan.bad_manifest", detail="JSON") from exc
        if not isinstance(manifest, dict) or manifest.get("format") != "afscan":
            raise ScanPackageError("scan.bad_manifest", detail="format")
        if manifest.get("version") != 1:
            raise ScanPackageError("scan.unsupported_version", version=str(manifest.get("version"))[:16])
        mode = manifest.get("mode")
        if mode not in ("truedepth", "photos"):
            raise ScanPackageError("scan.bad_manifest", detail="mode")
        frames_doc = manifest.get("frames")
        if not isinstance(frames_doc, list) or not frames_doc:
            raise ScanPackageError("scan.no_frames")
        if len(frames_doc) > MAX_FRAMES:
            raise ScanPackageError("scan.too_many_frames", count=len(frames_doc))
        if mode == "photos" and len(frames_doc) > 3:
            raise ScanPackageError("scan.mode_mismatch", mode=mode)
        expr = manifest.get("expressionCheck") or {}
        neutral = expr.get("neutral") if isinstance(expr.get("neutral"), bool) else None
        frames: list[ScanFrame] = []
        seen: set[int] = set()
        for fd in frames_doc:
            if not isinstance(fd, dict):
                raise ScanPackageError("scan.bad_manifest", detail="frame")
            idx = fd.get("index")
            if not isinstance(idx, int) or isinstance(idx, bool) or idx in seen or not 0 <= idx <= 9999:
                raise ScanPackageError("scan.bad_manifest", detail="frame index")
            seen.add(idx)
            frames.append(_read_frame(fd, idx, mode, read))
        frames.sort(key=lambda f: f.index)
        return ScanPackage(
            mode=mode,
            created_at=str(manifest.get("createdAt", ""))[:40],
            device_model=str((manifest.get("device") or {}).get("model", ""))[:40],
            app_version=str((manifest.get("app") or {}).get("version", ""))[:40],
            neutral_declared=neutral,
            frames=frames,
        )


def _opt_float(v: Any) -> float | None:
    if isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v):
        return float(v)
    return None


def _read_frame(fd: dict[str, Any], idx: int, mode: str, read: Any) -> ScanFrame:
    prefix = f"frames/{idx:04d}_"
    color_name = fd.get("color")
    face_name = fd.get("face")
    depth_name = fd.get("depth")
    if not isinstance(color_name, str) or not color_name.startswith(prefix):
        raise ScanPackageError("scan.bad_manifest", detail=f"frame {idx} color")
    if not isinstance(face_name, str) or face_name != prefix + "face.json":
        raise ScanPackageError("scan.bad_manifest", detail=f"frame {idx} face")
    if mode == "truedepth" and depth_name != prefix + "depth.bin":
        raise ScanPackageError("scan.mode_mismatch", mode=mode)
    if mode == "photos" and depth_name is not None:
        raise ScanPackageError("scan.mode_mismatch", mode=mode)
    try:
        face = json.loads(read(face_name))
    except ValueError as exc:
        raise ScanPackageError("scan.bad_face_json", index=idx, detail="JSON") from exc
    if not isinstance(face, dict):
        raise ScanPackageError("scan.bad_face_json", index=idx, detail="object")
    try:
        color = decode_image(read(color_name))
    except ImageDecodeError as exc:
        raise ScanPackageError("scan.bad_image", index=idx) from exc
    w = _int_field(face, "imageWidth", idx)
    h = _int_field(face, "imageHeight", idx)
    if (color.width, color.height) != (w, h):
        raise ScanPackageError(
            "scan.bad_face_json", index=idx, detail="image size differs from imageWidth/Height"
        )
    if "cameraIntrinsics" in face:
        K_color = intrinsics_from_list(face["cameraIntrinsics"], w, h, idx, "cameraIntrinsics")
    elif mode == "photos":
        from face_engine.geometry.camera import DEFAULT_FOCAL_35MM  # noqa: PLC0415

        K_color = Intrinsics.from_focal_35mm(color.focal_35mm or DEFAULT_FOCAL_35MM, w, h)
    else:
        raise ScanPackageError("scan.bad_face_json", index=idx, detail="cameraIntrinsics missing")
    cam_t = _matrix4(face["cameraTransform"], "cameraTransform", idx) if "cameraTransform" in face else None
    face_t = _matrix4(face["faceTransform"], "faceTransform", idx) if "faceTransform" in face else None
    verts = None
    if "faceVertices" in face:
        verts = np.asarray(face["faceVertices"], dtype=np.float64)
        if verts.shape != (N_ARKIT_VERTICES, 3) or not np.all(np.isfinite(verts)):
            raise ScanPackageError("scan.bad_face_json", index=idx, detail="faceVertices must be 1220 x 3")
    shapes: dict[str, float] = {}
    for k, v in (face.get("blendShapes") or {}).items():
        fv = _opt_float(v)
        if isinstance(k, str) and fv is not None:
            shapes[k[:40]] = fv
    depth = None
    K_depth = None
    if mode == "truedepth":
        if cam_t is None or face_t is None:
            raise ScanPackageError("scan.bad_face_json", index=idx, detail="ARKit transforms missing")
        dw = _int_field(face, "depthWidth", idx)
        dh = _int_field(face, "depthHeight", idx)
        raw = read(depth_name)
        if len(raw) != dw * dh * 4:
            raise ScanPackageError("scan.bad_depth", index=idx, detail="size")
        depth = np.frombuffer(raw, dtype="<f4").reshape(dh, dw).astype(np.float32)
        finite = np.isfinite(depth)
        if finite.any() and (depth[finite].min() < 0.0 or depth[finite].max() > 10.0):
            raise ScanPackageError("scan.bad_depth", index=idx, detail="range")
        K_depth = intrinsics_from_list(face.get("depthIntrinsics"), dw, dh, idx, "depthIntrinsics")
    return ScanFrame(
        index=idx,
        timestamp=_opt_float(fd.get("timestamp")) or 0.0,
        yaw_deg=_opt_float(fd.get("yawDeg")),
        pitch_deg=_opt_float(fd.get("pitchDeg")),
        color=color,
        K_color=K_color,
        camera_transform=cam_t if cam_t is not None else np.eye(4),
        face_transform=face_t,
        face_vertices=verts,
        blend_shapes=shapes,
        depth=depth,
        K_depth=K_depth,
    )
