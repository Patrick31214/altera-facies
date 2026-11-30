"""Assemble the per-job outputs shared by every source (photos, TrueDepth scan, built-in models)."""

from __future__ import annotations

import io
from collections.abc import Callable
from dataclasses import dataclass, field
from typing import Any

import numpy as np
from PIL import Image

from face_engine.anatomy.pack import AnatomyPack, layer_statuses
from face_engine.anatomy.warp import warp_pack
from face_engine.export.gltf import build_glb, head_lods
from face_engine.geometry.camera import Intrinsics, Pose
from face_engine.i18n import SUPPORTED_LOCALES, t
from face_engine.landmarks.canonical import N_MESH
from face_engine.landmarks.regions import FACE_REGIONS, REGIONS_VERSION
from face_engine.measure.hairline import SurfacePoint
from face_engine.measure.report import measure, named_landmarks
from face_engine.morphable.assets import ModelAssets
from face_engine.pipeline.dumps import dumps
from face_engine.types import F64, U8, Arr

COORDINATES = {
    "units": "m",
    "up": "+y",
    "forward": "+z (out of the face)",
    "left": "+x (the subject's left)",
    "handedness": "right",
}

FILE_GLB = "head.glb"
FILE_PARAMS = "model_params.json"
FILE_LANDMARKS = "landmarks.json"
FILE_MEASUREMENTS = "measurements.json"
FILE_QUALITY = "quality.json"
FILE_ASYMMETRY = "asymmetry.f32"
FILE_DISPLACEMENT = "displacement.png"
FILE_OFFSETS = "vertex_offsets.f32"
FILE_ANATOMY_PREFIX = "anatomy/"
FILE_REGIONS = "regions.json"
FILE_REGION_MAP = "regions.u8"


ProgressFn = Callable[[str, float], None]


def _r(values: F64, nd: int = 6) -> list[float]:
    return [round(float(v), nd) for v in np.asarray(values).reshape(-1)]


@dataclass
class ViewRecord:
    label: str
    pose: Pose
    K: Intrinsics

    def to_json(self) -> dict[str, Any]:
        return {
            "view": self.label,
            "rotation": [_r(row) for row in self.pose.R],
            "translation": _r(self.pose.t),
            "intrinsics": {
                "fx": round(self.K.fx, 4),
                "fy": round(self.K.fy, 4),
                "cx": round(self.K.cx, 4),
                "cy": round(self.K.cy, 4),
                "width": self.K.width,
                "height": self.K.height,
            },
            "convention": "opencv (x right, y down, z forward); X_cam = R @ X_model + t",
        }


@dataclass
class HeadResult:
    """Everything a pipeline produced, before serialisation."""

    source: str
    fidelity: str
    """"estimated" (photos), "precise" (TrueDepth) or "reference" (built-in model)."""
    vertices: F64
    betas: F64
    texture: U8
    quality: dict[str, Any]
    profile_visible: bool
    fitted_expression: F64 | None = None
    fitted_jaw: F64 | None = None
    vertex_offsets: F64 | None = None
    normal_map: U8 | None = None
    displacement: tuple[Arr, float, float] | None = None
    """(uint16 image, offset_m, scale_m) with value_m = offset + scale * pixel."""
    accuracy_mm: float | None = None
    views: list[ViewRecord] = field(default_factory=list)
    trichion: SurfacePoint | None = None
    """Hairline point detected in the frontal image (None when not visible)."""


def _png16(img: Arr) -> bytes:
    buf = io.BytesIO()
    Image.fromarray(np.ascontiguousarray(img.astype(np.uint16))).save(buf, format="PNG", optimize=False)
    return buf.getvalue()


def regions_document() -> bytes:
    """`regions.json`: the facial region ids, their labels and the per-vertex map file."""
    return dumps(
        {
            "version": REGIONS_VERSION,
            "regions": [
                {"id": rid, "label": {loc: t(f"face_region.{rid}", loc) for loc in SUPPORTED_LOCALES}}
                for rid in FACE_REGIONS
            ],
            "vertexRegion": FILE_REGION_MAP,
            "none": 255,
            "sides": "left and right are the subject's own sides",
        }
    )


