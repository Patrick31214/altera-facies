"""Read licensed vendor assets: OBJ (+MTL + texture images), glTF 2.0 / GLB (base colour texture), FBX.

Every mesh comes out in world space (node transforms applied), as triangles, with its node name, optional texture
coordinates (OBJ convention: v up) and the index of its base colour texture. A material without a texture gets a
1x1 texture of its diffuse colour, so every textured surface samples the same way.

FBX is read with the Open Asset Import Library (assimp, BSD-3-Clause) through the `assimp-py` bindings (MIT), which
install from PyPI wheels without system packages. Textures embedded inside an FBX file are not exposed by those
bindings: such a file is refused with a message asking for the textures as separate files (or a glTF 2.0 export).
glTF files compressed with Draco (KHR_draco_mesh_compression) or using KTX2 textures (KHR_texture_basisu) are refused
with a message asking for an uncompressed glTF export.
"""

from __future__ import annotations

import base64
import io
import json
import math
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Final

import numpy as np
from PIL import Image, UnidentifiedImageError

from face_engine.export.gltf import read_glb
from face_engine.types import F64, I64, U8, Arr

MAX_TEXTURE_PIXELS: Final = 16384 * 16384
FORMATS: Final = {".obj": "obj", ".gltf": "gltf", ".glb": "gltf", ".fbx": "fbx"}
_COMPONENTS: Final = {"SCALAR": 1, "VEC2": 2, "VEC3": 3, "VEC4": 4}
_DTYPES: Final = {
    5120: np.int8,
    5121: np.uint8,
    5122: np.int16,
    5123: np.uint16,
    5125: np.uint32,
    5126: np.float32,
}
_NORMALISE: Final = {5120: 127.0, 5121: 255.0, 5122: 32767.0, 5123: 65535.0}


class SceneError(Exception):
    """An input asset that cannot be used; `code` has a message in the catalogs (`convert.<code>`)."""

    def __init__(self, code: str, **params: object) -> None:
        super().__init__(f"{code}: {params}")
        self.code = code
        self.params = {k: str(v) for k, v in params.items()}


@dataclass(frozen=True)
class SceneMesh:
    node: str
    """Node (glTF/FBX) or object/group (OBJ) name."""
    positions: F64
    """(N, 3) world-space positions in file units."""
    faces: I64
    """(F, 3) triangles."""
    uv: F64 | None = None
    """(T, 2) texture coordinates (v up)."""
    uv_faces: I64 | None = None
    """(F, 3) indices into `uv`, parallel to `faces`."""
    texture: int = -1
    """Index into Scene.textures, -1 when untextured."""
    source_index: I64 | None = None
    """(N,) index of every vertex in the file's own numbering (OBJ: the 0-based `v` order; glTF: the node's
    POSITION arrays concatenated in primitive order); None for FBX, whose reader renumbers vertices."""


@dataclass
class Scene:
    format: str
    meshes: list[SceneMesh]
    textures: list[U8] = field(default_factory=list)
    """RGB uint8 images (row 0 is the top of the image, v = 1)."""

    def nodes(self) -> list[str]:
        return sorted({m.node for m in self.meshes})


@dataclass(frozen=True)
class TexturedMesh:
    """All meshes of a scene merged: one surface with per-face texture coordinates and texture index."""

    positions: F64
    faces: I64
    uv: F64
    uv_faces: I64
    face_texture: I64
    """(F,) texture index of each face (-1 = untextured)."""
    textures: list[U8]


def _load_image(data: bytes, what: str) -> U8:
    try:
        Image.MAX_IMAGE_PIXELS = MAX_TEXTURE_PIXELS
        with Image.open(io.BytesIO(data)) as img:
            return np.asarray(img.convert("RGB"), dtype=np.uint8)
    except (UnidentifiedImageError, OSError, Image.DecompressionBombError) as exc:
        raise SceneError("texture_unreadable", texture=what) from exc


