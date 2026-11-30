"""Facial regions per model vertex (regions.json + regions.u8)."""

from __future__ import annotations

import json

import numpy as np
import pytest

from face_engine.geometry.mesh import MeshQuery
from face_engine.landmarks.regions import FACE_REGIONS, NO_REGION, build_vertex_regions, classify_canonical
from face_engine.pipeline.outputs import FILE_REGION_MAP, FILE_REGIONS, HeadResult, finalize

from .helpers import model_and_assets, subject, texture


def _region_at_landmark(index: int) -> str:
    model, assets = model_and_assets()
    lm = assets.landmarks(model.v_template)
    cp = MeshQuery(model.v_template, model.faces).closest(lm[index : index + 1])
    tri = model.faces[cp.face_index[0]]
    v = int(tri[int(np.argmax(cp.bary[0]))])
    return FACE_REGIONS[int(assets.face_regions[v])]


def test_every_region_is_present_and_eyeballs_have_none() -> None:
    model, assets = model_and_assets()
    r = assets.face_regions
    assert r.dtype == np.uint8
    assert r.shape == (model.n_vertices,)
    for i, rid in enumerate(FACE_REGIONS):
        assert (r == i).sum() > 0, rid
    assert np.all(r[model.eyeball_mask] == NO_REGION)
    assert np.all(r[~model.eyeball_mask] < len(FACE_REGIONS))


@pytest.mark.parametrize(
    ("landmark", "region"),
    [
        (9, "glabella"),
        (151, "forehead"),
        (4, "nose"),
        (0, "upper_lip"),
        (17, "lower_lip"),
        (152, "chin"),
        (334, "brow_left"),
        (105, "brow_right"),
        (386, "periorbital_left"),
        (159, "periorbital_right"),
        (425, "cheek_left"),
        (205, "cheek_right"),
        (397, "jawline_left"),
        (172, "jawline_right"),
        (389, "temple_left"),
        (162, "temple_right"),
    ],
)
def test_landmarks_fall_in_their_region(landmark: int, region: str) -> None:
    assert _region_at_landmark(landmark) == region


def test_sides_are_the_subjects_own_and_symmetric() -> None:
    model, assets = model_and_assets()
    r = assets.face_regions
    x = model.v_template[:, 0]
    for base in ("temple", "brow", "periorbital", "cheek", "nasolabial", "jawline"):
        left = r == FACE_REGIONS.index(f"{base}_left")
        right = r == FACE_REGIONS.index(f"{base}_right")
        assert np.all(x[left] > -0.002), base  # +x is the subject's left in model space
        assert np.all(x[right] < 0.002), base
        assert abs(int(left.sum()) - int(right.sum())) <= max(4, 0.15 * left.sum()), base


def test_rules_are_deterministic_and_cached() -> None:
    model, assets = model_and_assets()
    again = build_vertex_regions(model, assets.embedding, assets.face_mask)
    assert np.array_equal(again, assets.face_regions)
    pts = np.array([[0.0, 4.8, 5.3], [0.0, -9.0, 4.0], [0.0, -11.0, 2.0], [0.0, 2.0, -9.0]])
    out = classify_canonical(pts, np.array([True, True, False, False]))
    assert [FACE_REGIONS[i] for i in out] == ["glabella", "chin", "submental", "scalp_ears"]


def test_every_result_carries_the_region_files() -> None:
    model, assets = model_and_assets()
    subj = subject(44, 0.8)
    head = HeadResult(
        source="patient_photos",
        fidelity="estimated",
        vertices=subj.vertices,
        betas=subj.betas,
        texture=texture(256),
        quality={},
        profile_visible=False,
    )
    files, _ = finalize(assets, head, anatomy=None)
    doc = json.loads(files[FILE_REGIONS])
    assert doc["version"] == 1
    assert doc["vertexRegion"] == FILE_REGION_MAP
    assert [r["id"] for r in doc["regions"]] == list(FACE_REGIONS)
    assert doc["regions"][0]["label"] == {"pt-BR": "Testa", "en": "Forehead", "es": "Frente"}
    raw = np.frombuffer(files[FILE_REGION_MAP], dtype=np.uint8)
    assert len(raw) == model.n_vertices
    assert np.array_equal(raw, assets.face_regions)
