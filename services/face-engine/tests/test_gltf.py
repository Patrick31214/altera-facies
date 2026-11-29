from __future__ import annotations

import io

import numpy as np
from PIL import Image

from face_engine.export.gltf import (
    LOD_RATIOS,
    build_glb,
    compute_tangents,
    decode_accessor,
    head_lods,
    read_glb,
    split_for_uv,
)
from face_engine.export.gltf_read import read_meshes

from .helpers import model_and_assets, texture


def _canonical_triangles(idx: np.ndarray) -> np.ndarray:
    t = idx.reshape(-1, 3)
    r = np.argmin(t, axis=1)
    return np.stack([np.roll(row, -k) for row, k in zip(t, r, strict=True)])


def _glb(with_normal: bool = False) -> tuple[bytes, list]:
    model, _ = model_and_assets()
    lods = head_lods(model.v_template, model.faces, model.uv, with_tangents=with_normal)
    tex = texture(256)
    data = build_glb(
        lods,
        base_color_rgb=tex,
        normal_map_rgb=np.full((128, 128, 3), (128, 128, 255), np.uint8) if with_normal else None,
        extras={"fidelity": "estimated"},
        copyright_text="test",
    )
    return data, lods


def test_split_keeps_every_model_vertex() -> None:
    model, _ = model_and_assets()
    mesh = split_for_uv(model.v_template, model.faces, model.uv)
    assert set(mesh.model_vertex.tolist()) == set(range(model.n_vertices))
    assert np.allclose(mesh.positions, model.v_template[mesh.model_vertex], atol=1e-7)
    assert len(mesh.indices) == model.faces.size


def test_glb_roundtrip_and_extensions() -> None:
    data, lods = _glb()
    gltf, binary = read_glb(data)
    assert gltf["asset"]["version"] == "2.0"
    assert set(gltf["extensionsRequired"]) == {"EXT_meshopt_compression", "EXT_texture_webp"}
    assert "MSFT_lod" in gltf["extensionsUsed"]
    assert gltf["nodes"][0]["extensions"]["MSFT_lod"]["ids"] == [1, 2]
    for k, mesh in enumerate(lods):
        prim = gltf["meshes"][k]["primitives"][0]
        pos = decode_accessor(gltf, binary, prim["attributes"]["POSITION"])
        assert np.array_equal(pos, mesh.positions)
        assert np.array_equal(decode_accessor(gltf, binary, prim["attributes"]["TEXCOORD_0"]), mesh.uvs)
        idx = decode_accessor(gltf, binary, prim["indices"])
        assert np.array_equal(_canonical_triangles(idx), _canonical_triangles(mesh.indices.astype(np.int64)))
    tri_counts = [len(m.indices) // 3 for m in lods]
    model, _ = model_and_assets()
    assert tri_counts[0] == len(model.faces)
    assert tri_counts[0] > tri_counts[1] > tri_counts[2]
    assert tri_counts[2] <= len(model.faces) * LOD_RATIOS[2] * 1.2


def test_model_vertex_attribute_maps_back() -> None:
    model, _ = model_and_assets()
    data, _ = _glb()
    gltf, binary = read_glb(data)
    prim = gltf["meshes"][0]["primitives"][0]
    mv = decode_accessor(gltf, binary, prim["attributes"]["_MODEL_VERTEX"]).astype(np.int64)
    pos = decode_accessor(gltf, binary, prim["attributes"]["POSITION"])
    assert np.allclose(model.v_template[mv], pos, atol=1e-6)


def test_webp_texture_and_normal_map() -> None:
    data, _ = _glb(with_normal=True)
    gltf, binary = read_glb(data)
    assert gltf["materials"][0]["normalTexture"] == {"index": 1}
    for image in gltf["images"]:
        assert image["mimeType"] == "image/webp"
        view = gltf["bufferViews"][image["bufferView"]]
        img = Image.open(io.BytesIO(binary[view["byteOffset"] : view["byteOffset"] + view["byteLength"]]))
        assert img.format == "WEBP"
    prim = gltf["meshes"][0]["primitives"][0]
    tan = decode_accessor(gltf, binary, prim["attributes"]["TANGENT"])
    assert np.allclose(np.linalg.norm(tan[:, :3], axis=1), 1.0, atol=1e-4)
    assert set(np.unique(tan[:, 3])) <= {-1.0, 1.0}


def test_glb_bytes_are_deterministic() -> None:
    a, _ = _glb()
    b, _ = _glb()
    assert a == b


def test_tangents_are_orthogonal_to_normals() -> None:
    model, _ = model_and_assets()
    mesh = split_for_uv(model.v_template, model.faces, model.uv)
    t = compute_tangents(mesh)
    assert np.abs((t[:, :3] * mesh.normals).sum(1)).max() < 1e-4


def test_reader_parses_our_layers() -> None:
    data, _ = _glb()
    meshes = read_meshes(data)
    model, _ = model_and_assets()
    assert meshes[0].name == "head"
    assert len(meshes[0].faces) == len(model.faces)