def finalize(
    assets: ModelAssets,
    head: HeadResult,
    *,
    anatomy: AnatomyPack | None,
    progress: ProgressFn | None = None,
) -> tuple[dict[str, bytes], dict[str, Any]]:
    model = assets.model
    files: dict[str, bytes] = {}
    if progress:
        progress("measurements", 0.85)
    meas = measure(assets, head.vertices, profile_visible=head.profile_visible, trichion=head.trichion)
    per_vertex = np.asarray(meas.pop("_perVertexAsymmetryMm"), dtype=np.float32)
    files[FILE_ASYMMETRY] = per_vertex.astype("<f4").tobytes()

    if progress:
        progress("export", 0.9)
    extras = {
        "source": head.source,
        "fidelity": head.fidelity,
        "model": model.name,
        "modelSha256": model.sha256,
        "uvLayout": model.uv.name,
        "units": "m",
        "accuracyMm": head.accuracy_mm,
    }
    copyright_text = f"Head topology: {model.attribution}"
    lods = head_lods(head.vertices, model.faces, model.uv, with_tangents=head.normal_map is not None)
    files[FILE_GLB] = build_glb(
        lods,
        base_color_rgb=head.texture,
        normal_map_rgb=head.normal_map,
        extras=extras,
        copyright_text=copyright_text,
    )

    params: dict[str, Any] = {
        "model": {
            "name": model.name,
            "sha256": model.sha256,
            "licence": model.licence,
            "attribution": model.attribution,
            "nShape": model.n_shape,
            "nExpression": model.n_expr,
            "uvLayout": model.uv.name,
        },
        "shape": _r(head.betas),
        "expression": [0.0] * model.n_expr,
        "pose": {k: [0.0, 0.0, 0.0] for k in ("root", "neck", "jaw", "eyeLeft", "eyeRight")},
        "neutralised": True,
        "fittedExpression": None if head.fitted_expression is None else _r(head.fitted_expression),
        "fittedJawPose": None if head.fitted_jaw is None else _r(head.fitted_jaw),
        "vertexOffsets": None,
        "views": [v.to_json() for v in head.views],
        "coordinateSystem": COORDINATES,
    }
    if head.vertex_offsets is not None:
        files[FILE_OFFSETS] = np.asarray(head.vertex_offsets, dtype="<f4").tobytes()
        params["vertexOffsets"] = {"file": FILE_OFFSETS, "dtype": "float32", "shape": [model.n_vertices, 3]}
    files[FILE_PARAMS] = dumps(params)

    files[FILE_REGIONS] = regions_document()
    files[FILE_REGION_MAP] = np.ascontiguousarray(assets.face_regions, dtype=np.uint8).tobytes()

    lm = assets.landmarks(head.vertices)
    files[FILE_LANDMARKS] = dumps(
        {
            "named": named_landmarks(assets, head.vertices, trichion=head.trichion),
            "mediapipe": [_r(p) for p in lm[:N_MESH]],
            "coordinateSystem": COORDINATES,
        }
    )

    meas_doc = {
        "fidelity": head.fidelity,
        "source": head.source,
        **meas,
        "asymmetryMap": {"file": FILE_ASYMMETRY, "dtype": "float32", "unit": "mm", "perModelVertex": True},
    }
    if head.displacement is not None:
        img, off, scale = head.displacement
        files[FILE_DISPLACEMENT] = _png16(img)
        head.quality["displacement"] = {
            "file": FILE_DISPLACEMENT,
            "encoding": "uint16, value_m = offsetM + scaleM * pixel, along the surface normal",
            "offsetM": round(off, 8),
            "scaleM": round(scale, 10),
        }
    files[FILE_MEASUREMENTS] = dumps(meas_doc)

    layers = layer_statuses(anatomy)
    if anatomy is not None:
        if progress:
            progress("anatomy", 0.95)
        for name, data in warp_pack(assets, anatomy, head.vertices).items():
            files[FILE_ANATOMY_PREFIX + name] = data
    head.quality["fidelity"] = head.fidelity
    head.quality["accuracyMm"] = head.accuracy_mm
    files[FILE_QUALITY] = dumps(head.quality)
    summary = {
        "source": head.source,
        "fidelity": head.fidelity,
        "accuracyMm": head.accuracy_mm,
        "model": {"name": model.name, "sha256": model.sha256, "uvLayout": model.uv.name},
        "anatomy": {"layers": layers, "pack": None if anatomy is None else anatomy.summary()},
        "measurements": meas_doc,
        "quality": head.quality,
    }
    return files, summary
