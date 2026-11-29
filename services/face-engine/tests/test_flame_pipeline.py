"""The ground-truth checks re-run on FLAME 2023 Open. Collected only when FACE_ENGINE_FLAME_MODEL_PATH is set."""

from __future__ import annotations

import os
from collections.abc import Iterator
from pathlib import Path

import numpy as np
import pytest

from face_engine.anatomy.warp import LayerWarp
from face_engine.device import CPU
from face_engine.export.gltf import read_glb
from face_engine.morphable.flame import load_flame
from face_engine.pipeline.outputs import finalize
from face_engine.pipeline.photos import reconstruct_photos
from face_engine.pipeline.scan import reconstruct_scan
from face_engine.render.afscan_synth import SynthScanSpec, frame_poses, make_scan_package
from face_engine.scan.package import read_scan_package

from . import helpers
from .helpers import GroundTruthDetector, ground_truth_points, gt_detector_for, photo_inputs, render_photos

pytestmark = pytest.mark.flame


@pytest.fixture(scope="module", autouse=True)
def flame_model() -> Iterator[None]:
    model = load_flame(
        Path(os.environ["FACE_ENGINE_FLAME_MODEL_PATH"]), os.environ.get("FACE_ENGINE_FLAME_MODEL_SHA256", "")
    )
    helpers.use_model(model)
    yield
    helpers.use_model(None)


def _subject(seed: int) -> helpers.Subject:
    model, _ = helpers.model_and_assets()
    betas = np.zeros(model.n_shape)
    betas[:50] = np.random.default_rng(seed).normal(0.0, 0.8, 50)
    return helpers.Subject(betas, model.shaped(betas))


def test_flame_photos_ground_truth() -> None:
    _, assets = helpers.model_and_assets()
    subj = _subject(1)
    photos = render_photos(subj, landmark_noise_px=1.5, seed=1)
    head = reconstruct_photos(
        assets,
        photo_inputs(photos),
        locale="pt-BR",
        texture_size=1024,
        progress=lambda s, f: None,
        detect=gt_detector_for(photos),
    )
    err = np.linalg.norm(head.vertices - subj.vertices, axis=1)[assets.face_mask] * 1000.0
    assert err.mean() < 2.5, err.mean()
    files, summary = finalize(assets, head, anatomy=None)
    gltf, _ = read_glb(files["head.glb"])
    assert gltf["scenes"][0]["extras"]["model"] == "flame2023_open"
    assert 110 < summary["measurements"]["bizygomaticWidthMm"] < 170


def test_flame_truedepth_ground_truth(tmp_path: Path) -> None:
    _, assets = helpers.model_and_assets()
    subj = _subject(2)
    spec = SynthScanSpec()
    path = tmp_path / "scan.afscan"
    path.write_bytes(make_scan_package(assets, subj.vertices, helpers.texture(), spec))
    det = GroundTruthDetector()
    for frame, pose in zip(read_scan_package(path).frames, frame_poses(spec), strict=True):
        det.register_rgb(frame.color.rgb, ground_truth_points(subj.vertices, frame.K_color, pose))
    head = reconstruct_scan(
        assets, path, locale="pt-BR", texture_size=1024, device=CPU, progress=lambda s, f: None, detect=det
    )
    err = np.linalg.norm(head.vertices - subj.vertices, axis=1)[assets.face_mask] * 1000.0
    assert err.mean() < 1.0, err.mean()
    assert head.accuracy_mm is not None
    assert head.accuracy_mm < 1.0


def test_flame_identity_warp() -> None:
    model, assets = helpers.model_and_assets()
    warp = LayerWarp(assets, model.v_template)
    pts = model.v_template[assets.face_mask][::7] - 0.004
    assert np.abs(warp.apply(pts) - pts).max() < 1e-6