def _flat_texture(rgb: tuple[float, float, float]) -> U8:
    values = np.clip(np.round(np.asarray(rgb, dtype=np.float64) * 255.0), 0, 255)
    return np.asarray(values, dtype=np.uint8).reshape(1, 1, 3)


def _texture_file(base: Path, name: str) -> U8:
    path = (base / name.replace("\\", "/")).resolve()
    if not path.is_file():
        alt = base / Path(name.replace("\\", "/")).name
        if not alt.is_file():
            raise SceneError("texture_missing", texture=name)
        path = alt
    return _load_image(path.read_bytes(), name)


# --- OBJ ------------------------------------------------------------------------------------------------------
_MTL_OPTION_ARGS: Final = {
    "-bm": 1, "-blendu": 1, "-blendv": 1, "-boost": 1, "-cc": 1, "-clamp": 1, "-imfchan": 1, "-mm": 2, "-o": 3,
    "-s": 3, "-t": 3, "-texres": 1,
}  # fmt: skip


def _is_option_arg(token: str) -> bool:
    if token in ("on", "off"):
        return True
    try:
        float(token)
    except ValueError:
        return False
    return True


def _map_file(tokens: list[str]) -> str:
    """The file name of a `map_Kd` statement, after its options (e.g. `-s 1 1 1 -clamp on face.png`)."""
    i = 0
    while i < len(tokens) and tokens[i] in _MTL_OPTION_ARGS:
        n = _MTL_OPTION_ARGS[tokens[i]]
        i += 1
        taken = 0
        while taken < n and i < len(tokens) - 1 and _is_option_arg(tokens[i]):
            i += 1
            taken += 1
    return " ".join(tokens[i:])


def _read_mtl(path: Path) -> dict[str, tuple[str | None, tuple[float, float, float]]]:
    out: dict[str, tuple[str | None, tuple[float, float, float]]] = {}
    current: str | None = None
    tex: str | None = None
    kd = (0.8, 0.8, 0.8)
    for raw in path.read_text("utf-8", errors="replace").splitlines():
        parts = raw.strip().split()
        if not parts:
            continue
        key = parts[0]
        if key == "newmtl":
            if current is not None:
                out[current] = (tex, kd)
            current, tex, kd = " ".join(parts[1:]), None, (0.8, 0.8, 0.8)
        elif key == "Kd" and len(parts) >= 4:
            kd = (float(parts[1]), float(parts[2]), float(parts[3]))
        elif key == "map_Kd" and len(parts) >= 2:
            tex = _map_file(parts[1:]) or None
    if current is not None:
        out[current] = (tex, kd)
    return out


