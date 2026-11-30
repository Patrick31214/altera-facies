"""`face-engine convert-head`: a licensed textured head scan -> an `af-builtin-head` v1 directory (and ZIP).

Pipeline: load the mesh and its texture (OBJ/MTL, glTF/GLB, FBX) -> units and orientation (renders + MediaPipe, or
manual landmarks) -> template alignment, identity shape and pose fit on the whole head, non-rigid per-vertex
offsets (`convert.common`) -> albedo baked into the model's UV layout: for every texel, the point on the fitted
surface casts a ray along its normal (both ways, up to TRANSFER_MAX_M) to the scan, and the scan texture is sampled
at the hit's texture coordinates. Texels whose ray finds no scan surface are filled on the mesh, not in the image
(seam-aware): per-vertex colours from the known texels, harmonic (Laplacian) interpolation over the mesh, then
barycentric interpolation back into the texels; the atlas gutter is dilated by push-pull. Optionally a tangent-space
normal map is built from the per-texel distance between the fitted surface and the scan.

The result is checksummed exactly as `builtin.heads.load_builtin` expects, with `template.sha256` = the active
model's digest, plus `conversion_report.json` (fit residuals in mm, texture coverage).
"""

from __future__ import annotations

import hashlib
import io
import json
import zipfile
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Final

import numpy as np
from PIL import Image
from scipy.sparse.linalg import spsolve

from face_engine import __version__
from face_engine.builtin.heads import BUILTIN_IDS, MAX_TEXTURE_SIDE
from face_engine.convert.common import fit_head, place, sample_textures, surface_residuals
from face_engine.convert.scene import SceneError, TexturedMesh, load_scene, merge
from face_engine.geometry.mesh import connected_components, uniform_laplacian, vertex_normals
from face_engine.geometry.raycast import RayCaster
from face_engine.landmarks.detector import DetectedFace, detector
from face_engine.morphable.assets import ModelAssets
from face_engine.scan.register import DISPLACEMENT_LIMIT_M, normal_map_from_displacement
from face_engine.texture.fill import push_pull
from face_engine.types import F64, U8, Arr

TRANSFER_MAX_M: Final = 0.01
REPORT_FILE: Final = "conversion_report.json"
ZIP_DATE: Final = (1980, 1, 1, 0, 0, 0)
MAX_OFFSET_M: Final = 0.05
Detect = Callable[[U8], list[DetectedFace]]


