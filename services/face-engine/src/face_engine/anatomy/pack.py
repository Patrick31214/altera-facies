"""Anatomy layer pack format ("af-anatomy-pack" v1) and loader.

A pack holds the anatomy meshes authored on the FLAME 2023 Open *template* (neutral shape, zero pose, metres,
model coordinates) plus injection-point anchors. The engine warps every layer to each patient's head.

Directory layout (mounted read-only at FACE_ENGINE_ANATOMY_DIR):

    pack.json
    layers/<layer id>.glb      one binary glTF per layer; each node is one structure
    anchors.json               injection-point anchors

`pack.json`:

    {
      "format": "af-anatomy-pack", "version": 1,
      "packId": "vendor-pack", "packVersion": "1.0.0", "vendor": "...",
      "licence": {"id": "...", "commercialUse": true, "attribution": "..."},
      "template": {"model": "flame2023_open", "sha256": "<SHA-256 of the FLAME 2023 Open file>"},
      "units": "m",
      "layers": [{"id": "muscles", "file": "layers/muscles.glb", "sha256": "<hex>"}],
      "anchors": {"file": "anchors.json", "sha256": "<hex>"}
    }

Layer glTF rules: triangle meshes only, positions in template space, no node transforms; `node.name` is the
structure id and `node.extras.label` holds {"pt-BR", "en", "es"} names (optional `extras.kind`, `extras.notes`).

`anchors.json`: {"anchors": [{"id", "layer", "structure", "position": [x, y, z], "label": {...},
"technique": "...", "riskLevel": "low|medium|high"}]}

Structure ids match `^[a-z][a-z0-9_]*$` and are unique within a layer. Muscles use the catalog ids shared with the
web and iOS AR mirrors (`MUSCLE_GROUPS_CENTRAL` as `<group>`, `MUSCLE_GROUPS_PAIRED` as `<group>_left` /
`<group>_right`, left = the subject's own left); other muscles a vendor provides keep any snake_case id.

Layer ids are those of contracts.md section 6. `skin` is the reconstructed surface itself (always available)
and `planned_points` are clinic data anchored by the engine; every other layer is `not_installed` until a
licensed pack provides it. Nothing is ever synthesised in their place.
"""

from __future__ import annotations

import hashlib
import json
import logging
import re
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Final

import numpy as np

from face_engine.export.gltf_read import read_meshes
from face_engine.i18n import t
from face_engine.types import F64, I32

log = logging.getLogger(__name__)

LAYER_IDS: Final = (
    "skin",
    "fat",
    "smas_ligaments",
    "muscles",
    "arteries",
    "veins",
    "nerves",
    "bone",
    "risk_zones",
    "planned_points",
)
PACK_LAYER_IDS: Final = tuple(i for i in LAYER_IDS if i not in ("skin", "planned_points"))
PACK_FORMAT: Final = "af-anatomy-pack"
PACK_VERSION: Final = 1
MAX_PACK_FILE_BYTES: Final = 512 * 1024 * 1024
STRUCTURE_ID_PATTERN: Final = re.compile(r"^[a-z][a-z0-9_]*$")
MUSCLE_GROUPS_CENTRAL: Final = ("procerus", "orbicularis_oris", "mentalis")
MUSCLE_GROUPS_PAIRED: Final = (
    "corrugator",
    "frontalis",
    "orbicularis_oculi",
    "zygomaticus_major",
    "zygomaticus_minor",
    "levator_labii_alaeque_nasi",
    "nasalis",
    "risorius",
    "depressor_anguli_oris",
    "depressor_labii_inferioris",
    "masseter",
    "platysma",
)


