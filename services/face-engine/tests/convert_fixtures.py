"""Synthetic vendor assets for the converter tests (tests only).

A "scanned head" is the synthetic model with a random shape and smooth per-vertex offsets, re-meshed (one midpoint
subdivision, eyeballs removed) with its own UV layout (seam on the side, not at the back) and its own texture baked
from the ground-truth albedo. It is written as OBJ (+MTL + PNG; Z up, centimetres, turned 20 degrees) or as GLB
(Y up, metres, placed by a node transform), as a vendor would deliver it.
"""

from __future__ import annotations

import json
import struct
from dataclasses import dataclass
from pathlib import Path

import cv2
import numpy as np
from PIL import Image

from face_engine.geometry.mesh import MeshQuery, barycentric_interpolate, vertex_normals
from face_engine.geometry.rotation import rotation_from_euler_yxz_degrees
from face_engine.morphable.synthetic import HEAD_CENTRE
from face_engine.morphable.uv import build_spherical_layout
from face_engine.render.raster import rasterize
from face_engine.render.synthetic import sample_texture

from .helpers import model_and_assets, texture

Z_UP = np.array([[1.0, 0.0, 0.0], [0.0, 0.0, -1.0], [0.0, 1.0, 0.0]])


def subdivide(V: np.ndarray, F: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    e = np.concatenate([F[:, [0, 1]], F[:, [1, 2]], F[:, [2, 0]]])
    key = np.sort(e, axis=1)
    uniq, inv = np.unique(key, axis=0, return_inverse=True)
    mids = (V[uniq[:, 0]] + V[uniq[:, 1]]) / 2.0
    m = inv.reshape(3, -1).T + len(V)
    a, b, c = F[:, 0], F[:, 1], F[:, 2]
    ab, bc, ca = m[:, 0], m[:, 1], m[:, 2]
    F2 = np.concatenate([np.stack([a, ab, ca], 1), np.stack([ab, b, bc], 1), np.stack([ca, bc, c], 1),
                         np.stack([ab, bc, ca], 1)])  # fmt: skip
    return np.concatenate([V, mids]), F2.astype(np.int64)


@dataclass(frozen=True)
class HeadScan:
    true_vertices: np.ndarray
    """Ground truth on the model topology (model space)."""
    positions: np.ndarray
    """Scan vertices (model space, metres)."""
    faces: np.ndarray
    uv: np.ndarray
    uv_faces: np.ndarray
    texture: np.ndarray
    """Scan texture in the scan's own UV layout."""


def head_scan(seed: int = 5, tex_size: int = 1024) -> HeadScan:
    model, assets = model_and_assets()
    rng = np.random.default_rng(seed)
    betas = rng.normal(0.0, 0.7, model.n_shape)
    base = model.shaped(betas)
    n = vertex_normals(base, model.faces)
    phase = rng.uniform(0, 2 * np.pi, 3)
    field = 0.0012 * (np.sin(45.0 * base[:, 1] + phase[0]) + np.sin(38.0 * base[:, 0] + phase[1]))
    true = base + field[:, None] * n * (~model.eyeball_mask)[:, None]
    skin_faces = model.faces[assets.skin_face_ids]
    used, inv = np.unique(skin_faces, return_inverse=True)
    Vs, Fs = subdivide(true[used], inv.reshape(-1, 3))
    # Own UV layout: spherical, with the seam on the subject's left side (rotated 90 degrees about y).
    turn = rotation_from_euler_yxz_degrees(90.0, 0.0, 0.0)
    layout = build_spherical_layout(
        Vs @ turn.T, Fs.astype(np.int32), np.zeros(len(Vs), bool), HEAD_CENTRE @ turn.T
    )
    gt = texture(1024)
    # Bake: scan texel -> scan surface point -> ground-truth model surface -> model UV -> ground-truth albedo.
    screen = np.stack(
        [
            layout.coords[:, 0] * tex_size - 0.5,
            (1.0 - layout.coords[:, 1]) * tex_size - 0.5,
            np.ones(len(layout.coords)),
        ],
        axis=1,
    )
    r = rasterize(screen, layout.faces, tex_size, tex_size, perspective=False)
    rows, cols = np.nonzero(r.tri >= 0)
    f = r.tri[rows, cols].astype(np.int64)
    b = r.bary[rows, cols].astype(np.float64)
    pts = barycentric_interpolate(Vs, Fs, f, b)
    query = MeshQuery(true, model.faces[assets.skin_face_ids])
    uv = np.zeros((len(pts), 2))
    for s in range(0, len(pts), 40_000):  # bounded memory
        cp = query.closest(pts[s : s + 40_000])
        tri = assets.skin_face_ids[cp.face_index]
        uv[s : s + 40_000] = barycentric_interpolate(model.uv.coords, model.uv.faces, tri, cp.bary)
    rgb = np.zeros((tex_size, tex_size, 3), np.uint8)
    rgb[rows, cols] = np.clip(sample_texture(gt, uv) * 255.0 + 0.5, 0, 255).astype(np.uint8)
    mask = np.zeros((tex_size, tex_size), np.uint8)
    mask[rows, cols] = 1
    padded = cv2.inpaint(rgb, 1 - mask, 3, cv2.INPAINT_TELEA)
    padded[mask > 0] = rgb[mask > 0]
    return HeadScan(true, Vs, Fs, layout.coords, layout.faces.astype(np.int64), padded)


def file_transform(fmt: str) -> tuple[np.ndarray, np.ndarray, float]:
    """(rotation, translation, metres -> file units) used to write the scan."""
    if fmt == "obj":
        return Z_UP @ rotation_from_euler_yxz_degrees(20.0, 0.0, 0.0), np.array([3.0, -2.0, 150.0]), 100.0
    return rotation_from_euler_yxz_degrees(-10.0, 0.0, 0.0), np.zeros(3), 1.0


def write_obj(scan: HeadScan, root: Path, name: str = "head") -> Path:
    R, t, units = file_transform("obj")
    root.mkdir(parents=True, exist_ok=True)
    P = (scan.positions @ R.T) * units + t
    Image.fromarray(scan.texture).save(root / f"{name}_albedo.png")
    (root / f"{name}.mtl").write_text(f"newmtl skin\nKd 1 1 1\nmap_Kd -s 1 1 1 {name}_albedo.png\n")
    lines = [f"mtllib {name}.mtl", "o Head"]
    lines += [f"v {x:.6f} {y:.6f} {z:.6f}" for x, y, z in P]
    lines += [f"vt {u:.6f} {v:.6f}" for u, v in scan.uv]
    lines.append("usemtl skin")
    lines += [
        f"f {a + 1}/{ta + 1} {b + 1}/{tb + 1} {c + 1}/{tc + 1}"
        for (a, b, c), (ta, tb, tc) in zip(scan.faces, scan.uv_faces, strict=True)
    ]
    path = root / f"{name}.obj"
    path.write_text("\n".join(lines) + "\n")
    return path


def _fbx_array(values: np.ndarray, fmt: str) -> str:
    return ",".join(fmt % v for v in np.asarray(values).reshape(-1))


def write_fbx(scan: HeadScan, root: Path, name: str = "head") -> Path:
    """ASCII FBX 7.4 with the same coordinates as `write_obj` (Z up, centimetres) and an external PNG texture."""
    R, t, units = file_transform("obj")
    root.mkdir(parents=True, exist_ok=True)
    P = (scan.positions @ R.T) * units + t
    Image.fromarray(scan.texture).save(root / f"{name}_albedo.png")
    poly = scan.faces.astype(np.int64).copy()
    poly[:, 2] = -poly[:, 2] - 1  # the last index of each polygon is stored as -(i + 1)
    n_corner = poly.size
    text = f"""; FBX 7.4.0 project file
FBXHeaderExtension:  {{
\tFBXHeaderVersion: 1003
\tFBXVersion: 7400
}}
GlobalSettings:  {{
\tVersion: 1000
\tProperties70:  {{
\t\tP: "UpAxis", "int", "Integer", "",1
\t\tP: "UpAxisSign", "int", "Integer", "",1
\t\tP: "FrontAxis", "int", "Integer", "",2
\t\tP: "FrontAxisSign", "int", "Integer", "",1
\t\tP: "CoordAxis", "int", "Integer", "",0
\t\tP: "CoordAxisSign", "int", "Integer", "",1
\t\tP: "UnitScaleFactor", "double", "Number", "",1
\t}}
}}
Objects:  {{
\tGeometry: 1001, "Geometry::Head", "Mesh" {{
\t\tVertices: *{P.size} {{
\t\t\ta: {_fbx_array(P, "%.6f")}
\t\t}}
\t\tPolygonVertexIndex: *{n_corner} {{
\t\t\ta: {_fbx_array(poly, "%d")}
\t\t}}
\t\tGeometryVersion: 124
\t\tLayerElementUV: 0 {{
\t\t\tVersion: 101
\t\t\tName: "UVMap"
\t\t\tMappingInformationType: "ByPolygonVertex"
\t\t\tReferenceInformationType: "IndexToDirect"
\t\t\tUV: *{scan.uv.size} {{
\t\t\t\ta: {_fbx_array(scan.uv, "%.6f")}
\t\t\t}}
\t\t\tUVIndex: *{n_corner} {{
\t\t\t\ta: {_fbx_array(scan.uv_faces, "%d")}
\t\t\t}}
\t\t}}
\t\tLayerElementMaterial: 0 {{
\t\t\tVersion: 101
\t\t\tName: ""
\t\t\tMappingInformationType: "AllSame"
\t\t\tReferenceInformationType: "IndexToDirect"
\t\t\tMaterials: *1 {{
\t\t\t\ta: 0
\t\t\t}}
\t\t}}
\t\tLayer: 0 {{
\t\t\tVersion: 100
\t\t\tLayerElement:  {{
\t\t\t\tType: "LayerElementUV"
\t\t\t\tTypedIndex: 0
\t\t\t}}
\t\t\tLayerElement:  {{
\t\t\t\tType: "LayerElementMaterial"
\t\t\t\tTypedIndex: 0
\t\t\t}}
\t\t}}
\t}}
\tModel: 2001, "Model::Head", "Mesh" {{
\t\tVersion: 232
\t}}
\tMaterial: 3001, "Material::skin", "" {{
\t\tVersion: 102
\t\tShadingModel: "phong"
\t}}
\tTexture: 4001, "Texture::albedo", "" {{
\t\tType: "TextureVideoClip"
\t\tVersion: 202
\t\tTextureName: "Texture::albedo"
\t\tFileName: "{name}_albedo.png"
\t\tRelativeFilename: "{name}_albedo.png"
\t}}
}}
Connections:  {{
\tC: "OO",2001,0
\tC: "OO",1001,2001
\tC: "OO",3001,2001
\tC: "OP",4001,3001, "DiffuseColor"
}}
"""
    path = root / f"{name}.fbx"
    path.write_text(text)
    return path


def _glb(gltf: dict, binary: bytes) -> bytes:
    js = json.dumps(gltf, separators=(",", ":")).encode()
    js += b" " * ((4 - len(js) % 4) % 4)
    binary += b"\x00" * ((4 - len(binary) % 4) % 4)
    out = struct.pack("<III", 0x46546C67, 2, 12 + 8 + len(js) + 8 + len(binary))
    out += struct.pack("<II", len(js), 0x4E4F534A) + js + struct.pack("<II", len(binary), 0x004E4942) + binary
    return out


def write_glb_meshes(
    path: Path,
    meshes: list[tuple[str, np.ndarray, np.ndarray, np.ndarray | None, np.ndarray | None]],
    *,
    texture_png: bytes | None,
    node_translation: list[float] | None = None,
    node_rotation_yaw_deg: float = 0.0,
) -> Path:
    """Nodes (name, positions, faces, per-vertex uv (v up) or None, unused) under one parent with a transform."""
    binary = bytearray()
    views: list[dict] = []
    accessors: list[dict] = []

    def add(data: bytes, target: int | None = None) -> int:
        while len(binary) % 4:
            binary.append(0)
        views.append(
            {
                "buffer": 0,
                "byteOffset": len(binary),
                "byteLength": len(data),
                **({"target": target} if target else {}),
            }
        )
        binary.extend(data)
        return len(views) - 1

    gl_meshes = []
    nodes: list[dict] = [{"name": "root", "children": []}]
    if node_translation:
        nodes[0]["translation"] = node_translation
    if node_rotation_yaw_deg:
        a = np.radians(node_rotation_yaw_deg) / 2.0
        nodes[0]["rotation"] = [0.0, float(np.sin(a)), 0.0, float(np.cos(a))]
    image_index = None
    if texture_png is not None:
        image_index = 0
    for name, pos, faces, uv, _ in meshes:
        p = np.asarray(pos, np.float32)
        attrs = {}
        accessors.append({"bufferView": add(p.tobytes(), 34962), "componentType": 5126, "count": len(p), "type": "VEC3",
                          "min": p.min(0).tolist(), "max": p.max(0).tolist()})  # fmt: skip
        attrs["POSITION"] = len(accessors) - 1
        prim: dict = {"attributes": attrs, "mode": 4}
        if uv is not None:
            t = np.stack([uv[:, 0], 1.0 - uv[:, 1]], 1).astype(np.float32)
            accessors.append(
                {
                    "bufferView": add(t.tobytes(), 34962),
                    "componentType": 5126,
                    "count": len(t),
                    "type": "VEC2",
                }
            )
            attrs["TEXCOORD_0"] = len(accessors) - 1
            prim["material"] = 0
        idx = np.asarray(faces, np.uint32).reshape(-1)
        accessors.append(
            {
                "bufferView": add(idx.tobytes(), 34963),
                "componentType": 5125,
                "count": len(idx),
                "type": "SCALAR",
            }
        )
        prim["indices"] = len(accessors) - 1
        gl_meshes.append({"name": name, "primitives": [prim]})
        nodes.append({"name": name, "mesh": len(gl_meshes) - 1})
        nodes[0]["children"].append(len(nodes) - 1)
    gltf: dict = {
        "asset": {"version": "2.0"},
        "scene": 0,
        "scenes": [{"nodes": [0]}],
        "nodes": nodes,
        "meshes": gl_meshes,
        "accessors": accessors,
        "bufferViews": views,
        "buffers": [{"byteLength": 0}],
    }
    if image_index is not None:
        assert texture_png is not None
        gltf["images"] = [{"bufferView": add(texture_png), "mimeType": "image/png"}]
        gltf["textures"] = [{"source": 0}]
        gltf["materials"] = [{"pbrMetallicRoughness": {"baseColorTexture": {"index": 0}}}]
    gltf["buffers"][0]["byteLength"] = len(binary) + (4 - len(binary) % 4) % 4
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(_glb(gltf, bytes(binary)))
    return path


def write_glb(scan: HeadScan, path: Path) -> Path:
    import io

    R, t, units = file_transform("glb")
    # Per-vertex UVs: split vertices at UV seams.
    corners = np.stack([scan.faces.reshape(-1), scan.uv_faces.reshape(-1)], 1)
    pairs, inv = np.unique(corners, axis=0, return_inverse=True)
    pos = (scan.positions[pairs[:, 0]] @ R.T) * units + t
    uv = scan.uv[pairs[:, 1]]
    buf = io.BytesIO()
    Image.fromarray(scan.texture).save(buf, format="PNG")
    return write_glb_meshes(
        path,
        [("Head", pos, inv.reshape(-1, 3), uv, None)],
        texture_png=buf.getvalue(),
        node_translation=[0.05, 1.62, -0.02],
        node_rotation_yaw_deg=0.0,
    )


def ground_truth_albedo(size: int) -> np.ndarray:
    return texture(size)


def sample_gt(uv: np.ndarray, size: int) -> np.ndarray:
    return sample_texture(texture(size), uv)
