"""Anatomy layer packs: format, statuses, and the warp onto a patient head (synthetic layers)."""

from __future__ import annotations

import json
from pathlib import Path

import numpy as np
import pytest

from face_engine.anatomy.pack import (
    AnatomyPackError,
    AnatomyPackIncompatibleError,
    layer_statuses,
    load_pack,
)
from face_engine.anatomy.warp import LayerWarp, embed
from face_engine.export.gltf_read import read_meshes
from face_engine.geometry.mesh import MeshQuery, face_normals
from face_engine.pipeline.outputs import HeadResult, finalize

from .anatomy_fixtures import anchors_doc, synthetic_layers, write_pack
from .helpers import model_and_assets, subject, texture


def _load(root: Path):
    model, _ = model_and_assets()
    return load_pack(root, model_name=model.name, model_sha256=model.sha256)


def _winding(vertices: np.ndarray, faces: np.ndarray, points: np.ndarray) -> np.ndarray:
    """Generalised winding number (Jacobson et al. 2013): an independent inside/outside oracle for the tests."""
    tri = vertices[faces]
    out = np.zeros(len(points))
    for s in range(0, len(points), 256):
        p = points[s : s + 256]
        A, B, C = (tri[None, :, k] - p[:, None] for k in range(3))
        a, b, c = (np.linalg.norm(X, axis=2) for X in (A, B, C))
        det = np.einsum("ijk,ijk->ij", A, np.cross(B, C))
        den = (
            a * b * c
            + np.einsum("ijk,ijk->ij", A, B) * c
            + np.einsum("ijk,ijk->ij", B, C) * a
            + np.einsum("ijk,ijk->ij", C, A) * b
        )
        out[s : s + 256] = 2.0 * np.arctan2(det, den).sum(axis=1) / (4.0 * np.pi)
    return out


def _signed_distance(assets, vertices: np.ndarray, points: np.ndarray) -> np.ndarray:
    """Distance to the skin, negative inside (sign from the winding number, not from any normal)."""
    faces = assets.model.faces[assets.skin_face_ids]
    d = MeshQuery(vertices, faces).closest(points).distance
    return np.where(_winding(vertices, faces, points) >= 0.5, -d, d)


def test_without_a_pack_layers_are_not_installed(tmp_path: Path) -> None:
    assert _load(tmp_path) is None
    statuses = {s["id"]: s["status"] for s in layer_statuses(None)}
    assert statuses.pop("skin") == "available"
    assert statuses.pop("planned_points") == "available"
    assert set(statuses.values()) == {"not_installed"}
    assert [s["id"] for s in layer_statuses(None)] == [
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
    ]


def test_pack_loads_and_reports_installed_layers(tmp_path: Path) -> None:
    pack = _load(write_pack(tmp_path / "pack"))
    assert pack is not None
    statuses = {s["id"]: s["status"] for s in layer_statuses(pack)}
    assert statuses["muscles"] == statuses["bone"] == statuses["arteries"] == "installed"
    assert statuses["veins"] == statuses["nerves"] == statuses["fat"] == "not_installed"
    assert len(pack.anchors) == 2


def test_incompatible_template_is_refused(tmp_path: Path) -> None:
    with pytest.raises(AnatomyPackIncompatibleError):
        _load(write_pack(tmp_path / "pack", template_sha="f" * 64))
    statuses = {s["id"]: s["status"] for s in layer_statuses(None, incompatible=True)}
    assert statuses["muscles"] == "incompatible"


def test_non_commercial_licence_is_refused(tmp_path: Path) -> None:
    with pytest.raises(AnatomyPackError, match="commercial"):
        _load(write_pack(tmp_path / "pack", commercial=False))


def test_tampered_file_is_refused(tmp_path: Path) -> None:
    root = write_pack(tmp_path / "pack")
    p = root / "layers" / "bone.glb"
    p.write_bytes(p.read_bytes() + b"\x00")
    with pytest.raises(AnatomyPackError, match="checksum"):
        _load(root)


def test_path_escape_is_refused(tmp_path: Path) -> None:
    root = write_pack(tmp_path / "pack")
    m = json.loads((root / "pack.json").read_text())
    m["layers"][0]["file"] = "../../etc/passwd"
    (root / "pack.json").write_text(json.dumps(m))
    with pytest.raises(AnatomyPackError):
        _load(root)


