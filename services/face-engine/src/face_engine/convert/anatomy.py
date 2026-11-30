"""`face-engine convert-anatomy`: a licensed vendor anatomy model -> an `af-anatomy-pack` v1 directory (and ZIP).

The vendor model has one mesh/node per structure and one node for the vendor's skin. A mapping file names the skin
node and, for every other node (by name or glob), its layer, structure id and labels; plus the anchors, the pack
identity and the licence.

Pipeline:
1. The vendor skin is placed (units, orientation and landmarks on renders, as in `convert.common`), scaled by the
   landmark similarity so it has the template's size, and the model is fitted to it (identity shape, pose,
   non-rigid offsets on the whole head). The fitted surface has the model topology and lies on the vendor skin.
2. Every structure point and anchor is carried from the vendor space to the template by the engine's own anatomy
   warp (`anatomy.warp.LayerWarp`) with the fitted surface as its source: within 6 mm of the skin a point keeps its
   surface embedding (triangle, barycentrics, normal offset), beyond 16 mm it follows a thin-plate-spline volumetric
   field (no folds), blended in between; points that would cross the template skin are pushed back below it.
3. Layers are written as glTF (one node per structure, `extras.label`, no node transforms, triangles only, template
   space), anchors as anchors.json, all checksummed in pack.json, with conversion_report.json (skin registration
   residuals, per-structure counts and depths, points pushed back inside). The result is loaded with `load_pack` as
   a final check.

Mapping file:

    {
      "packId": "...", "packVersion": "...", "vendor": "...",
      "licence": {"id": "...", "commercialUse": true, "attribution": "..."},
      "skin": "<skin node>",
      "ignore": ["<node or glob>", ...],
      "structures": [
        {"node": "<name or glob>", "layer": "muscles", "id": "frontalis_left",
         "label": {"pt-BR": "...", "en": "...", "es": "..."}, "kind": "...", "notes": "...",
         "splitSides": false}
      ],
      "anchors": [
        {"id": "G1", "layer": "muscles", "structure": "procerus",
         "position": [x, y, z]  |  {"node": "<node>", "vertex": <index>},
         "label": {...}, "technique": "...", "riskLevel": "low|medium|high"}
      ]
    }

Every node except the skin must match exactly one structure entry or an `ignore` pattern. Several nodes may map to
one structure id (merged). `splitSides: true` splits a structure at the template's midsagittal plane into
`<id>_left` (the subject's left, +x) and `<id>_right`. Structure ids follow `anatomy.pack.structure_id_problem`
(the shared muscle catalog). Anchor positions are in the vendor file's coordinates; `vertex` indexes the file's own
vertex numbering (OBJ `v` order, glTF POSITION order), which FBX does not keep (use an xyz there).
"""

from __future__ import annotations

import dataclasses
import fnmatch
import hashlib
import json
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Final

import numpy as np

from face_engine import __version__
from face_engine.anatomy.pack import (
    LAYER_IDS,
    PACK_FORMAT,
    PACK_LAYER_IDS,
    PACK_VERSION,
    load_pack,
    structure_id_problem,
)
from face_engine.anatomy.warp import LAYER_COLOURS, LayerWarp, embed, layer_rgba
from face_engine.convert.common import fit_head, place, surface_residuals
from face_engine.convert.head import deterministic_zip, sha256_file
from face_engine.convert.scene import Scene, SceneError, SceneMesh, load_scene, merge
from face_engine.export.gltf import NamedMesh, build_layer_glb
from face_engine.geometry.mesh import MeshQuery
from face_engine.geometry.rotation import kabsch
from face_engine.landmarks.detector import DetectedFace, detector
from face_engine.morphable.assets import ModelAssets
from face_engine.types import F64, I64, U8

Detect = Callable[[U8], list[DetectedFace]]
REPORT_FILE: Final = "conversion_report.json"
LOCALES: Final = ("pt-BR", "en", "es")
RISK_LEVELS: Final = ("low", "medium", "high")
TRANSLUCENT: Final = ("risk_zones", "fat", "smas_ligaments")


