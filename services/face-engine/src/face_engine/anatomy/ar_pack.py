"""AR layer packs for the web AR mirror (`mediapipe_face_v1` UV layout).

The web mirror draws anatomy on the live MediaPipe face mesh (468 vertices) with the texture coordinates of the
Apache-2.0 MediaPipe canonical face model. A pack bakes one installed anatomy layer into an RGBA texture in that
layout:

1. the canonical face triangles are rasterised in UV space (2 x 2 samples per texel);
2. each sample's point on the canonical face is mapped to the template surface through the landmark embedding
   (barycentric interpolation of the embedded landmarks inside the canonical triangle), then snapped exactly onto
   the template skin by a short ray along the interpolated normal;
3. from the skin, a ray is cast inward along the normal (up to MAX_DEPTH_M) into the layer's structures;
4. the colour is the layer's legend colour; alpha falls with the depth of the first structure hit (deeper = more
   transparent, never below MIN_ALPHA_FRACTION of the layer's base alpha) and is 0 where no structure is hit.

Muscles also get a single-channel structure id map (`ids.png`: 0 = none, otherwise the 1-based index listed in
`pack.json`), so the client can highlight one muscle. The bytes are deterministic (fixed ZIP timestamps and
attributes, sorted entries, PNG without metadata) and cached under the data dir keyed by the pack's SHA-256.

The iOS app's `arkit_face_v1` packs would need ARKit's face texture layout, which is only available on the device
(ARFaceGeometry), so the server does not produce them.
"""

from __future__ import annotations

import hashlib
import io
import json
import os
import threading
import zipfile
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Final

import numpy as np
from PIL import Image

from face_engine.anatomy.pack import PACK_LAYER_IDS, AnatomyPack
from face_engine.anatomy.warp import LAYER_COLOURS
from face_engine.geometry.mesh import barycentric_interpolate, vertex_normals
from face_engine.geometry.raycast import RayCaster
from face_engine.landmarks.canonical import canonical_face
from face_engine.morphable.assets import ModelAssets
from face_engine.render.raster import rasterize
from face_engine.types import F64, U8, Arr

UV_LAYOUT: Final = "mediapipe_face_v1"
AR_FORMAT: Final = "af-ar-layer-pack"
AR_FORMAT_VERSION: Final = 1
AR_BAKE_VERSION: Final = 1
SUPERSAMPLE: Final = 2
MAX_DEPTH_M: Final = 0.03
"""Structures deeper than this below the skin are not drawn."""
FADE_DEPTH_M: Final = 0.025
"""Depth at which alpha reaches its minimum."""
MIN_ALPHA_FRACTION: Final = 0.25
START_OUTSIDE_M: Final = 0.0005
"""Inward rays start this far outside the skin, so structures touching the skin are found."""
SNAP_RANGE_M: Final = 0.004
BASE_ALPHA: Final = {"risk_zones": 0.5}
"""Layer base alpha (1.0 when absent): risk zones are translucent."""
ZIP_DATE: Final = (1980, 1, 1, 0, 0, 0)


class LayerNotInstalledError(Exception):
    def __init__(self, layer_id: str) -> None:
        super().__init__(layer_id)
        self.layer_id = layer_id


@dataclass(frozen=True)
class ArLayerBake:
    layer_id: str
    texture: U8
    """(N, N, 4) RGBA, sRGB colour."""
    id_map: U8 | None
    """(N, N) structure index (1-based, 0 = none); muscles only."""
    structures: list[dict[str, Any]]


def _srgb(hex_colour: str) -> tuple[int, int, int]:
    h = hex_colour.lstrip("#")
    return int(h[0:2], 16), int(h[2:4], 16), int(h[4:6], 16)


def _layer_mesh(pack: AnatomyPack, layer_id: str) -> tuple[F64, Arr, Arr]:
    """All structures of a layer as one mesh, with the (0-based) structure of every triangle."""
    verts: list[F64] = []
    faces: list[Arr] = []
    owner: list[Arr] = []
    base = 0
    for k, s in enumerate(sorted(pack.layers[layer_id], key=lambda s: s.id)):
        verts.append(s.vertices)
        faces.append(s.faces.astype(np.int64) + base)
        owner.append(np.full(len(s.faces), k, dtype=np.int64))
        base += len(s.vertices)
    return np.concatenate(verts), np.concatenate(faces), np.concatenate(owner)


