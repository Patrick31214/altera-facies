"""End-to-end photos pipeline on rendered heads with known parameters (errors in millimetres)."""

from __future__ import annotations

import json
import time
from pathlib import Path

import cv2
import numpy as np
import pytest

from face_engine.export.gltf import decode_accessor, read_glb
from face_engine.pipeline.outputs import FILE_GLB, FILE_LANDMARKS, FILE_MEASUREMENTS, FILE_PARAMS, finalize
from face_engine.pipeline.photos import QualityRejectedError, reconstruct_photos
from face_engine.quality.gate import ViewLabel
from face_engine.render.synthetic import HAIRLINE_ABOVE_FOREHEAD_M, sample_texture

from .helpers import gt_detector_for, model_and_assets, photo_inputs, render_photos, subject, texture


def _run(photos, detect=None, size: int = 1024):
    _, assets = model_and_assets()
    return reconstruct_photos(
        assets,
        photo_inputs(photos),
        locale="pt-BR",
        texture_size=size,
        progress=lambda s, f: None,
        detect=detect,
    )


@pytest.fixture(scope="module")
def gt_case():
    subj = subject(21, 0.8)
    photos = render_photos(subj, landmark_noise_px=1.5, seed=3)
    head = _run(photos, gt_detector_for(photos))
    return subj, photos, head


def test_geometry_error_in_millimetres(gt_case) -> None:
    subj, _, head = gt_case
    _, assets = model_and_assets()
    err = np.linalg.norm(head.vertices - subj.vertices, axis=1)[assets.face_mask] * 1000.0
    assert err.mean() < 2.0, err.mean()
    assert np.percentile(err, 95) < 4.0
    assert head.fidelity == "estimated"
    assert head.quality["status"] == "accepted"


def test_texture_matches_the_true_skin(gt_case) -> None:
    _, _, head = gt_case
    model, assets = model_and_assets()
    raster = assets.uv_raster(head.texture.shape[0])
    face_tri = assets.face_mask[model.faces].all(axis=1)
    sel = face_tri[raster.tri[raster.rows, raster.cols]]
    rows, cols = raster.rows[sel], raster.cols[sel]
    tri = raster.tri[rows, cols]
    b = raster.bary[rows, cols].astype(np.float64)
    uv = (model.uv.coords[model.uv.faces[tri]] * b[:, :, None]).sum(axis=1)
    truth = sample_texture(texture(), uv)
    got = head.texture[rows, cols].astype(np.float64) / 255.0
    # The rendered photos carry Lambert shading (smooth, low frequency), so the baked albedo is compared on what
    # shading does not change: chromaticity, and the placement of every feature (brows, eyes, lips, hairline),
    # measured as the correlation of luminance after removing the low-frequency shading from both.
    chroma_err = np.abs(got / got.sum(1, keepdims=True) - truth / truth.sum(1, keepdims=True)).mean()
    assert chroma_err < 0.03

    def detail(values: np.ndarray) -> np.ndarray:
        img = np.zeros(raster.tri.shape)
        img[rows, cols] = values.sum(1)
        mask = np.zeros(raster.tri.shape)
        mask[rows, cols] = 1.0
        blur = cv2.GaussianBlur(img, (0, 0), 12) / np.maximum(cv2.GaussianBlur(mask, (0, 0), 12), 1e-6)
        return (img - blur)[rows, cols]

    corr = np.corrcoef(detail(got), detail(truth))[0, 1]
    assert corr > 0.85, corr
    assert head.quality["texture"]["faceCoverage"] > 0.85


def test_hairline_trichion_is_found(gt_case) -> None:
    subj, _, head = gt_case
    model, assets = model_and_assets()
    assert head.trichion is not None
    tri = model.faces[head.trichion.face_index]
    p = (subj.vertices[tri] * head.trichion.bary[:, None]).sum(0)
    expected_y = assets.landmarks(subj.vertices)[10, 1] + HAIRLINE_ABOVE_FOREHEAD_M
    assert abs(p[1] - expected_y) < 0.006