@dataclass(frozen=True)
class StructureSpec:
    pattern: str
    layer: str
    id: str
    labels: dict[str, str]
    extras: dict[str, str]
    split_sides: bool


@dataclass(frozen=True)
class Mapping:
    pack_id: str
    pack_version: str
    vendor: str
    licence: dict[str, Any]
    skin: str
    ignore: list[str]
    structures: list[StructureSpec]
    anchors: list[dict[str, Any]]


def _labels(value: Any, where: str) -> dict[str, str]:
    if not isinstance(value, dict) or any(
        not isinstance(value.get(loc), str) or not value[loc] for loc in LOCALES
    ):
        raise SceneError("mapping_invalid", detail=f"{where}: label needs pt-BR, en and es")
    return {loc: str(value[loc]) for loc in LOCALES}


def _text(doc: dict[str, Any], key: str) -> str:
    v = doc.get(key)
    if not isinstance(v, str) or not v.strip():
        raise SceneError("mapping_invalid", detail=f"{key} is required")
    return v


def read_mapping(path: Path) -> Mapping:
    try:
        doc = json.loads(path.read_text("utf-8"))
    except (OSError, ValueError) as exc:
        raise SceneError("mapping_invalid", detail=str(exc)[:120]) from exc
    if not isinstance(doc, dict):
        raise SceneError("mapping_invalid", detail="not an object")
    licence = doc.get("licence")
    if (
        not isinstance(licence, dict)
        or not isinstance(licence.get("id"), str)
        or not licence.get("attribution")
    ):
        raise SceneError("licence_invalid", detail="licence needs id, commercialUse and attribution")
    if licence.get("commercialUse") is not True:
        raise SceneError("licence_not_commercial")
    specs: list[StructureSpec] = []
    entries = doc.get("structures")
    if not isinstance(entries, list) or not entries:
        raise SceneError("mapping_invalid", detail="structures is required")
    for i, e in enumerate(entries):
        if not isinstance(e, dict):
            raise SceneError("mapping_invalid", detail=f"structures[{i}]")
        layer = e.get("layer")
        if layer not in PACK_LAYER_IDS:
            raise SceneError("layer_unknown", layer=layer)
        sid = e.get("id")
        if not isinstance(sid, str):
            raise SceneError("mapping_invalid", detail=f"structures[{i}].id")
        split = bool(e.get("splitSides", False))
        for final in [f"{sid}_left", f"{sid}_right"] if split else [sid]:
            problem = structure_id_problem(str(layer), final)
            if problem is not None:
                raise SceneError("structure_id_invalid", structure=final, detail=problem)
        node = e.get("node")
        if not isinstance(node, str) or not node:
            raise SceneError("mapping_invalid", detail=f"structures[{i}].node")
        extras = {k: str(e[k]) for k in ("kind", "notes") if isinstance(e.get(k), str)}
        specs.append(StructureSpec(node, str(layer), sid, _labels(e.get("label"), sid), extras, split))
    anchors = doc.get("anchors") or []
    if not isinstance(anchors, list):
        raise SceneError("mapping_invalid", detail="anchors must be a list")
    known = {f"{sp.id}_{side}" for sp in specs if sp.split_sides for side in ("left", "right")}
    known |= {sp.id for sp in specs if not sp.split_sides}
    seen: set[str] = set()
    for a in anchors:
        aid = a.get("id") if isinstance(a, dict) else None
        if not isinstance(a, dict) or not isinstance(aid, str) or not aid or aid in seen:
            raise SceneError("anchor_invalid", anchor=aid or "?", detail="id missing or repeated")
        seen.add(aid)
        if a.get("layer") not in LAYER_IDS:
            raise SceneError("anchor_invalid", anchor=aid, detail="unknown layer")
        structure = str(a.get("structure", ""))
        if structure and structure not in known:
            raise SceneError("anchor_invalid", anchor=aid, detail=f"unknown structure {structure}")
        if a.get("riskLevel") is not None and a.get("riskLevel") not in RISK_LEVELS:
            raise SceneError("anchor_invalid", anchor=aid, detail="riskLevel must be low, medium or high")
        _labels(a.get("label"), aid)
    ignore = doc.get("ignore") or []
    if not isinstance(ignore, list) or not all(isinstance(x, str) for x in ignore):
        raise SceneError("mapping_invalid", detail="ignore must be a list of names or globs")
    return Mapping(
        _text(doc, "packId"),
        _text(doc, "packVersion"),
        _text(doc, "vendor"),
        dict(licence),
        _text(doc, "skin"),
        list(ignore),
        specs,
        list(anchors),
    )


