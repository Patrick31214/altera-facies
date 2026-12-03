from __future__ import annotations

import numpy as np

from face_engine.landmarks.canonical import REGIONS, canonical_face, mirror_index
from face_engine.morphable.model import JOINT_JAW, N_JOINTS
from face_engine.morphable.synthetic import build_synthetic_model

from .helpers import model_and_assets


def test_synthetic_model_has_flame_structure() -> None:
    model, _ = model_and_assets()
    model.validate()
    assert len(model.parents) == N_JOINTS
    assert model.posedirs.shape == (36, model.n_vertices * 3)
    assert model.uv.faces.shape == model.faces.shape
    assert model.uv.coords.min() >= 0.0
    assert model.uv.coords.max() <= 1.0
    assert model.eyeball_mask.sum() > 0


def test_synthetic_model_is_deterministic() -> None:
    a = build_synthetic_model()
    build_synthetic_model.cache_clear()
    b = build_synthetic_model()
    assert a.sha256 == b.sha256
    assert np.array_equal(a.shapedirs, b.shapedirs)


def test_lbs_zero_pose_equals_shaped() -> None:
    model, _ = model_and_assets()
    betas = np.random.default_rng(0).normal(size=model.n_shape)
    psi = np.random.default_rng(1).normal(size=model.n_expr) * 0.3
    v = model.lbs(betas, psi, np.zeros((N_JOINTS, 3)))
    assert np.allclose(v, model.shaped(betas, psi))


def test_jaw_rotation_moves_only_the_lower_face() -> None:
    model, assets = model_and_assets()
    pose = np.zeros((N_JOINTS, 3))
    pose[JOINT_JAW] = [0.25, 0.0, 0.0]
    v = model.lbs(np.zeros(model.n_shape), None, pose)
    moved = np.linalg.norm(v - model.v_template, axis=1)
    lm = assets.landmarks(model.v_template)
    chin, forehead = lm[152], lm[10]
    near_chin = np.linalg.norm(model.v_template - chin, axis=1) < 0.01
    near_forehead = np.linalg.norm(model.v_template - forehead, axis=1) < 0.01
    assert moved[near_chin].mean() > 0.005
    assert moved[near_forehead].max() < 1e-6


def test_landmark_embedding_matches_canonical_face() -> None:
    model, assets = model_and_assets()
    emb = assets.embedding
    assert emb.final_rms_mm < 1.0
    lm = assets.landmarks(model.v_template)
    err = np.linalg.norm(lm - canonical_face().vertices, axis=1) * 1000
    assert np.median(err) < 0.5
    assert err.max() < 3.0


def test_face_regions_cover_every_region() -> None:
    _, assets = model_and_assets()
    counts = np.bincount(assets.vertex_region[assets.vertex_region >= 0], minlength=len(REGIONS))
    assert (counts > 20).all()


def test_symmetric_vertices_are_mirrors() -> None:
    model, assets = model_and_assets()
    mirrored = model.v_template[assets.symmetric_vertex] * np.array([-1.0, 1.0, 1.0])
    assert np.median(np.linalg.norm(mirrored - model.v_template, axis=1)) < 1e-6


def test_mediapipe_mirror_index_is_an_involution() -> None:
    m = mirror_index()
    assert np.array_equal(m[m], np.arange(len(m)))
    assert m[33] == 263
    assert m[61] == 291


def test_uv_raster_maps_texels_to_the_surface() -> None:
    model, assets = model_and_assets()
    r = assets.uv_raster(256)
    assert 0.6 < r.mask.mean() < 0.98
    (rows, _cols), pts = r.surface_points(model.v_template, model.faces)
    assert len(rows) == r.mask.sum()
    assert np.isfinite(pts).all()


def test_spherical_layout_does_not_depend_on_memory_alignment() -> None:
    """NumPy's SIMD arctan2/arccos treat unaligned leading elements differently; the layout must not care."""
    from face_engine.morphable.synthetic import HEAD_CENTRE
    from face_engine.morphable.uv import build_spherical_layout

    model, _ = model_and_assets()
    eyes = model.eyeball_mask
    results = set()
    for offset in range(0, 64, 8):
        buf = np.empty(model.v_template.nbytes + 128, dtype=np.uint8)
        start = (-buf.ctypes.data) % 64 + offset
        v = buf[start : start + model.v_template.nbytes].view(np.float64).reshape(model.v_template.shape)
        v[...] = model.v_template
        layout = build_spherical_layout(v, model.faces, eyes, HEAD_CENTRE)
        results.add(layout.coords.tobytes())
    assert len(results) == 1
