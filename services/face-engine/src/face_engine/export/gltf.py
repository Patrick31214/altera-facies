"""glTF 2.0 binary export: meshopt-compressed geometry (EXT_meshopt_compression), WebP textures
(EXT_texture_webp) and levels of detail (MSFT_lod), deterministic byte for byte.

LOD0 keeps the full model topology. Vertices are split only where the UV layout has seams; the custom
attribute `_MODEL_VERTEX` (float, exact integer values) maps every glTF vertex back to its model (FLAME) vertex index.
UVs are converted to the glTF convention (origin at the top-left of the image).
"""

from __future__ import annotations

import io
import json
import struct
from dataclasses import dataclass, field
from typing import Any

import meshoptimizer as mo
import numpy as np
from PIL import Image

from face_engine import __version__
from face_engine.geometry.mesh import vertex_normals
from face_engine.morphable.model import UVLayout
from face_engine.types import F32, F64, I32, U8, Arr

GLB_MAGIC = 0x46546C67
CHUNK_JSON = 0x4E4F534A
CHUNK_BIN = 0x004E4942
ARRAY_BUFFER = 34962
ELEMENT_ARRAY_BUFFER = 34963
FLOAT = 5126
UNSIGNED_SHORT = 5123
UNSIGNED_INT = 5125
WEBP_QUALITY = 90
LOD_RATIOS = (1.0, 0.4, 0.12)
LOD_COVERAGE = (0.5, 0.2, 0.0)


@dataclass
class RenderMesh:
    positions: F32
    normals: F32
    uvs: F32
    """glTF convention (v down)."""
    indices: Arr
    model_vertex: Arr
    """(n,) uint32 source vertex index."""
    tangents: F32 | None = None
    extras: dict[str, Any] = field(default_factory=dict)


def split_for_uv(vertices: F64, faces: I32, uv: UVLayout) -> RenderMesh:
    """One glTF vertex per distinct (vertex, uv) corner pair, in first-use order (deterministic)."""
    corners = np.stack([faces.reshape(-1).astype(np.int64), uv.faces.reshape(-1).astype(np.int64)], axis=1)
    pairs, first, inverse = np.unique(corners, axis=0, return_index=True, return_inverse=True)
    order = np.argsort(first, kind="stable")
    rank = np.empty_like(order)
    rank[order] = np.arange(len(order))
    pairs = pairs[order]
    indices = rank[inverse.reshape(-1)].astype(np.uint32)
    normals = vertex_normals(vertices, faces)
    uvs = uv.coords[pairs[:, 1]].copy()
    uvs[:, 1] = 1.0 - uvs[:, 1]
    return RenderMesh(
        positions=vertices[pairs[:, 0]].astype(np.float32),
        normals=normals[pairs[:, 0]].astype(np.float32),
        uvs=uvs.astype(np.float32),
        indices=indices,
        model_vertex=pairs[:, 0].astype(np.uint32),
    )


def compute_tangents(mesh: RenderMesh) -> F32:
    """Per-vertex tangents (xyz, w = handedness) from UV gradients, orthogonalised against the normals."""
    p = mesh.positions.astype(np.float64)
    t = mesh.uvs.astype(np.float64) * np.array([1.0, -1.0])  # back to v-up for a right-handed basis
    tri = mesh.indices.reshape(-1, 3).astype(np.int64)
    e1 = p[tri[:, 1]] - p[tri[:, 0]]
    e2 = p[tri[:, 2]] - p[tri[:, 0]]
    d1 = t[tri[:, 1]] - t[tri[:, 0]]
    d2 = t[tri[:, 2]] - t[tri[:, 0]]
    det = d1[:, 0] * d2[:, 1] - d2[:, 0] * d1[:, 1]
    r = np.where(np.abs(det) < 1e-20, 0.0, 1.0 / np.where(np.abs(det) < 1e-20, 1.0, det))
    sdir = (e1 * d2[:, 1:2] - e2 * d1[:, 1:2]) * r[:, None]
    tdir = (e2 * d1[:, 0:1] - e1 * d2[:, 0:1]) * r[:, None]
    tan = np.zeros_like(p)
    bit = np.zeros_like(p)
    for k in range(3):
        np.add.at(tan, tri[:, k], sdir)
        np.add.at(bit, tri[:, k], tdir)
    n = mesh.normals.astype(np.float64)
    tan = tan - n * (n * tan).sum(axis=1, keepdims=True)
    norm = np.linalg.norm(tan, axis=1, keepdims=True)
    fallback = np.cross(n, np.array([0.0, 1.0, 0.0]))
    tan = np.where(norm > 1e-12, tan / np.maximum(norm, 1e-12), fallback)
    tan /= np.maximum(np.linalg.norm(tan, axis=1, keepdims=True), 1e-12)
    w = np.where((np.cross(n, tan) * bit).sum(axis=1) < 0.0, -1.0, 1.0)
    return np.asarray(np.concatenate([tan, w[:, None]], axis=1), dtype=np.float32)


