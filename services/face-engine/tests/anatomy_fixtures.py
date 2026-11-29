"""Synthetic anatomy layers for tests only (geometric stand-ins on the synthetic template, never product anatomy)."""

from __future__ import annotations

import hashlib
import json
from pathlib import Path

import numpy as np

from face_engine.export.gltf import NamedMesh, build_layer_glb
from face_engine.geometry.mesh import vertex_normals

from .helpers import model_and_assets


def _sub_mesh(
    vertices: np.ndarray, faces: np.ndarray, keep_faces: np.ndarray
) -> tuple[np.ndarray, np.ndarray]:
    f = faces[keep_faces]
    used, inv = np.unique(f, return_inverse=True)
    return vertices[used], inv.reshape(-1, 3).astype(np.int32)


def _tube(path: np.ndarray, radius: float, sides: int = 8) -> tuple[np.ndarray, np.ndarray]:
    verts = []
    for i, p in enumerate(path):
        d = path[min(i + 1, len(path) - 1)] - path[max(i - 1, 0)]
        d /= np.linalg.norm(d)
        a = np.cross(d, [0.0, 1.0, 0.0])
        if np.linalg.norm(a) < 1e-6:
            a = np.cross(d, [1.0, 0.0, 0.0])
        a /= np.linalg.norm(a)
        b = np.cross(d, a)
        for k in range(sides):
            ang = 2 * np.pi * k / sides
            verts.append(p + radius * (np.cos(ang) * a + np.sin(ang) * b))
    faces = []
    for i in range(len(path) - 1):
        for k in range(sides):
            a0, a1 = i * sides + k, i * sides + (k + 1) % sides
            b0, b1 = a0 + sides, a1 + sides
            faces += [(a0, a1, b0), (a1, b1, b0)]
    return np.asarray(verts), np.asarray(faces, dtype=np.int32)


def synthetic_layers() -> dict[str, list[NamedMesh]]:
    model, assets = model_and_assets()
    V, F = model.v_template, model.faces
    n = vertex_normals(V, F)
    face_tri = assets.face_mask[F].all(axis=1)
    forehead = (assets.vertex_region[F] == 0).all(axis=1)
    mv, mf = _sub_mesh(V - 0.003 * n, F, forehead)
    # The deep shell sits under forehead, cheeks, chin and jaw (regions 0, 4, 6, 7), not under eyes and nose.
    deep_regions = np.isin(assets.vertex_region[F], [0, 4, 6, 7]).all(axis=1) & face_tri
    bv, bf = _sub_mesh(V - 0.008 * n, F, deep_regions)
    lm = assets.landmarks(V)
    ln = assets.landmarks(V + n)  # normals at the landmarks (via the same embedding)
    ln = ln - lm
    path = np.stack([lm[98] + (lm[61] - lm[98]) * s for s in np.linspace(0, 1, 12)])
    pn = np.stack([ln[98] + (ln[61] - ln[98]) * s for s in np.linspace(0, 1, 12)])
    pn /= np.linalg.norm(pn, axis=1, keepdims=True)
    tv, tf = _tube(path - 0.004 * pn, 0.001)
    label = {"pt-BR": "estrutura de teste", "en": "test structure", "es": "estructura de prueba"}
    return {
        "muscles": [NamedMesh("test_forehead_patch", mv, mf, {"label": label})],
        "bone": [NamedMesh("test_shell", bv, bf, {"label": label})],
        "arteries": [NamedMesh("test_vessel", tv, tf, {"label": label})],
    }


def anchors_doc() -> dict[str, object]:
    model, assets = model_and_assets()
    V = model.v_template
    n = vertex_normals(V, model.faces)
    lm = assets.landmarks(V)
    ln = assets.landmarks(V + n) - lm
    ln /= np.linalg.norm(ln, axis=1, keepdims=True)
    return {
        "anchors": [
            {
                "id": "T1",
                "layer": "muscles",
                "structure": "test_forehead_patch",
                "position": list(lm[9] - 0.004 * ln[9]),
                "label": {"pt-BR": "Glabela"},
                "technique": "intramuscular",
                "riskLevel": "medium",
            },
            {
                "id": "F1",
                "layer": "planned_points",
                "structure": "",
                "position": list(lm[152]),
                "label": {"pt-BR": "Mento"},
                "technique": "supraperiosteal",
                "riskLevel": "low",
            },
        ]
    }


def write_pack(root: Path, *, template_sha: str | None = None, commercial: bool = True) -> Path:
    model, _ = model_and_assets()
    root.mkdir(parents=True, exist_ok=True)
    (root / "layers").mkdir(exist_ok=True)
    entries = []
    for layer_id, meshes in synthetic_layers().items():
        data = build_layer_glb(
            meshes, color_rgba=(1, 1, 1, 1), extras={}, copyright_text="test", layer_name=layer_id
        )
        path = root / "layers" / f"{layer_id}.glb"
        path.write_bytes(data)
        entries.append(
            {"id": layer_id, "file": f"layers/{layer_id}.glb", "sha256": hashlib.sha256(data).hexdigest()}
        )
    anchors = json.dumps(anchors_doc()).encode()
    (root / "anchors.json").write_bytes(anchors)
    manifest = {
        "format": "af-anatomy-pack",
        "version": 1,
        "packId": "test-pack",
        "packVersion": "0.0.1",
        "vendor": "tests",
        "licence": {"id": "test", "commercialUse": commercial, "attribution": "test fixture"},
        "template": {"model": model.name, "sha256": template_sha or model.sha256},
        "units": "m",
        "layers": entries,
        "anchors": {"file": "anchors.json", "sha256": hashlib.sha256(anchors).hexdigest()},
    }
    (root / "pack.json").write_text(json.dumps(manifest))
    return root