def _smoothstep(x: F64) -> F64:
    c = np.clip(x, 0.0, 1.0)
    return np.asarray(c * c * (3.0 - 2.0 * c))


def bake_ar_layer(assets: ModelAssets, pack: AnatomyPack, layer_id: str, size: int) -> ArLayerBake:
    if layer_id not in PACK_LAYER_IDS or layer_id not in pack.layers:
        raise LayerNotInstalledError(layer_id)
    model = assets.model
    canon = canonical_face()
    n = size * SUPERSAMPLE
    screen = np.stack(
        [canon.uv[:, 0] * n - 0.5, (1.0 - canon.uv[:, 1]) * n - 0.5, np.ones(len(canon.uv))], axis=1
    )
    r = rasterize(screen, canon.faces, n, n, perspective=False)
    rows, cols = np.nonzero(r.tri >= 0)
    f = r.tri[rows, cols].astype(np.int64)
    b = r.bary[rows, cols].astype(np.float64)

    # Canonical point -> template surface (landmark embedding), with the interpolated template normal.
    emb = assets.embedding
    lm_points = assets.landmarks(model.v_template)[: len(canon.vertices)]
    tnormals = vertex_normals(model.v_template, model.faces)
    lm_normals = barycentric_interpolate(tnormals, model.faces, emb.face_index, emb.bary)
    P = barycentric_interpolate(lm_points, canon.faces, f, b)
    N = barycentric_interpolate(lm_normals, canon.faces, f, b)
    N /= np.maximum(np.linalg.norm(N, axis=1, keepdims=True), 1e-12)
    skin = RayCaster(model.v_template, model.faces[assets.skin_face_ids])
    snap, signed = skin.cast_both_ways(P, N, SNAP_RANGE_M)
    S = np.where(snap.hit[:, None], P + np.nan_to_num(signed)[:, None] * N, P)

    # Inward cast into the layer's structures.
    lv, lf, owner = _layer_mesh(pack, layer_id)
    hits = RayCaster(lv, lf).cast(S + START_OUTSIDE_M * N, -N, MAX_DEPTH_M + START_OUTSIDE_M)
    hit = hits.hit
    depth = np.maximum(hits.t - START_OUTSIDE_M, 0.0)
    base_alpha = BASE_ALPHA.get(layer_id, 1.0)
    a = np.where(
        hit, base_alpha * (1.0 - (1.0 - MIN_ALPHA_FRACTION) * _smoothstep(depth / FADE_DEPTH_M)), 0.0
    )
    alpha_ss = np.zeros((n, n))
    alpha_ss[rows, cols] = a
    alpha = alpha_ss.reshape(size, SUPERSAMPLE, size, SUPERSAMPLE).mean(axis=(1, 3))
    rgba = np.zeros((size, size, 4), dtype=np.uint8)
    rgba[..., :3] = np.asarray(_srgb(LAYER_COLOURS[layer_id]), dtype=np.uint8)
    rgba[..., 3] = np.clip(np.round(alpha * 255.0), 0, 255).astype(np.uint8)

    structures = sorted(pack.layers[layer_id], key=lambda s: s.id)
    id_map = None
    listed: list[dict[str, Any]] = []
    if layer_id == "muscles":
        k = len(structures)
        ids_ss = np.zeros((n, n), dtype=np.int64)
        ids_ss[rows[hit], cols[hit]] = owner[hits.face[hit]] + 1
        blocks = (
            ids_ss.reshape(size, SUPERSAMPLE, size, SUPERSAMPLE).transpose(0, 2, 1, 3).reshape(size, size, -1)
        )
        counts = np.stack([(blocks == i).sum(axis=2) for i in range(1, k + 1)], axis=2)
        best = np.argmax(counts, axis=2) + 1  # ties: lowest index
        id_map = np.where(counts.max(axis=2) > 0, best, 0).astype(np.uint8)
        listed = [{"id": s.id, "label": s.labels, "index": i + 1} for i, s in enumerate(structures)]
    return ArLayerBake(layer_id, rgba, id_map, listed)