def test_identity_warp_is_exact() -> None:
    model, assets = model_and_assets()
    warp = LayerWarp(assets, model.v_template)
    for meshes in synthetic_layers().values():
        for m in meshes:
            assert np.abs(warp.apply(m.positions) - m.positions).max() < 1e-6


def test_shallow_layers_keep_their_depth_below_the_patient_skin() -> None:
    model, assets = model_and_assets()
    patient = subject(41, 0.8).vertices
    warp = LayerWarp(assets, patient)
    muscle = synthetic_layers()["muscles"][0]
    warped = warp.apply(muscle.positions)
    depth_t = _signed_distance(assets, model.v_template, muscle.positions)
    depth_p = _signed_distance(assets, patient, warped)
    assert np.allclose(depth_t, -0.003, atol=3e-4)
    assert np.abs(depth_p - depth_t).max() < 6e-4


def test_deep_layers_stay_inside_and_do_not_fold() -> None:
    _, assets = model_and_assets()
    patient = subject(42, 0.8).vertices
    warp = LayerWarp(assets, patient)
    bone = synthetic_layers()["bone"][0]
    warped = warp.apply(bone.positions)
    assert (_signed_distance(assets, patient, warped) < 0).all()
    n0 = face_normals(bone.positions, bone.faces)
    n1 = face_normals(warped, bone.faces)
    flipped = ((n0 * n1).sum(axis=1) < 0).mean()
    assert flipped < 0.002
    e0 = np.linalg.norm(bone.positions[bone.faces[:, 0]] - bone.positions[bone.faces[:, 1]], axis=1)
    e1 = np.linalg.norm(warped[bone.faces[:, 0]] - warped[bone.faces[:, 1]], axis=1)
    assert np.percentile(e1 / e0, 99) < 1.6


def test_uniform_scaling_is_reproduced() -> None:
    model, assets = model_and_assets()
    c = model.v_template.mean(axis=0)
    patient = c + 1.08 * (model.v_template - c)
    warp = LayerWarp(assets, patient)
    for meshes in synthetic_layers().values():
        for m in meshes:
            expected = c + 1.08 * (m.positions - c)
            assert np.abs(warp.apply(m.positions) - expected).max() < 4e-4


def test_embedding_reports_offsets() -> None:
    _, assets = model_and_assets()
    bone = synthetic_layers()["bone"][0]
    e = embed(assets, bone.positions)
    # The fixture offsets the template along vertex normals, so a few points in concave spots end up shallower.
    assert (e.offset < 0).all()
    assert np.mean(np.abs(e.offset + 0.008) < 6e-4) > 0.98


def test_job_outputs_contain_warped_layers_and_anchors(tmp_path: Path) -> None:
    model, assets = model_and_assets()
    pack = _load(write_pack(tmp_path / "pack"))
    subj = subject(43, 0.8)
    head = HeadResult(
        source="patient_photos",
        fidelity="estimated",
        vertices=subj.vertices,
        betas=subj.betas,
        texture=texture(256),
        quality={},
        profile_visible=False,
    )
    files, summary = finalize(assets, head, anatomy=pack)
    assert {"anatomy/muscles.glb", "anatomy/bone.glb", "anatomy/arteries.glb", "anatomy/anchors.json"} <= set(
        files
    )
    meshes = read_meshes(files["anatomy/arteries.glb"])
    assert meshes[0].name == "test_vessel"
    assert meshes[0].extras["estimated"] is True
    assert meshes[0].extras["labelKey"] == "label.anatomy_estimated"
    anchors = json.loads(files["anatomy/anchors.json"])["anchors"]
    glabella = next(a for a in anchors if a["id"] == "T1")
    template_point = np.array([next(a for a in anchors_doc()["anchors"] if a["id"] == "T1")["position"]])
    template_depth = -_signed_distance(assets, model.v_template, template_point)[0] * 1000.0
    assert glabella["depthMm"] == pytest.approx(template_depth, abs=0.6)
    statuses = {s["id"]: s["status"] for s in summary["anatomy"]["layers"]}
    assert statuses["muscles"] == "installed"