def read_licence(path: Path) -> dict[str, Any]:
    """The licence document: `id`, `commercialUse: true` and `attribution` are required."""
    try:
        doc = json.loads(path.read_text("utf-8"))
    except (OSError, ValueError) as exc:
        raise SceneError("licence_invalid", detail=str(exc)[:120]) from exc
    if not isinstance(doc, dict) or not isinstance(doc.get("id"), str) or not doc["id"].strip():
        raise SceneError("licence_invalid", detail="id is required")
    if not isinstance(doc.get("attribution"), str) or not doc["attribution"].strip():
        raise SceneError("licence_invalid", detail="attribution is required")
    if doc.get("commercialUse") is not True:
        raise SceneError("licence_not_commercial")
    return doc


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as fh:
        for chunk in iter(lambda: fh.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def png_bytes(img: Arr) -> bytes:
    buf = io.BytesIO()
    Image.fromarray(np.ascontiguousarray(img)).save(buf, format="PNG", optimize=False, compress_level=6)
    return buf.getvalue()


def deterministic_zip(files: dict[str, bytes]) -> bytes:
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as zf:
        for name in sorted(files):
            info = zipfile.ZipInfo(name, date_time=ZIP_DATE)
            info.create_system = 0
            info.external_attr = 0o644 << 16
            info.compress_type = zipfile.ZIP_STORED if name.endswith(".png") else zipfile.ZIP_DEFLATED
            zf.writestr(info, files[name], compress_type=info.compress_type, compresslevel=9)
    return buf.getvalue()


@dataclass(frozen=True)
class BakeResult:
    albedo: U8
    normal: U8 | None
    stats: dict[str, Any]


def _harmonic_fill(n_vertices: int, faces: Arr, values: F64, known: Arr) -> F64:
    """Fill unknown vertex values by harmonic interpolation on the mesh (per connected component)."""
    out = values.copy()
    unknown = ~known
    if not unknown.any():
        return out
    comps = connected_components(n_vertices, faces)
    fallback = np.median(values[known], axis=0) if known.any() else np.full(values.shape[1], 0.75)
    for c in np.unique(comps[unknown]):
        if not (known & (comps == c)).any():
            out[unknown & (comps == c)] = fallback
    solvable = unknown & np.isin(comps, np.unique(comps[known]))
    if solvable.any():
        L = uniform_laplacian(n_vertices, faces).tocsr()
        u = np.nonzero(solvable)[0]
        k = np.nonzero(~solvable)[0]
        A = L[u][:, u].tocsc()
        B = L[u][:, k]
        rhs = -(B @ out[k])
        sol = spsolve(A, rhs)
        out[u] = np.asarray(sol).reshape(len(u), -1)
    return out


def bake_from_surface(
    assets: ModelAssets,
    vertices_model: F64,
    G: F64,
    scan: TexturedMesh,
    size: int,
    *,
    normal_map: bool,
) -> BakeResult:
    """Albedo (and optionally a normal map) in the model's UV layout, transferred from the scan along normals."""
    model = assets.model
    raster = assets.uv_raster(size)
    V = vertices_model @ G[:3, :3].T + G[:3, 3]
    N_v = vertex_normals(V, model.faces)
    P = np.asarray(raster.interp @ V)
    N = np.asarray(raster.interp @ N_v)
    N /= np.maximum(np.linalg.norm(N, axis=1, keepdims=True), 1e-12)
    caster = RayCaster(scan.positions, scan.faces)
    hits, signed = caster.cast_both_ways(P, N, TRANSFER_MAX_M)
    known = hits.hit
    colour = np.zeros((len(P), 3))
    if known.any():
        colour[known] = sample_textures(scan, hits.face[known], hits.bary[known])
    # Seam-aware fill: through the mesh (vertex colours, harmonic interpolation), not across the UV image.
    W = raster.interp
    num = np.asarray(W.T @ (colour * known[:, None]))
    den = np.asarray(W.T @ known.astype(np.float64)).reshape(-1)
    v_known = den > 1e-6
    vcol = np.zeros((model.n_vertices, 3))
    vcol[v_known] = num[v_known] / den[v_known, None]
    vcol = _harmonic_fill(model.n_vertices, model.faces, vcol, v_known)
    filled = np.asarray(W @ vcol)
    texel = np.where(known[:, None], colour, filled)
    img = np.zeros((size, size, 3), dtype=np.float32)
    img[raster.rows, raster.cols] = texel.astype(np.float32)
    img = push_pull(img, raster.mask)  # gutter dilation; covered texels are kept exactly
    albedo = np.clip(img * 255.0 + 0.5, 0, 255).astype(np.uint8)

    normal = None
    if normal_map:
        disp = np.zeros((size, size), dtype=np.float32)
        dknown = np.zeros((size, size), dtype=bool)
        d = np.clip(np.nan_to_num(signed), -DISPLACEMENT_LIMIT_M, DISPLACEMENT_LIMIT_M)
        disp[raster.rows[known], raster.cols[known]] = d[known].astype(np.float32)
        dknown[raster.rows[known], raster.cols[known]] = True
        disp = push_pull(disp, dknown)
        normal = normal_map_from_displacement(assets, vertices_model, disp, size)

    face_tex = assets.face_mask[model.faces].all(axis=1)[raster.tri[raster.rows, raster.cols]]
    stats = {
        "size": size,
        "transferMaxMm": TRANSFER_MAX_M * 1000.0,
        "rayHitFraction": round(float(known.mean()), 4),
        "faceRayHitFraction": round(float(known[face_tex].mean()) if face_tex.any() else 0.0, 4),
        "filledFraction": round(float((~known).mean()), 4),
        "meanTransferDistanceMm": round(
            float(np.abs(signed[known]).mean() * 1000.0) if known.any() else 0.0, 3
        ),
        "normalMap": normal is not None,
    }
    return BakeResult(albedo, normal, stats)


def convert_head(
    input_path: Path,
    head_id: str,
    licence_path: Path,
    output_dir: Path,
    *,
    assets: ModelAssets,
    zip_path: Path | None = None,
    scale: float | None = None,
    landmarks: Path | None = None,
    texture_size: int = 2048,
    normal_map: bool = False,
    detect: Detect | None = None,
) -> dict[str, Any]:
    """Write `<output_dir>/<head_id>/` (usable as FACE_ENGINE_BUILTIN_DIR) and the ZIP if asked; returns the report."""
    if head_id not in BUILTIN_IDS:
        raise SceneError("head_id_unknown", headId=head_id)
    if texture_size & (texture_size - 1) or not 256 <= texture_size <= MAX_TEXTURE_SIDE:
        raise SceneError("texture_size_invalid", size=texture_size)
    licence = read_licence(licence_path)
    model = assets.model
    scene = load_scene(input_path)
    mesh = merge(scene.meshes, scene.textures)
    if not scene.textures or (mesh.face_texture < 0).all():
        raise SceneError("no_texture")
    placement, working, lms = place(
        mesh, assets, detect or detector().detect, scale_override=scale, landmarks_file=landmarks
    )
    fit = fit_head(assets, working.positions, working.faces, lms)
    max_offset = float(np.abs(fit.offsets).max())
    if max_offset > MAX_OFFSET_M:
        raise SceneError("offsets_out_of_range", maxMm=round(max_offset * 1000.0, 1))
    bake = bake_from_surface(assets, fit.vertices, fit.G, working, texture_size, normal_map=normal_map)

    files: dict[str, bytes] = {
        "albedo.png": png_bytes(bake.albedo),
        "offsets.f32": np.asarray(fit.offsets, dtype="<f4").tobytes(),
    }
    if bake.normal is not None:
        files["normal.png"] = png_bytes(bake.normal)
    residuals = surface_residuals(assets, fit, working.positions, working.faces)
    report: dict[str, Any] = {
        "format": "af-conversion-report",
        "version": 1,
        "kind": "builtin_head",
        "engine": __version__,
        "headId": head_id,
        "template": {"model": model.name, "sha256": model.sha256, "uvLayout": model.uv.name},
        "input": {
            "file": input_path.name,
            "sha256": sha256_file(input_path),
            "format": scene.format,
            "meshes": len(scene.meshes),
            "vertices": len(mesh.positions),
            "triangles": len(mesh.faces),
            "textures": len(scene.textures),
        },
        "placement": placement.to_json(),
        "landmarks": {
            "source": lms.source,
            "used": int((lms.weights > 0).sum()),
            "orientationCandidates": lms.orientation_candidates,
            "detectedPoseDeg": None if lms.detected_pose_deg is None else list(lms.detected_pose_deg),
            "rigidRmsMm": round(fit.landmark_rms_mm, 3),
            "similarityScale": round(fit.similarity_scale, 5),
        },
        "fit": {
            "shapeFitRmsMm": round(fit.shape_fit_rms_mm, 3),
            "nonRigidRmsMm": round(fit.nonrigid_rms_mm, 3),
            "dataVertices": fit.data_vertices,
            "maxOffsetMm": round(max_offset * 1000.0, 3),
        },
        "residuals": residuals,
        "texture": bake.stats,
    }
    report_bytes = json.dumps(report, sort_keys=True, indent=1).encode("utf-8")
    files[REPORT_FILE] = report_bytes
    entries = {
        key: {"file": name, "sha256": hashlib.sha256(files[name]).hexdigest()}
        for key, name in (("albedo", "albedo.png"), ("offsets", "offsets.f32"), ("normal", "normal.png"))
        if name in files
    }
    head_doc = {
        "format": "af-builtin-head",
        "version": 1,
        "id": head_id,
        "licence": licence,
        "vendor": str(licence.get("vendor", "")) or None,
        "headVersion": str(licence.get("version", "")) or None,
        "template": {"model": model.name, "sha256": model.sha256, "uvLayout": model.uv.name},
        "shape": [round(float(b), 8) for b in fit.betas],
        "files": entries,
        "report": {"file": REPORT_FILE, "sha256": hashlib.sha256(report_bytes).hexdigest()},
        "source": {"file": input_path.name, "sha256": report["input"]["sha256"]},
    }
    files["head.json"] = json.dumps(head_doc, sort_keys=True, indent=1, ensure_ascii=False).encode("utf-8")
    target = output_dir / head_id
    target.mkdir(parents=True, exist_ok=True)
    for name, data in files.items():
        (target / name).write_bytes(data)
    if zip_path is not None:
        zip_path.parent.mkdir(parents=True, exist_ok=True)
        zip_path.write_bytes(deterministic_zip(files))
    return report