def _png(img: Arr, mode: str) -> bytes:
    buf = io.BytesIO()
    Image.fromarray(np.ascontiguousarray(img), mode=mode).save(
        buf, format="PNG", optimize=False, compress_level=6
    )
    return buf.getvalue()


def _zip(entries: dict[str, bytes]) -> bytes:
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as zf:
        for name in sorted(entries):
            info = zipfile.ZipInfo(name, date_time=ZIP_DATE)
            info.create_system = 0
            info.external_attr = 0o644 << 16
            info.compress_type = zipfile.ZIP_STORED if name.endswith(".png") else zipfile.ZIP_DEFLATED
            zf.writestr(info, entries[name], compress_type=info.compress_type, compresslevel=9)
    return buf.getvalue()


def ar_pack_bytes(assets: ModelAssets, pack: AnatomyPack, layer_id: str, size: int) -> bytes:
    bake = bake_ar_layer(assets, pack, layer_id, size)
    texture = _png(bake.texture, "RGBA")
    doc: dict[str, Any] = {
        "format": AR_FORMAT,
        "formatVersion": AR_FORMAT_VERSION,
        "layerId": layer_id,
        "version": f"{pack.pack_version}+ar{AR_BAKE_VERSION}",
        "uvLayout": UV_LAYOUT,
        "uvConvention": "OBJ (v up): texture row 0 is v = 1",
        "texture": "texture.png",
        "textureSHA256": hashlib.sha256(texture).hexdigest(),
        "textureSize": size,
        "colour": LAYER_COLOURS[layer_id],
        "maxDepthMm": round(MAX_DEPTH_M * 1000.0, 3),
        "fadeDepthMm": round(FADE_DEPTH_M * 1000.0, 3),
        "licence": f"Anatomy pack {pack.pack_id} {pack.pack_version} by {pack.vendor}: "
        f"{pack.licence.get('attribution', '')}",
        "estimated": True,
        "labelKey": "label.anatomy_estimated",
        "anatomyPack": {
            "packId": pack.pack_id,
            "packVersion": pack.pack_version,
            "manifestSha256": pack.manifest_sha256,
        },
    }
    entries = {"texture.png": texture}
    if bake.id_map is not None:
        ids = _png(bake.id_map, "L")
        entries["ids.png"] = ids
        doc["structures"] = bake.structures
        doc["idMap"] = "ids.png"
        doc["idMapSHA256"] = hashlib.sha256(ids).hexdigest()
        doc["idMapEncoding"] = "uint8: 0 = no muscle, otherwise structures[].index"
    entries["pack.json"] = json.dumps(doc, ensure_ascii=False, sort_keys=True, indent=1).encode("utf-8")
    return _zip(entries)


class ArPackCache:
    """Baked packs on disk: <data_dir>/cache/ar-packs/<model>-<pack>/<layer>-v<bake>-<size>.zip."""

    def __init__(self, data_dir: Path) -> None:
        self.root = data_dir / "cache" / "ar-packs"
        self._locks: dict[str, threading.Lock] = {}
        self._guard = threading.Lock()

    def path(self, assets: ModelAssets, pack: AnatomyPack, layer_id: str, size: int) -> Path:
        key = f"{assets.model.sha256[:16]}-{pack.manifest_sha256}"
        return self.root / key / f"{layer_id}-v{AR_BAKE_VERSION}-{size}.zip"

    def get(self, assets: ModelAssets, pack: AnatomyPack, layer_id: str, size: int) -> bytes:
        if layer_id not in pack.layers:
            raise LayerNotInstalledError(layer_id)
        target = self.path(assets, pack, layer_id, size)
        with self._guard:
            lock = self._locks.setdefault(str(target), threading.Lock())
        with lock:
            if target.is_file():
                return target.read_bytes()
            data = ar_pack_bytes(assets, pack, layer_id, size)
            target.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
            tmp = target.with_name(f"{target.name}.{os.getpid()}.tmp")
            tmp.write_bytes(data)
            tmp.replace(target)
            return data