def _assign_nodes(scene: Scene, mapping: Mapping) -> dict[int, list[str]]:
    """Structure entry index -> node names; refuses unmapped and ambiguous nodes."""
    out: dict[int, list[str]] = {i: [] for i in range(len(mapping.structures))}
    unmapped: list[str] = []
    for node in scene.nodes():
        if node == mapping.skin:
            continue
        hits = [i for i, s in enumerate(mapping.structures) if fnmatch.fnmatchcase(node, s.pattern)]
        if len(hits) > 1:
            raise SceneError("node_ambiguous", node=node)
        if hits:
            out[hits[0]].append(node)
        elif not any(fnmatch.fnmatchcase(node, p) for p in mapping.ignore):
            unmapped.append(node)
    if unmapped:
        raise SceneError("unmapped_nodes", nodes=", ".join(unmapped))
    for i, nodes in out.items():
        if not nodes:
            raise SceneError("mapping_invalid", detail=f"{mapping.structures[i].pattern} matches no node")
    return out


def _merge_plain(meshes: list[SceneMesh]) -> tuple[F64, I64]:
    pos: list[F64] = []
    faces: list[I64] = []
    base = 0
    for m in meshes:
        pos.append(m.positions)
        faces.append(m.faces + base)
        base += len(m.positions)
    return np.concatenate(pos), np.concatenate(faces)


def _split_sides(points_t: F64, faces: I64) -> dict[str, tuple[I64, I64]]:
    """Split triangles by the side (template x of the centroid): side -> (used vertex indices, compact faces)."""
    centroid_x = points_t[faces].mean(axis=1)[:, 0]
    out: dict[str, tuple[I64, I64]] = {}
    for side, sel in (("left", centroid_x >= 0.0), ("right", centroid_x < 0.0)):
        f = faces[sel]
        if len(f) == 0:
            continue
        used, inv = np.unique(f, return_inverse=True)
        out[side] = (used.astype(np.int64), inv.reshape(-1, 3).astype(np.int64))
    return out


def _anchor_position(a: dict[str, Any], scene: Scene) -> F64:
    pos = a.get("position")
    if isinstance(pos, list):
        p = np.asarray(pos, dtype=np.float64)
        if p.shape != (3,) or not np.all(np.isfinite(p)):
            raise SceneError("anchor_invalid", anchor=a.get("id"), detail="position must be [x, y, z]")
        return p
    if isinstance(pos, dict) and isinstance(pos.get("node"), str) and isinstance(pos.get("vertex"), int):
        for m in scene.meshes:
            if m.node == pos["node"]:
                if m.source_index is None:
                    raise SceneError(
                        "anchor_invalid", anchor=a.get("id"), detail="FBX keeps no vertex numbering"
                    )
                hit = np.nonzero(m.source_index == int(pos["vertex"]))[0]
                if len(hit):
                    return np.asarray(m.positions[int(hit[0])], dtype=np.float64)
        raise SceneError("anchor_invalid", anchor=a.get("id"), detail="node or vertex not found")
    raise SceneError("anchor_invalid", anchor=a.get("id"), detail="position is required")


def _stats(values: F64) -> dict[str, float]:
    if len(values) == 0:
        return {"min": 0.0, "median": 0.0, "max": 0.0}
    return {
        "min": round(float(values.min()), 3),
        "median": round(float(np.median(values)), 3),
        "max": round(float(values.max()), 3),
    }


