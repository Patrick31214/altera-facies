"""Minimal, strict glTF 2.0 binary reader for triangle meshes (plain or EXT_meshopt_compression buffers)."""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any

import numpy as np

from face_engine.export.gltf import decode_accessor, read_glb
from face_engine.types import F64, I32

_COMPONENTS = {"SCALAR": 1, "VEC2": 2, "VEC3": 3, "VEC4": 4}
_DTYPES = {5120: np.int8, 5121: np.uint8, 5122: np.int16, 5123: np.uint16, 5125: np.uint32, 5126: np.float32}


@dataclass(frozen=True)
class NodeMesh:
    name: str
    positions: F64
    faces: I32
    extras: dict[str, Any]
    has_transform: bool


def _accessor(gltf: dict[str, Any], binary: bytes, index: int) -> np.ndarray:
    acc = gltf["accessors"][index]
    view = gltf["bufferViews"][acc["bufferView"]]
    if "EXT_meshopt_compression" in view.get("extensions", {}):
        return np.asarray(decode_accessor(gltf, binary, index))
    if view.get("buffer", 0) != 0:
        raise ValueError("only the GLB binary chunk is supported as a buffer")
    comps = _COMPONENTS[acc["type"]]
    dtype = np.dtype(_DTYPES[acc["componentType"]]).newbyteorder("<")
    count = int(acc["count"])
    elem = dtype.itemsize * comps
    stride = int(view.get("byteStride", elem))
    start = int(view.get("byteOffset", 0)) + int(acc.get("byteOffset", 0))
    end = start + stride * (count - 1) + elem
    if end > int(view.get("byteOffset", 0)) + int(view["byteLength"]) or end > len(binary):
        raise ValueError("accessor exceeds its buffer view")
    if stride == elem:
        arr = np.frombuffer(binary, dtype=dtype, count=count * comps, offset=start)
    else:
        rows = np.lib.stride_tricks.as_strided(
            np.frombuffer(binary, dtype=np.uint8, offset=start), shape=(count, elem), strides=(stride, 1)
        )
        arr = np.frombuffer(rows.copy().tobytes(), dtype=dtype)
    return arr.reshape(count, comps) if comps > 1 else arr


def read_meshes(data: bytes) -> list[NodeMesh]:
    gltf, binary = read_glb(data)
    out: list[NodeMesh] = []
    for node in gltf.get("nodes", []):
        if "mesh" not in node:
            continue
        mesh = gltf["meshes"][node["mesh"]]
        positions: list[F64] = []
        faces: list[I32] = []
        base = 0
        for prim in mesh["primitives"]:
            if prim.get("mode", 4) != 4:
                raise ValueError(f"node {node.get('name')}: only triangle primitives are supported")
            pos = np.asarray(_accessor(gltf, binary, prim["attributes"]["POSITION"]), dtype=np.float64)
            if "indices" in prim:
                idx = np.asarray(_accessor(gltf, binary, prim["indices"]), dtype=np.int64).reshape(-1)
            else:
                idx = np.arange(len(pos), dtype=np.int64)
            if len(idx) % 3 or (len(idx) and (idx.max() >= len(pos) or idx.min() < 0)):
                raise ValueError(f"node {node.get('name')}: invalid triangle indices")
            positions.append(pos)
            faces.append((idx.reshape(-1, 3) + base).astype(np.int32))
            base += len(pos)
        if not np.all(np.isfinite(np.concatenate(positions))):
            raise ValueError(f"node {node.get('name')}: non-finite positions")
        has_transform = any(k in node for k in ("matrix", "translation", "rotation", "scale"))
        out.append(
            NodeMesh(
                name=str(node.get("name") or mesh.get("name") or f"mesh{node['mesh']}"),
                positions=np.concatenate(positions),
                faces=np.concatenate(faces),
                extras=dict(node.get("extras") or {}),
                has_transform=has_transform,
            )
        )
    return out