def _read_obj(path: Path) -> Scene:
    verts: list[tuple[float, float, float]] = []
    tex: list[tuple[float, float]] = []
    materials: dict[str, tuple[str | None, tuple[float, float, float]]] = {}
    groups: dict[tuple[str, str], tuple[list[tuple[int, int, int]], list[tuple[int, int, int]]]] = {}
    order: list[tuple[str, str]] = []
    node = "default"
    obj_name: str | None = None
    material = ""
    for lineno, raw in enumerate(path.read_text("utf-8", errors="replace").splitlines(), 1):
        parts = raw.strip().split()
        if not parts or parts[0].startswith("#"):
            continue
        key = parts[0]
        try:
            if key == "v":
                verts.append((float(parts[1]), float(parts[2]), float(parts[3])))
            elif key == "vt":
                tex.append((float(parts[1]), float(parts[2]) if len(parts) > 2 else 0.0))
            elif key == "o":
                obj_name = " ".join(parts[1:]) or "default"
                node = obj_name
            elif key == "g" and obj_name is None:
                node = " ".join(parts[1:]) or "default"
            elif key == "usemtl":
                material = " ".join(parts[1:])
            elif key == "mtllib":
                for name in parts[1:]:
                    mtl = path.parent / name
                    if mtl.is_file():
                        materials.update(_read_mtl(mtl))
            elif key == "f":
                corners = []
                for c in parts[1:]:
                    fields = c.split("/")
                    vi = int(fields[0])
                    vi = vi - 1 if vi > 0 else len(verts) + vi
                    ti = -1
                    if len(fields) > 1 and fields[1]:
                        ti = int(fields[1])
                        ti = ti - 1 if ti > 0 else len(tex) + ti
                    corners.append((vi, ti))
                gkey = (node, material)
                if gkey not in groups:
                    groups[gkey] = ([], [])
                    order.append(gkey)
                fv, ft = groups[gkey]
                for k in range(1, len(corners) - 1):  # fan triangulation
                    tri = (corners[0], corners[k], corners[k + 1])
                    fv.append((tri[0][0], tri[1][0], tri[2][0]))
                    ft.append((tri[0][1], tri[1][1], tri[2][1]))
        except (ValueError, IndexError) as exc:
            raise SceneError("obj_invalid", line=lineno) from exc
    V = np.asarray(verts, dtype=np.float64).reshape(-1, 3)
    T = np.asarray(tex, dtype=np.float64).reshape(-1, 2)
    textures: list[U8] = []
    tex_index: dict[str, int] = {}
    meshes: list[SceneMesh] = []
    for gkey in order:
        fv_list, ft_list = groups[gkey]
        fva = np.asarray(fv_list, dtype=np.int64)
        fta = np.asarray(ft_list, dtype=np.int64)
        if fva.min() < 0 or fva.max() >= len(V):
            raise SceneError("obj_invalid", line="face index")
        used, inv = np.unique(fva, return_inverse=True)
        positions = V[used]
        faces = inv.reshape(-1, 3).astype(np.int64)
        uv = uv_faces = None
        texture = -1
        name, mat = gkey
        if mat in materials:
            tex_file, kd = materials[mat]
            key = f"{tex_file}|{kd}"
            if key not in tex_index:
                tex_index[key] = len(textures)
                textures.append(_texture_file(path.parent, tex_file) if tex_file else _flat_texture(kd))
            texture = tex_index[key]
        if texture >= 0:
            if (fta >= 0).all() and len(T) and fta.max() < len(T):
                used_t, inv_t = np.unique(fta, return_inverse=True)
                uv, uv_faces = T[used_t], inv_t.reshape(-1, 3).astype(np.int64)
            else:
                uv, uv_faces = np.zeros((1, 2)), np.zeros_like(faces)
        meshes.append(SceneMesh(name, positions, faces, uv, uv_faces, texture, used.astype(np.int64)))
    return Scene("obj", meshes, textures)


# --- glTF -----------------------------------------------------------------------------------------------------
def _quat_matrix(q: list[float]) -> F64:
    x, y, z, w = q
    return np.array(
        [
            [1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w)],
            [2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w)],
            [2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)],
        ]
    )


def _node_matrix(node: dict[str, Any]) -> F64:
    if "matrix" in node:
        return np.asarray(node["matrix"], dtype=np.float64).reshape(4, 4).T  # column-major
    M = np.eye(4)
    S = np.diag(np.asarray(node.get("scale", [1.0, 1.0, 1.0]), dtype=np.float64))
    R = _quat_matrix([float(v) for v in node.get("rotation", [0.0, 0.0, 0.0, 1.0])])
    M[:3, :3] = R @ S
    M[:3, 3] = np.asarray(node.get("translation", [0.0, 0.0, 0.0]), dtype=np.float64)
    return M