def convert_anatomy(
    input_path: Path,
    mapping_path: Path,
    output_dir: Path,
    *,
    assets: ModelAssets,
    zip_path: Path | None = None,
    scale: float | None = None,
    landmarks: Path | None = None,
    detect: Detect | None = None,
) -> dict[str, Any]:
    """Write the pack to `output_dir` (usable as FACE_ENGINE_ANATOMY_DIR) and the ZIP if asked; returns the report."""
    model = assets.model
    mapping = read_mapping(mapping_path)
    scene = load_scene(input_path)
    skin_meshes = [m for m in scene.meshes if m.node == mapping.skin]
    if not skin_meshes:
        raise SceneError("skin_node_missing", node=mapping.skin)
    nodes_of = _assign_nodes(scene, mapping)
    anchor_positions = [_anchor_position(a, scene) for a in mapping.anchors]
    skin = merge(skin_meshes, scene.textures)
    placement, working, lms = place(
        skin, assets, detect or detector().detect, scale_override=scale, landmarks_file=landmarks
    )
    # Bring the vendor head to the template's size (landmark similarity), then fit the model to it.
    template_lm = assets.landmarks(model.v_template)
    use = lms.weights > 0
    _, _, size = kabsch(lms.points[use], template_lm[use], lms.weights[use], scale=True)
    working_v = working.positions * size
    lms_scaled = dataclasses.replace(lms, points=lms.points * size)
    fit = fit_head(assets, working_v, working.faces, lms_scaled)
    source = fit.vertices @ fit.G[:3, :3].T + fit.G[:3, 3]
    residuals = surface_residuals(assets, fit, working_v, working.faces)
    warp = LayerWarp(assets, model.v_template, source_vertices=source)

    def to_working(points: F64) -> F64:
        return np.asarray(placement.apply(points) * size)

    # The vendor skin itself, carried to the template: how far it ends up from the template skin.
    skin_w = to_working(skin.positions)
    skin_t = warp.apply(skin_w)
    skin_query = MeshQuery(model.v_template, model.faces[assets.skin_face_ids])
    vendor_skin_query = MeshQuery(working_v, np.asarray(working.faces, dtype=np.int32))
    skin_after = skin_query.closest(skin_t).distance * 1000.0

    layers: dict[str, list[NamedMesh]] = {}
    structure_report: list[dict[str, Any]] = []
    for i, spec in enumerate(mapping.structures):
        node_names = sorted(nodes_of[i])
        positions, faces = _merge_plain([m for m in scene.meshes if m.node in node_names])
        if len(faces) == 0:
            raise SceneError("structure_empty", structure=spec.id)
        pw = to_working(positions)
        stats: dict[str, Any] = {}
        e = embed(assets, pw, source)
        pt = warp.apply(pw, e, stats)
        pushed = np.asarray(stats["pushedInsideMask"], dtype=bool)
        source_depth = vendor_skin_query.closest(pw).distance * 1000.0
        whole = (np.arange(len(pt), dtype=np.int64), faces)
        parts = _split_sides(pt, faces) if spec.split_sides else {"": whole}
        for side, (used, ff) in parts.items():
            sid = f"{spec.id}_{side}" if side else spec.id
            if any(m.name == sid for m in layers.get(spec.layer, [])):
                raise SceneError("structure_id_invalid", structure=sid, detail="duplicate structure id")
            pp = pt[used]
            layers.setdefault(spec.layer, []).append(
                NamedMesh(sid, pp, ff.astype(np.int32), {"label": spec.labels, **spec.extras})
            )
            depth_after = skin_query.closest(pp).distance * 1000.0
            structure_report.append(
                {
                    "id": sid,
                    "layer": spec.layer,
                    "nodes": node_names,
                    "vertices": len(pp),
                    "triangles": len(ff),
                    "pushedInside": int(pushed[used].sum()),
                    "depthBelowSkinMm": _stats(depth_after),
                    "sourceDepthMm": _stats(source_depth[used]),
                }
            )

    anchors: list[dict[str, Any]] = []
    for a, position in zip(mapping.anchors, anchor_positions, strict=True):
        p = warp.apply(to_working(position[None, :]))[0]
        anchors.append(
            {
                "id": a["id"],
                "layer": a["layer"],
                "structure": str(a.get("structure", "")),
                "position": [round(float(c), 7) for c in p],
                "label": _labels(a.get("label"), a["id"]),
                "technique": a.get("technique"),
                "riskLevel": a.get("riskLevel"),
            }
        )

    files: dict[str, bytes] = {}
    entries = []
    copyright_text = f"Anatomy pack {mapping.pack_id} {mapping.pack_version} by {mapping.vendor}: " + str(
        mapping.licence.get("attribution", "")
    )
    for layer_id in sorted(layers):
        alpha = 0.55 if layer_id in TRANSLUCENT else 1.0
        data = build_layer_glb(
            sorted(layers[layer_id], key=lambda m: m.name),
            color_rgba=layer_rgba(LAYER_COLOURS[layer_id], alpha),
            extras={"layer": layer_id},
            copyright_text=copyright_text,
            layer_name=layer_id,
        )
        name = f"layers/{layer_id}.glb"
        files[name] = data
        entries.append({"id": layer_id, "file": name, "sha256": hashlib.sha256(data).hexdigest()})
    files["anchors.json"] = json.dumps(
        {"anchors": anchors}, sort_keys=True, indent=1, ensure_ascii=False
    ).encode()
    report: dict[str, Any] = {
        "format": "af-conversion-report",
        "version": 1,
        "kind": "anatomy",
        "engine": __version__,
        "packId": mapping.pack_id,
        "template": {"model": model.name, "sha256": model.sha256},
        "input": {
            "file": input_path.name,
            "sha256": sha256_file(input_path),
            "format": scene.format,
            "nodes": len(scene.nodes()),
            "skinVertices": len(skin.positions),
        },
        "placement": placement.to_json(),
        "landmarks": {
            "source": lms.source,
            "used": int(use.sum()),
            "detectedPoseDeg": None if lms.detected_pose_deg is None else list(lms.detected_pose_deg),
        },
        "skinRegistration": {
            "sizeScale": round(float(size), 5),
            "landmarkRigidRmsMm": round(fit.landmark_rms_mm, 3),
            "shapeFitRmsMm": round(fit.shape_fit_rms_mm, 3),
            "nonRigidRmsMm": round(fit.nonrigid_rms_mm, 3),
            "fittedSurfaceToVendorSkin": residuals,
            "vendorSkinToTemplateSkinMm": {
                "mean": round(float(skin_after.mean()), 3),
                "p95": round(float(np.percentile(skin_after, 95)), 3),
                "max": round(float(skin_after.max()), 3),
            },
        },
        "structures": structure_report,
        "anchors": len(anchors),
    }
    report_bytes = json.dumps(report, sort_keys=True, indent=1, ensure_ascii=False).encode()
    files[REPORT_FILE] = report_bytes
    manifest = {
        "format": PACK_FORMAT,
        "version": PACK_VERSION,
        "packId": mapping.pack_id,
        "packVersion": mapping.pack_version,
        "vendor": mapping.vendor,
        "licence": mapping.licence,
        "template": {"model": model.name, "sha256": model.sha256},
        "units": "m",
        "layers": entries,
        "anchors": {"file": "anchors.json", "sha256": hashlib.sha256(files["anchors.json"]).hexdigest()},
        "report": {"file": REPORT_FILE, "sha256": hashlib.sha256(report_bytes).hexdigest()},
    }
    files["pack.json"] = json.dumps(manifest, sort_keys=True, indent=1, ensure_ascii=False).encode()
    output_dir.mkdir(parents=True, exist_ok=True)
    (output_dir / "layers").mkdir(exist_ok=True)
    for name, data in files.items():
        (output_dir / name).write_bytes(data)
    # Final check with the engine's own loader.
    load_pack(output_dir, model_name=model.name, model_sha256=model.sha256)
    if zip_path is not None:
        zip_path.parent.mkdir(parents=True, exist_ok=True)
        zip_path.write_bytes(deterministic_zip(files))
    return report