def structure_id_problem(layer_id: str, structure_id: str) -> str | None:
    """Why `structure_id` is not allowed in `layer_id` (None when it is valid)."""
    if not STRUCTURE_ID_PATTERN.match(structure_id):
        return "structure ids must match ^[a-z][a-z0-9_]*$"
    if layer_id == "muscles":
        base, _, side = structure_id.rpartition("_")
        if structure_id in MUSCLE_GROUPS_PAIRED:
            return f"paired muscle {structure_id} needs a side: {structure_id}_left or {structure_id}_right"
        if side in ("left", "right") and base in MUSCLE_GROUPS_CENTRAL:
            return f"central muscle {base} has no side: use {base}"
    return None


class AnatomyPackError(RuntimeError):
    pass


class AnatomyPackIncompatibleError(AnatomyPackError):
    """The pack was authored on a different head-model template than the one in use."""


@dataclass(frozen=True)
class Structure:
    id: str
    labels: dict[str, str]
    vertices: F64
    faces: I32
    extras: dict[str, Any]


@dataclass(frozen=True)
class Anchor:
    id: str
    layer: str
    structure: str
    position: F64
    labels: dict[str, str]
    technique: str | None
    risk_level: str | None


@dataclass
class AnatomyPack:
    pack_id: str
    pack_version: str
    vendor: str
    licence: dict[str, Any]
    template_model: str
    template_sha256: str
    layers: dict[str, list[Structure]]
    anchors: list[Anchor]
    manifest_sha256: str = ""
    """SHA-256 of pack.json, which pins every other file by checksum: the pack's identity."""
    _cache: dict[str, object] = field(default_factory=dict, repr=False)

    def summary(self) -> dict[str, Any]:
        return {
            "packId": self.pack_id,
            "packVersion": self.pack_version,
            "vendor": self.vendor,
            "licence": self.licence,
            "layers": sorted(self.layers),
            "anchors": len(self.anchors),
            "manifestSha256": self.manifest_sha256,
        }