class _Gltf:
    def __init__(self, path: Path) -> None:
        self.base = path.parent
        raw = path.read_bytes()
        try:
            if raw[:4] == b"glTF":
                self.doc, glb_bin = read_glb(raw)
            else:
                self.doc, glb_bin = json.loads(raw.decode("utf-8")), b""
        except (ValueError, UnicodeDecodeError) as exc:
            raise SceneError("gltf_invalid", detail=str(exc)[:120]) from exc
        required = set(self.doc.get("extensionsRequired", []))
        if "KHR_draco_mesh_compression" in required or "KHR_texture_basisu" in required:
            raise SceneError("gltf_compressed")
        self.buffers: list[bytes] = []
        for i, buf in enumerate(self.doc.get("buffers", [])):
            uri = buf.get("uri")
            if uri is None:
                self.buffers.append(glb_bin if i == 0 else b"")
            else:
                self.buffers.append(self._uri(uri))

    def _uri(self, uri: str) -> bytes:
        if uri.startswith("data:"):
            return base64.b64decode(uri.split(",", 1)[1])
        from urllib.parse import unquote  # noqa: PLC0415

        p = (self.base / unquote(uri)).resolve()
        if not p.is_file():
            raise SceneError("gltf_invalid", detail=f"missing file {uri}")
        return p.read_bytes()

    def view_bytes(self, index: int) -> bytes:
        view = self.doc["bufferViews"][index]
        if "EXT_meshopt_compression" in view.get("extensions", {}):
            ext = view["extensions"]["EXT_meshopt_compression"]
            if ext.get("filter", "NONE") != "NONE":
                raise SceneError("gltf_compressed")
            import meshoptimizer as mo  # noqa: PLC0415

            src = self.buffers[ext["buffer"]][
                ext.get("byteOffset", 0) : ext.get("byteOffset", 0) + ext["byteLength"]
            ]
            data = np.frombuffer(src, dtype=np.uint8)
            if ext["mode"] == "ATTRIBUTES":
                out = mo.decode_vertex_buffer(ext["count"], ext["byteStride"], data)
            else:
                out = mo.decode_index_buffer(ext["count"], ext["byteStride"], data)
            return bytes(np.asarray(out).view(np.uint8)[: ext["count"] * ext["byteStride"]])
        buf: bytes = self.buffers[int(view.get("buffer", 0))]
        off = int(view.get("byteOffset", 0))
        return bytes(buf[off : off + int(view["byteLength"])])

    def accessor(self, index: int) -> Arr:
        acc = self.doc["accessors"][index]
        if "sparse" in acc:
            raise SceneError("gltf_invalid", detail="sparse accessors are not supported")
        comps = _COMPONENTS[acc["type"]]
        ctype = int(acc["componentType"])
        dtype = np.dtype(_DTYPES[ctype]).newbyteorder("<")
        count = int(acc["count"])
        view = self.doc["bufferViews"][acc["bufferView"]]
        data = self.view_bytes(acc["bufferView"])
        elem = dtype.itemsize * comps
        stride = (
            int(view.get("byteStride", elem))
            if "EXT_meshopt_compression" not in view.get("extensions", {})
            else elem
        )
        start = int(acc.get("byteOffset", 0))
        if start + stride * (count - 1) + elem > len(data):
            raise SceneError("gltf_invalid", detail="accessor exceeds its buffer view")
        rows = np.lib.stride_tricks.as_strided(
            np.frombuffer(data, dtype=np.uint8, offset=start), shape=(count, elem), strides=(stride, 1)
        )
        arr = np.frombuffer(rows.copy().tobytes(), dtype=dtype).reshape(count, comps)
        out = arr.astype(np.float64)
        if acc.get("normalized") and ctype in _NORMALISE:
            out = np.maximum(out / _NORMALISE[ctype], -1.0)
        return out if comps > 1 else out[:, 0]

    def texture(self, tex_index: int) -> U8:
        tex = self.doc["textures"][tex_index]
        source = tex.get("source")
        ext = tex.get("extensions", {})
        if source is None and "EXT_texture_webp" in ext:
            source = ext["EXT_texture_webp"]["source"]
        if source is None:
            raise SceneError("gltf_compressed")
        img = self.doc["images"][source]
        data = self._uri(img["uri"]) if "uri" in img else self.view_bytes(img["bufferView"])
        return _load_image(data, img.get("name") or img.get("uri") or f"image {source}")


