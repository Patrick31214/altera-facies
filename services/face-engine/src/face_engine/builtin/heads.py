"""Built-in reference heads (`model_female`, `model_male`): explain treatments without any patient photo.

Each head is a directory under FACE_ENGINE_BUILTIN_DIR named after its id, holding licensed assets authored on
the same head model as the engine:

    <id>/head.json
    <id>/albedo.png            base colour in the model's UV layout (square, power of two)
    <id>/offsets.f32           optional (V, 3) float32 little-endian per-vertex offsets on top of the shape
    <id>/normal.png            optional tangent-space normal map in the same UV layout

`head.json`:

    {
      "format": "af-builtin-head", "version": 1, "id": "model_female",
      "licence": {"id": "...", "commercialUse": true, "attribution": "..."},
      "template": {"model": "flame2023_open", "sha256": "<model file SHA-256>", "uvLayout": "flame2023_open"},
      "shape": [<= n_shape floats],
      "files": {"albedo": {"file": "albedo.png", "sha256": "..."},
                "offsets": {"file": "offsets.f32", "sha256": "..."},
                "normal": {"file": "normal.png", "sha256": "..."}}
    }

A head that is not installed is reported as `not_installed`; it is never replaced by a generated face.
"""

from __future__ import annotations

import hashlib
import json
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Final

import cv2
import numpy as np
from PIL import Image

from face_engine.i18n import t
from face_engine.morphable.model import MorphableModel
from face_engine.pipeline.outputs import HeadResult
from face_engine.types import F64, U8, Arr

BUILTIN_IDS: Final = ("model_female", "model_male")
MAX_TEXTURE_SIDE = 8192


class BuiltinHeadError(RuntimeError):
    pass


class BuiltinNotInstalledError(BuiltinHeadError):
    def __init__(self, head_id: str) -> None:
        super().__init__(head_id)
        self.head_id = head_id


@dataclass(frozen=True)
class BuiltinHead:
    id: str
    licence: dict[str, Any]
    betas: F64
    offsets: F64
    albedo: U8
    normal: U8 | None


def _sha(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def _file(root: Path, entry: Any, name: str) -> Path:
    if not isinstance(entry, dict):
        raise BuiltinHeadError(f"{name}: missing file entry")
    rel = str(entry.get("file", ""))
    p = (root / rel).resolve()
    if root.resolve() not in p.parents or not p.is_file():
        raise BuiltinHeadError(f"{name}: file not found or outside the head directory")
    if _sha(p) != str(entry.get("sha256", "")).lower():
        raise BuiltinHeadError(f"{name}: checksum mismatch")
    return p


def _image(path: Path) -> U8:
    with Image.open(path) as img:
        if img.width != img.height or img.width & (img.width - 1) or img.width > MAX_TEXTURE_SIDE:
            raise BuiltinHeadError(
                f"{path.name}: texture must be square, power of two, at most {MAX_TEXTURE_SIDE}"
            )
        return np.asarray(img.convert("RGB"), dtype=np.uint8)


def head_status(root: Path, head_id: str) -> str:
    return "installed" if (root / head_id / "head.json").is_file() else "not_installed"


def load_builtin(root: Path, head_id: str, model: MorphableModel) -> BuiltinHead:
    if head_id not in BUILTIN_IDS:
        raise BuiltinHeadError(f"unknown built-in head {head_id}")
    head_dir = root / head_id
    manifest_path = head_dir / "head.json"
    if not manifest_path.is_file():
        raise BuiltinNotInstalledError(head_id)
    doc = json.loads(manifest_path.read_text("utf-8"))
    if doc.get("format") != "af-builtin-head" or doc.get("version") != 1 or doc.get("id") != head_id:
        raise BuiltinHeadError("head.json is not an af-builtin-head v1 manifest for this id")
    if (doc.get("licence") or {}).get("commercialUse") is not True:
        raise BuiltinHeadError("the built-in head licence must allow commercial use")
    tpl = doc.get("template") or {}
    if tpl.get("model") != model.name or str(tpl.get("sha256", "")).lower() != model.sha256:
        raise BuiltinHeadError("built-in head authored on a different head model")
    if tpl.get("uvLayout") != model.uv.name:
        raise BuiltinHeadError("built-in head texture uses a different UV layout")
    shape = np.asarray(doc.get("shape") or [], dtype=np.float64)
    if shape.ndim != 1 or len(shape) > model.n_shape or not np.all(np.isfinite(shape)):
        raise BuiltinHeadError("invalid shape coefficients")
    betas = np.zeros(model.n_shape)
    betas[: len(shape)] = shape
    files = doc.get("files") or {}
    albedo = _image(_file(head_dir, files.get("albedo"), "albedo"))
    offsets = np.zeros((model.n_vertices, 3))
    if files.get("offsets"):
        raw = _file(head_dir, files["offsets"], "offsets").read_bytes()
        if len(raw) != model.n_vertices * 12:
            raise BuiltinHeadError("offsets file has the wrong size")
        offsets = np.frombuffer(raw, dtype="<f4").reshape(-1, 3).astype(np.float64)
        if not np.all(np.isfinite(offsets)) or np.abs(offsets).max() > 0.05:
            raise BuiltinHeadError("offsets out of range")
    normal = _image(_file(head_dir, files["normal"], "normal")) if files.get("normal") else None
    return BuiltinHead(head_id, dict(doc["licence"]), betas, offsets, albedo, normal)


def reconstruct_builtin(
    model: MorphableModel, head: BuiltinHead, texture_size: int, locale: str
) -> HeadResult:
    vertices = model.shaped(head.betas) + head.offsets
    albedo: Arr = head.albedo
    if albedo.shape[0] != texture_size:
        albedo = np.asarray(cv2.resize(albedo, (texture_size, texture_size), interpolation=cv2.INTER_AREA))
    normal: Arr | None = head.normal
    if normal is not None and normal.shape[0] != texture_size:
        normal = np.asarray(cv2.resize(normal, (texture_size, texture_size), interpolation=cv2.INTER_AREA))
    return HeadResult(
        source=head.id,
        fidelity="reference",
        vertices=vertices,
        betas=head.betas,
        texture=np.asarray(albedo, dtype=np.uint8),
        quality={
            "status": "accepted",
            "builtin": {"id": head.id, "label": t(f"source.{head.id}", locale), "licence": head.licence},
        },
        profile_visible=True,
        vertex_offsets=head.offsets if np.any(head.offsets) else None,
        normal_map=None if normal is None else np.asarray(normal, dtype=np.uint8),
    )