def _sha256(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as fh:
        for chunk in iter(lambda: fh.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def _safe_child(root: Path, rel: str) -> Path:
    p = (root / rel).resolve()
    if root.resolve() not in p.parents:
        raise AnatomyPackError(f"pack path escapes the pack directory: {rel}")
    if not p.is_file():
        raise AnatomyPackError(f"pack file missing: {rel}")
    if p.stat().st_size > MAX_PACK_FILE_BYTES:
        raise AnatomyPackError(f"pack file too large: {rel}")
    return p


def _labels(value: Any, fallback: str) -> dict[str, str]:
    if isinstance(value, dict) and all(isinstance(k, str) and isinstance(v, str) for k, v in value.items()):
        return {k: v for k, v in value.items() if k in ("pt-BR", "en", "es")} or {"pt-BR": fallback}
    return {"pt-BR": fallback}


def load_pack(root: Path, *, model_name: str, model_sha256: str) -> AnatomyPack | None:
    """Load the pack at `root`; None when no pack is installed. Raises on a corrupt or incompatible pack."""
    manifest_path = root / "pack.json"
    if not manifest_path.is_file():
        return None
    try:
        manifest = json.loads(manifest_path.read_text("utf-8"))
    except (OSError, ValueError) as exc:
        raise AnatomyPackError(f"pack.json is not valid JSON: {exc}") from exc
    if manifest.get("format") != PACK_FORMAT or manifest.get("version") != PACK_VERSION:
        raise AnatomyPackError("pack.json is not an af-anatomy-pack v1 manifest")
    licence = manifest.get("licence") or {}
    if licence.get("commercialUse") is not True:
        raise AnatomyPackError("the anatomy pack licence must allow commercial use")
    template = manifest.get("template") or {}
    if template.get("model") != model_name or str(template.get("sha256", "")).lower() != model_sha256:
        raise AnatomyPackIncompatibleError(
            f"pack authored on {template.get('model')} ({template.get('sha256')}), engine runs {model_name} "
            f"({model_sha256})"
        )
    if manifest.get("units", "m") != "m":
        raise AnatomyPackError("pack units must be metres")

    layers: dict[str, list[Structure]] = {}
    for entry in manifest.get("layers") or []:
        layer_id = entry.get("id")
        if layer_id not in PACK_LAYER_IDS:
            raise AnatomyPackError(f"unknown or reserved layer id: {layer_id}")
        if layer_id in layers:
            raise AnatomyPackError(f"duplicate layer: {layer_id}")
        path = _safe_child(root, str(entry.get("file", "")))
        if _sha256(path) != str(entry.get("sha256", "")).lower():
            raise AnatomyPackError(f"checksum mismatch for layer {layer_id}")
        structures = []
        seen_ids: set[str] = set()
        for mesh in read_meshes(path.read_bytes()):
            problem = structure_id_problem(layer_id, mesh.name)
            if problem is not None:
                raise AnatomyPackError(f"layer {layer_id}: structure {mesh.name!r}: {problem}")
            if mesh.name in seen_ids:
                raise AnatomyPackError(f"layer {layer_id}: duplicate structure id {mesh.name}")
            seen_ids.add(mesh.name)
            if mesh.has_transform:
                raise AnatomyPackError(f"layer {layer_id}: node transforms are not allowed ({mesh.name})")
            if len(mesh.faces) == 0:
                raise AnatomyPackError(f"layer {layer_id}: structure {mesh.name} has no triangles")
            structures.append(
                Structure(
                    id=mesh.name,
                    labels=_labels(mesh.extras.get("label"), mesh.name),
                    vertices=mesh.positions,
                    faces=mesh.faces,
                    extras={k: v for k, v in mesh.extras.items() if k != "label"},
                )
            )
        if not structures:
            raise AnatomyPackError(f"layer {layer_id} has no structures")
        layers[layer_id] = structures

    anchors: list[Anchor] = []
    anchors_entry = manifest.get("anchors")
    if anchors_entry:
        path = _safe_child(root, str(anchors_entry.get("file", "")))
        if _sha256(path) != str(anchors_entry.get("sha256", "")).lower():
            raise AnatomyPackError("checksum mismatch for anchors")
        doc = json.loads(path.read_text("utf-8"))
        seen: set[str] = set()
        for a in doc.get("anchors") or []:
            pos = np.asarray(a.get("position"), dtype=np.float64)
            if pos.shape != (3,) or not np.all(np.isfinite(pos)):
                raise AnatomyPackError(f"anchor {a.get('id')} has an invalid position")
            aid = str(a.get("id"))
            if aid in seen:
                raise AnatomyPackError(f"duplicate anchor id {aid}")
            seen.add(aid)
            layer = str(a.get("layer"))
            if layer not in LAYER_IDS:
                raise AnatomyPackError(f"anchor {aid} references unknown layer {layer}")
            anchors.append(
                Anchor(
                    id=aid,
                    layer=layer,
                    structure=str(a.get("structure", "")),
                    position=pos,
                    labels=_labels(a.get("label"), aid),
                    technique=a.get("technique"),
                    risk_level=a.get("riskLevel"),
                )
            )
    pack = AnatomyPack(
        pack_id=str(manifest.get("packId")),
        pack_version=str(manifest.get("packVersion")),
        vendor=str(manifest.get("vendor")),
        licence=licence,
        template_model=model_name,
        template_sha256=model_sha256,
        layers=layers,
        anchors=anchors,
        manifest_sha256=_sha256(manifest_path),
    )
    log.info("anatomy pack loaded", extra={"pack": pack.pack_id, "layers": sorted(layers)})
    return pack


def layer_statuses(
    pack: AnatomyPack | None, *, incompatible: bool = False, locale: str = "pt-BR"
) -> list[dict[str, Any]]:
    out = []
    for layer_id in LAYER_IDS:
        if layer_id in ("skin", "planned_points"):
            status = "available"
        elif incompatible:
            status = "incompatible"
        elif pack is not None and layer_id in pack.layers:
            status = "installed"
        else:
            status = "not_installed"
        out.append({"id": layer_id, "label": t(f"layer.{layer_id}", locale), "status": status})
    return out