def _texture_transform(uv: F64, info: dict[str, Any]) -> F64:
    tt = info.get("extensions", {}).get("KHR_texture_transform")
    if not tt:
        return uv
    off = np.asarray(tt.get("offset", [0.0, 0.0]), dtype=np.float64)
    rot = float(tt.get("rotation", 0.0))
    scale = np.asarray(tt.get("scale", [1.0, 1.0]), dtype=np.float64)
    c, s = math.cos(rot), math.sin(rot)
    R = np.array([[c, s], [-s, c]])
    return np.asarray((uv * scale) @ R.T + off)


def _read_gltf(path: Path) -> Scene:
    g = _Gltf(path)
    doc = g.doc
    textures: list[U8] = []
    material_tex: dict[int, tuple[int, int, dict[str, Any]]] = {}
    for mi, mat in enumerate(doc.get("materials", [])):
        pbr = mat.get("pbrMetallicRoughness", {})
        factor = [float(v) for v in pbr.get("baseColorFactor", [1.0, 1.0, 1.0, 1.0])][:3]
        info = pbr.get("baseColorTexture")
        if info is not None:
            img = g.texture(int(info["index"]))
            if any(abs(f - 1.0) > 1e-6 for f in factor):
                img = np.clip(img.astype(np.float64) * np.asarray(factor) + 0.5, 0, 255).astype(np.uint8)
            material_tex[mi] = (len(textures), int(info.get("texCoord", 0)), info)
            textures.append(img)
        else:
            material_tex[mi] = (len(textures), -1, {})
            textures.append(_flat_texture((factor[0], factor[1], factor[2])))
    meshes: list[SceneMesh] = []
    scene_index = int(doc.get("scene", 0))
    scenes = doc.get("scenes") or [{"nodes": list(range(len(doc.get("nodes", []))))}]
    stack: list[tuple[int, F64]] = [(n, np.eye(4)) for n in scenes[scene_index].get("nodes", [])]
    while stack:
        ni, parent = stack.pop(0)
        node = doc["nodes"][ni]
        world = parent @ _node_matrix(node)
        if "mesh" in node:
            mesh = doc["meshes"][node["mesh"]]
            name = str(node.get("name") or mesh.get("name") or f"node{ni}")
            first = 0
            for prim in mesh["primitives"]:
                if prim.get("mode", 4) != 4:
                    continue
                if "KHR_draco_mesh_compression" in prim.get("extensions", {}):
                    raise SceneError("gltf_compressed")
                pos = g.accessor(prim["attributes"]["POSITION"])
                pos = pos @ world[:3, :3].T + world[:3, 3]
                source_index = np.arange(first, first + len(pos), dtype=np.int64)
                first += len(pos)
                if "indices" in prim:
                    idx = np.asarray(g.accessor(prim["indices"]), dtype=np.int64).reshape(-1, 3)
                else:
                    idx = np.arange(len(pos), dtype=np.int64).reshape(-1, 3)
                if np.linalg.det(world[:3, :3]) < 0:
                    idx = idx[:, [0, 2, 1]]
                tex_i, tc, info = material_tex.get(int(prim.get("material", -1)), (-1, -1, {}))
                uv = None
                uv_faces = None
                if tex_i >= 0:
                    key = f"TEXCOORD_{max(tc, 0)}"
                    if tc >= 0 and key in prim["attributes"]:
                        t = _texture_transform(g.accessor(prim["attributes"][key])[:, :2], info)
                        uv = np.stack([t[:, 0], 1.0 - t[:, 1]], axis=1)  # glTF v down -> v up
                        uv_faces = idx.copy()
                    else:
                        uv, uv_faces = np.zeros((1, 2)), np.zeros_like(idx)
                meshes.append(SceneMesh(name, pos, idx, uv, uv_faces, tex_i, source_index))
        stack.extend((c, world) for c in node.get("children", []))
    return Scene("gltf", meshes, textures)