def simplify(mesh: RenderMesh, ratio: float) -> RenderMesh:
    """meshoptimizer simplification with UV seams (mesh borders after splitting) locked."""
    if ratio >= 1.0:
        return mesh
    idx = mesh.indices.astype(np.uint32)
    target = max(int(len(idx) * ratio) // 3 * 3, 3)
    dest = np.zeros(len(idx), dtype=np.uint32)
    count = mo.simplify(
        dest,
        idx,
        np.ascontiguousarray(mesh.positions, dtype=np.float32),
        target_index_count=target,
        target_error=0.05,
        options=mo.SIMPLIFY_LOCK_BORDER,
    )
    new_idx = dest[:count]
    used, remap = np.unique(new_idx, return_inverse=True)
    return RenderMesh(
        positions=mesh.positions[used],
        normals=mesh.normals[used],
        uvs=mesh.uvs[used],
        indices=remap.astype(np.uint32),
        model_vertex=mesh.model_vertex[used],
        tangents=None if mesh.tangents is None else mesh.tangents[used],
    )


def optimise(mesh: RenderMesh) -> RenderMesh:
    """Vertex-cache then vertex-fetch optimisation (better compression and GPU efficiency)."""
    n = len(mesh.positions)
    idx = mesh.indices.astype(np.uint32)
    cache = np.zeros_like(idx)
    mo.optimize_vertex_cache(cache, idx, len(idx), n)
    remap = np.zeros(n, dtype=np.uint32)
    unique = mo.optimize_vertex_fetch_remap(remap, cache, len(cache), n)
    new_idx = np.zeros_like(cache)
    mo.remap_index_buffer(new_idx, cache, len(cache), remap)
    order = np.zeros(unique, dtype=np.int64)
    used = remap < unique
    order[remap[used]] = np.nonzero(used)[0]
    return RenderMesh(
        positions=mesh.positions[order],
        normals=mesh.normals[order],
        uvs=mesh.uvs[order],
        indices=new_idx,
        model_vertex=mesh.model_vertex[order],
        tangents=None if mesh.tangents is None else mesh.tangents[order],
        extras=mesh.extras,
    )


def encode_webp(rgb: U8, *, lossless: bool = False) -> bytes:
    buf = io.BytesIO()
    Image.fromarray(np.ascontiguousarray(rgb)).save(
        buf, format="WEBP", quality=WEBP_QUALITY, method=4, lossless=lossless, exact=True
    )
    return buf.getvalue()


class _Builder:
    def __init__(self) -> None:
        self.compressed = bytearray()
        self.fallback_size = 0
        self.buffer_views: list[dict[str, Any]] = []
        self.accessors: list[dict[str, Any]] = []

    def _align(self) -> None:
        while len(self.compressed) % 4:
            self.compressed.append(0)

    def _fallback_slot(self, size: int) -> int:
        off = self.fallback_size
        self.fallback_size += (size + 3) // 4 * 4
        return off

    def vertex_stream(self, data: Arr) -> int:
        data = np.ascontiguousarray(data)
        count = data.shape[0]
        stride = data.itemsize * (data.shape[1] if data.ndim == 2 else 1)
        mo.encode_vertex_version(0)
        encoded = mo.encode_vertex_buffer(
            data.reshape(count, -1).view(np.uint8).reshape(count, stride), count, stride
        )
        self._align()
        off = len(self.compressed)
        self.compressed += encoded
        fb = self._fallback_slot(count * stride)
        self.buffer_views.append(
            {
                "buffer": 1,
                "byteOffset": fb,
                "byteLength": count * stride,
                "byteStride": stride,
                "target": ARRAY_BUFFER,
                "extensions": {
                    "EXT_meshopt_compression": {
                        "buffer": 0,
                        "byteOffset": off,
                        "byteLength": len(encoded),
                        "byteStride": stride,
                        "count": count,
                        "mode": "ATTRIBUTES",
                    }
                },
            }
        )
        return len(self.buffer_views) - 1

    def index_stream(self, indices: Arr, vertex_count: int) -> tuple[int, int]:
        idx = indices.astype(np.uint32)
        mo.encode_index_version(1)
        encoded = mo.encode_index_buffer(idx, len(idx), vertex_count)
        use16 = vertex_count < 65536
        stride = 2 if use16 else 4
        self._align()
        off = len(self.compressed)
        self.compressed += encoded
        fb = self._fallback_slot(len(idx) * stride)
        self.buffer_views.append(
            {
                "buffer": 1,
                "byteOffset": fb,
                "byteLength": len(idx) * stride,
                "target": ELEMENT_ARRAY_BUFFER,
                "extensions": {
                    "EXT_meshopt_compression": {
                        "buffer": 0,
                        "byteOffset": off,
                        "byteLength": len(encoded),
                        "byteStride": stride,
                        "count": len(idx),
                        "mode": "TRIANGLES",
                    }
                },
            }
        )
        return len(self.buffer_views) - 1, UNSIGNED_SHORT if use16 else UNSIGNED_INT

    def raw(self, data: bytes) -> int:
        self._align()
        off = len(self.compressed)
        self.compressed += data
        self.buffer_views.append({"buffer": 0, "byteOffset": off, "byteLength": len(data)})
        return len(self.buffer_views) - 1

    def accessor(self, view: int, component: int, count: int, kind: str, **extra: Any) -> int:
        acc: dict[str, Any] = {"bufferView": view, "componentType": component, "count": count, "type": kind}
        acc.update(extra)
        self.accessors.append(acc)
        return len(self.accessors) - 1


def _round_list(a: Arr) -> list[float]:
    return [float(np.float32(x)) for x in a]


def build_glb(
    lods: list[RenderMesh],
    *,
    base_color_rgb: U8,
    normal_map_rgb: U8 | None,
    extras: dict[str, Any],
    copyright_text: str,
    node_name: str = "head",
) -> bytes:
    b = _Builder()
    meshes: list[dict[str, Any]] = []
    for lod_index, mesh in enumerate(lods):
        n = len(mesh.positions)
        attrs: dict[str, int] = {}
        pv = b.vertex_stream(mesh.positions.astype(np.float32))
        attrs["POSITION"] = b.accessor(
            pv,
            FLOAT,
            n,
            "VEC3",
            min=_round_list(mesh.positions.min(axis=0)),
            max=_round_list(mesh.positions.max(axis=0)),
        )
        attrs["NORMAL"] = b.accessor(b.vertex_stream(mesh.normals.astype(np.float32)), FLOAT, n, "VEC3")
        attrs["TEXCOORD_0"] = b.accessor(b.vertex_stream(mesh.uvs.astype(np.float32)), FLOAT, n, "VEC2")
        if mesh.tangents is not None:
            attrs["TANGENT"] = b.accessor(b.vertex_stream(mesh.tangents.astype(np.float32)), FLOAT, n, "VEC4")
        if lod_index == 0:
            # Float is exact for indices below 2**24 and is valid for custom attributes in every viewer.
            mv = b.vertex_stream(mesh.model_vertex.astype(np.float32))
            attrs["_MODEL_VERTEX"] = b.accessor(mv, FLOAT, n, "SCALAR")
        iv, itype = b.index_stream(mesh.indices, n)
        ia = b.accessor(iv, itype, len(mesh.indices), "SCALAR")
        meshes.append(
            {
                "name": f"{node_name}_lod{lod_index}",
                "primitives": [{"attributes": attrs, "indices": ia, "material": 0, "mode": 4}],
                "extras": {"lod": lod_index, **mesh.extras},
            }
        )

    images = [
        {"bufferView": b.raw(encode_webp(base_color_rgb)), "mimeType": "image/webp", "name": "base_color"}
    ]
    textures: list[dict[str, Any]] = [{"sampler": 0, "extensions": {"EXT_texture_webp": {"source": 0}}}]
    material: dict[str, Any] = {
        "name": "skin",
        "pbrMetallicRoughness": {
            "baseColorTexture": {"index": 0},
            "metallicFactor": 0.0,
            "roughnessFactor": 0.55,
        },
        "doubleSided": False,
    }
    if normal_map_rgb is not None:
        images.append(
            {
                "bufferView": b.raw(encode_webp(normal_map_rgb, lossless=True)),
                "mimeType": "image/webp",
                "name": "normal",
            }
        )
        textures.append({"sampler": 0, "extensions": {"EXT_texture_webp": {"source": 1}}})
        material["normalTexture"] = {"index": 1}

    nodes: list[dict[str, Any]] = [{"name": node_name, "mesh": 0}]
    if len(lods) > 1:
        nodes[0]["extensions"] = {"MSFT_lod": {"ids": list(range(1, len(lods)))}}
        nodes[0]["extras"] = {"MSFT_screencoverage": list(LOD_COVERAGE[: len(lods)])}
        for k in range(1, len(lods)):
            nodes.append({"name": f"{node_name}_lod{k}", "mesh": k})

    b._align()
    used = ["EXT_meshopt_compression", "EXT_texture_webp"] + (["MSFT_lod"] if len(lods) > 1 else [])
    gltf: dict[str, Any] = {
        "asset": {"version": "2.0", "generator": f"face-engine {__version__}", "copyright": copyright_text},
        "extensionsUsed": used,
        "extensionsRequired": ["EXT_meshopt_compression", "EXT_texture_webp"],
        "scene": 0,
        "scenes": [{"name": node_name, "nodes": [0], "extras": extras}],
        "nodes": nodes,
        "meshes": meshes,
        "materials": [material],
        "textures": textures,
        "images": images,
        "samplers": [{"magFilter": 9729, "minFilter": 9987, "wrapS": 33071, "wrapT": 33071}],
        "accessors": b.accessors,
        "bufferViews": b.buffer_views,
        "buffers": [
            {"byteLength": len(b.compressed)},
            {"byteLength": b.fallback_size, "extensions": {"EXT_meshopt_compression": {"fallback": True}}},
        ],
    }
    js = json.dumps(gltf, separators=(",", ":"), sort_keys=True, ensure_ascii=False).encode("utf-8")
    js += b" " * ((4 - len(js) % 4) % 4)
    binary = bytes(b.compressed)
    total = 12 + 8 + len(js) + 8 + len(binary)
    out = io.BytesIO()
    out.write(struct.pack("<III", GLB_MAGIC, 2, total))
    out.write(struct.pack("<II", len(js), CHUNK_JSON))
    out.write(js)
    out.write(struct.pack("<II", len(binary), CHUNK_BIN))
    out.write(binary)
    return out.getvalue()


def head_lods(vertices: F64, faces: I32, uv: UVLayout, *, with_tangents: bool) -> list[RenderMesh]:
    base = split_for_uv(vertices, faces, uv)
    if with_tangents:
        base.tangents = compute_tangents(base)
    lods = [optimise(base)]
    for ratio in LOD_RATIOS[1:]:
        lods.append(optimise(simplify(base, ratio)))
    return lods


# ------------------------------------------------------------------------------------------------------------
# Reader (used by tests and by consumers that need to verify a file): parses the GLB and decodes meshopt streams.


def read_glb(data: bytes) -> tuple[dict[str, Any], bytes]:
    magic, version, total = struct.unpack_from("<III", data, 0)
    if magic != GLB_MAGIC or version != 2 or total != len(data):
        raise ValueError("not a glTF 2.0 binary")
    jlen, jtype = struct.unpack_from("<II", data, 12)
    if jtype != CHUNK_JSON:
        raise ValueError("first chunk must be JSON")
    gltf = json.loads(data[20 : 20 + jlen])
    off = 20 + jlen
    blen, btype = struct.unpack_from("<II", data, off)
    if btype != CHUNK_BIN:
        raise ValueError("second chunk must be BIN")
    return gltf, data[off + 8 : off + 8 + blen]


def decode_accessor(gltf: dict[str, Any], binary: bytes, accessor_index: int) -> Arr:
    acc = gltf["accessors"][accessor_index]
    view = gltf["bufferViews"][acc["bufferView"]]
    ext = view["extensions"]["EXT_meshopt_compression"]
    src = binary[ext["byteOffset"] : ext["byteOffset"] + ext["byteLength"]]
    comps = {"SCALAR": 1, "VEC2": 2, "VEC3": 3, "VEC4": 4}[acc["type"]]
    dtype = {FLOAT: np.float32, UNSIGNED_INT: np.uint32, UNSIGNED_SHORT: np.uint16}[acc["componentType"]]
    if ext["mode"] == "TRIANGLES":
        out = mo.decode_index_buffer(ext["count"], ext["byteStride"], np.frombuffer(src, dtype=np.uint8))
        raw_bytes = np.asarray(out).view(np.uint8)[: ext["count"] * ext["byteStride"]]
        itype = np.uint16 if ext["byteStride"] == 2 else np.uint32
        return raw_bytes.view(itype).astype(np.int64)
    raw = mo.decode_vertex_buffer(ext["count"], ext["byteStride"], np.frombuffer(src, dtype=np.uint8))
    arr = np.frombuffer(np.asarray(raw).tobytes(), dtype=dtype)
    return arr.reshape(ext["count"], comps) if comps > 1 else arr


@dataclass(frozen=True)
class NamedMesh:
    name: str
    positions: F64
    faces: I32
    extras: dict[str, Any]


def build_layer_glb(
    meshes: list[NamedMesh],
    *,
    color_rgba: tuple[float, float, float, float],
    extras: dict[str, Any],
    copyright_text: str,
    layer_name: str,
) -> bytes:
    """A glb with one node per structure (no textures), meshopt-compressed; used for anatomy layers."""
    b = _Builder()
    gl_meshes: list[dict[str, Any]] = []
    nodes: list[dict[str, Any]] = []
    for k, m in enumerate(meshes):
        pos = m.positions.astype(np.float32)
        nrm = vertex_normals(m.positions, m.faces).astype(np.float32)
        n = len(pos)
        attrs = {
            "POSITION": b.accessor(
                b.vertex_stream(pos),
                FLOAT,
                n,
                "VEC3",
                min=_round_list(pos.min(axis=0)),
                max=_round_list(pos.max(axis=0)),
            ),
            "NORMAL": b.accessor(b.vertex_stream(nrm), FLOAT, n, "VEC3"),
        }
        iv, itype = b.index_stream(m.faces.reshape(-1).astype(np.uint32), n)
        ia = b.accessor(iv, itype, int(m.faces.size), "SCALAR")
        gl_meshes.append(
            {"name": m.name, "primitives": [{"attributes": attrs, "indices": ia, "material": 0, "mode": 4}]}
        )
        nodes.append({"name": m.name, "mesh": k, "extras": m.extras})
    b._align()
    gltf: dict[str, Any] = {
        "asset": {"version": "2.0", "generator": f"face-engine {__version__}", "copyright": copyright_text},
        "extensionsUsed": ["EXT_meshopt_compression"],
        "extensionsRequired": ["EXT_meshopt_compression"],
        "scene": 0,
        "scenes": [{"name": layer_name, "nodes": list(range(len(nodes))), "extras": extras}],
        "nodes": nodes,
        "meshes": gl_meshes,
        "materials": [
            {
                "name": layer_name,
                "pbrMetallicRoughness": {
                    "baseColorFactor": list(color_rgba),
                    "metallicFactor": 0.0,
                    "roughnessFactor": 0.6,
                },
                "alphaMode": "BLEND" if color_rgba[3] < 1.0 else "OPAQUE",
                "doubleSided": True,
            }
        ],
        "accessors": b.accessors,
        "bufferViews": b.buffer_views,
        "buffers": [
            {"byteLength": len(b.compressed)},
            {"byteLength": b.fallback_size, "extensions": {"EXT_meshopt_compression": {"fallback": True}}},
        ],
    }
    js = json.dumps(gltf, separators=(",", ":"), sort_keys=True, ensure_ascii=False).encode("utf-8")
    js += b" " * ((4 - len(js) % 4) % 4)
    binary = bytes(b.compressed)
    out = io.BytesIO()
    out.write(struct.pack("<III", GLB_MAGIC, 2, 12 + 8 + len(js) + 8 + len(binary)))
    out.write(struct.pack("<II", len(js), CHUNK_JSON))
    out.write(js)
    out.write(struct.pack("<II", len(binary), CHUNK_BIN))
    out.write(binary)
    return out.getvalue()