def test_outputs_and_measurements(gt_case, output_dir: Path) -> None:
    _, _, head = gt_case
    _, assets = model_and_assets()
    files, summary = finalize(assets, head, anatomy=None)
    assert {FILE_GLB, FILE_PARAMS, FILE_LANDMARKS, FILE_MEASUREMENTS, "quality.json", "asymmetry.f32"} <= set(
        files
    )
    (output_dir / "photos_head.glb").write_bytes(files[FILE_GLB])
    gltf, binary = read_glb(files[FILE_GLB])
    assert gltf["scenes"][0]["extras"]["fidelity"] == "estimated"
    pos = decode_accessor(gltf, binary, gltf["meshes"][0]["primitives"][0]["attributes"]["POSITION"])
    assert np.isfinite(pos).all()
    meas = json.loads(files[FILE_MEASUREMENTS])
    thirds = meas["facialThirds"]
    assert thirds["upperBoundary"] == "hairline_detected"
    assert thirds["upperPercent"] + thirds["middlePercent"] + thirds["lowerPercent"] == pytest.approx(
        100, abs=0.2
    )
    assert 100 < meas["bizygomaticWidthMm"] < 200
    assert meas["nasolabialAngleAvailable"] is True
    assert 60 < meas["nasolabialAngleDeg"] < 160
    assert 80 < meas["symmetry"]["index"] <= 100
    params = json.loads(files[FILE_PARAMS])
    assert params["neutralised"] is True
    assert len(params["views"]) == 3
    assert summary["anatomy"]["layers"][1] == {"id": "fat", "label": "Gordura", "status": "not_installed"}


def test_front_only_photo_has_no_profile_measurement() -> None:
    subj = subject(22, 0.8)
    photos = render_photos(subj, views=((ViewLabel.FRONT, 0.0),))
    head = _run(photos, gt_detector_for(photos))
    _, assets = model_and_assets()
    _, summary = finalize(assets, head, anatomy=None)
    assert summary["measurements"]["nasolabialAngleDeg"] is None
    assert summary["measurements"]["nasolabialAngleAvailable"] is False


def test_rejected_front_photo_stops_the_job_with_reasons() -> None:
    subj = subject(23, 0.8)
    photos = render_photos(subj, views=((ViewLabel.FRONT, 0.0), (ViewLabel.LEFT, -40.0)))
    bad = [
        photos[0].__class__(photos[0].label, b"not an image", photos[0].K, photos[0].pose, photos[0].points),
        photos[1],
    ]
    with pytest.raises(QualityRejectedError) as exc:
        _run(bad, gt_detector_for(photos))
    report = exc.value.report
    assert report["status"] == "rejected"
    front = next(p for p in report["photos"] if p["view"] == "front")
    assert front["reasons"][0]["code"] == "unreadable_image"


def test_mislabelled_side_photo_is_reported_and_skipped() -> None:
    subj = subject(24, 0.8)
    photos = render_photos(subj, views=((ViewLabel.FRONT, 0.0), (ViewLabel.LEFT, 40.0)))
    head = _run(photos, gt_detector_for(photos))
    assert head.quality["status"] == "partial"
    left = next(p for p in head.quality["photos"] if p["view"] == "left")
    assert left["accepted"] is False
    assert left["reasons"][0]["code"] == "pose_wrong_side"


def test_outputs_are_deterministic() -> None:
    subj = subject(25, 0.8)
    photos = render_photos(subj, landmark_noise_px=1.0, seed=9)
    det = gt_detector_for(photos)
    _, assets = model_and_assets()
    a = finalize(assets, _run(photos, det, size=512), anatomy=None)[0]
    b = finalize(assets, _run(photos, det, size=512), anatomy=None)[0]
    assert set(a) == set(b)
    for name in a:
        if name != "quality.json":
            assert a[name] == b[name], name


def test_with_mediapipe_on_rendered_photos() -> None:
    """Integration with the real detector: rendered heads are not real faces, so only sanity bounds apply."""
    subj = subject(26, 0.8)
    photos = render_photos(subj)
    head = _run(photos)
    _, assets = model_and_assets()
    err = np.linalg.norm(head.vertices - subj.vertices, axis=1)[assets.face_mask] * 1000.0
    assert head.quality["status"] == "accepted"
    assert err.mean() < 20.0


def test_three_12mp_photos_finish_well_under_20_seconds(output_dir: Path) -> None:
    """Performance budget: 3 photos (12 MP, 4032 x 3024) on 4 vCPU must finish in under 20 s end to end."""
    from face_engine.runtime import warm_up  # noqa: F401  (documented warm-up path; assets are warm here)

    _, assets = model_and_assets()
    subj = subject(27, 0.8)
    photos = render_photos(subj, size=(3024, 4032), distance=0.5)
    assets.uv_raster(2048)
    t0 = time.perf_counter()
    head = reconstruct_photos(
        assets, photo_inputs(photos), locale="pt-BR", texture_size=2048, progress=lambda s, f: None
    )
    files, _ = finalize(assets, head, anatomy=None)
    elapsed = time.perf_counter() - t0
    (output_dir / "timings.json").write_text(json.dumps({"three_photos_12mp_seconds": round(elapsed, 2)}))
    assert elapsed < 20.0, elapsed
    assert len(files[FILE_GLB]) > 10_000