# --- FBX (assimp) ---------------------------------------------------------------------------------------------
def _read_fbx(path: Path) -> Scene:
    import assimp_py  # noqa: PLC0415 - optional heavy import, only for FBX

    flags = assimp_py.Process_Triangulate | assimp_py.Process_JoinIdenticalVertices
    try:
        scene = assimp_py.import_file(str(path), flags)
    except Exception as exc:  # assimp raises plain RuntimeError with its own message
        raise SceneError("fbx_unreadable", detail=str(exc)[:160]) from exc
    textures: list[U8] = []
    mat_tex: dict[int, int] = {}
    base_color = 12  # aiTextureType_BASE_COLOR
    for mi, mat in enumerate(scene.materials):
        files = mat.get("TEXTURES", {}) or {}
        paths = files.get(assimp_py.TextureType_DIFFUSE) or files.get(base_color) or []
        if paths:
            name = str(paths[0])
            if name.startswith("*"):
                raise SceneError("fbx_embedded_texture")
            mat_tex[mi] = len(textures)
            textures.append(_texture_file(path.parent, name))
        else:
            colour = mat.get("COLOR_DIFFUSE") or [0.8, 0.8, 0.8]
            mat_tex[mi] = len(textures)
            textures.append(_flat_texture((float(colour[0]), float(colour[1]), float(colour[2]))))
    meshes: list[SceneMesh] = []

    def walk(node: Any, parent: F64) -> None:
        world = parent @ np.asarray(node.transformation, dtype=np.float64)
        for mi in node.mesh_indices:
            m = scene.meshes[mi]
            pos = np.asarray(m.vertices, dtype=np.float64).reshape(-1, 3)
            pos = pos @ world[:3, :3].T + world[:3, 3]
            idx = np.asarray(m.indices, dtype=np.int64).reshape(-1, 3)
            if np.linalg.det(world[:3, :3]) < 0:
                idx = idx[:, [0, 2, 1]]
            uv = uv_faces = None
            tex_i = mat_tex.get(int(m.material_index), -1)
            if tex_i >= 0:
                if m.texcoords:
                    comps = int(m.num_uv_components[0]) if m.num_uv_components else 2
                    uv = np.asarray(m.texcoords[0], dtype=np.float64).reshape(-1, max(comps, 2))[:, :2]
                    uv_faces = idx.copy()
                else:
                    uv, uv_faces = np.zeros((1, 2)), np.zeros_like(idx)
            meshes.append(SceneMesh(str(node.name), pos, idx, uv, uv_faces, tex_i))
        for child in node.children:
            walk(child, world)

    walk(scene.root_node, np.eye(4))
    return Scene("fbx", meshes, textures)


def load_scene(path: Path) -> Scene:
    fmt = FORMATS.get(path.suffix.lower())
    if fmt is None:
        raise SceneError("format_unsupported", file=path.name)
    if not path.is_file():
        raise SceneError("input_missing", file=str(path))
    scene = {"obj": _read_obj, "gltf": _read_gltf, "fbx": _read_fbx}[fmt](path)
    scene.meshes = [m for m in scene.meshes if len(m.faces)]
    if not scene.meshes:
        raise SceneError("no_meshes", file=path.name)
    for m in scene.meshes:
        if not np.all(np.isfinite(m.positions)):
            raise SceneError("non_finite", node=m.node)
    return scene


def merge(meshes: list[SceneMesh], textures: list[U8]) -> TexturedMesh:
    pos: list[F64] = []
    faces: list[I64] = []
    uvs: list[F64] = []
    uv_faces: list[I64] = []
    face_tex: list[I64] = []
    vbase = 0
    tbase = 0
    for m in meshes:
        pos.append(m.positions)
        faces.append(m.faces + vbase)
        if m.uv is not None and m.uv_faces is not None:
            uvs.append(m.uv)
            uv_faces.append(m.uv_faces + tbase)
            tbase += len(m.uv)
        else:
            uvs.append(np.zeros((1, 2)))
            uv_faces.append(np.full_like(m.faces, tbase))
            tbase += 1
        face_tex.append(np.full(len(m.faces), m.texture, dtype=np.int64))
        vbase += len(m.positions)
    return TexturedMesh(
        np.concatenate(pos),
        np.concatenate(faces),
        np.concatenate(uvs),
        np.concatenate(uv_faces),
        np.concatenate(face_tex),
        textures,
    )
