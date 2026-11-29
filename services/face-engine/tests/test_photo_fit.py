"""Synthetic ground truth: heads with known parameters, landmarks projected with noise and outliers, errors in mm."""

from __future__ import annotations

import numpy as np
import pytest

from face_engine.fitting.photo_fit import EYE_CENTRE_TO_IRIS_M, IRIS_DIAMETER_M, ViewObservation, fit_photos
from face_engine.geometry.camera import FRONT_VIEW_ROTATION, Intrinsics, Pose, project
from face_engine.geometry.rotation import rotation_from_euler_yxz_degrees
from face_engine.morphable.model import JOINT_EYE_LEFT, JOINT_EYE_RIGHT

from .helpers import model_and_assets, subject


def _observations(
    seed: int, yaws: tuple[float, ...], noise_px: float, outlier_rate: float, focal_known: bool = True
):
    model, assets = model_and_assets()
    subj = subject(seed, 0.9)
    rng = np.random.default_rng(seed + 100)
    lm = assets.landmarks(subj.vertices)
    eyes = model.joints(subj.vertices)[[JOINT_EYE_LEFT, JOINT_EYE_RIGHT]]
    K = Intrinsics.from_focal_35mm(26.0, 3024, 4032)
    obs = []
    for i, yaw in enumerate(yaws):
        R = FRONT_VIEW_ROTATION @ rotation_from_euler_yxz_degrees(yaw, 3.0, 1.0)
        pose = Pose(R, np.array([0.01, -0.01, 0.5]))
        uv = project(pose.apply(lm), K)[:, :2]
        uv += rng.normal(0.0, noise_px, uv.shape)
        out = rng.random(len(uv)) < outlier_rate
        uv[out] += rng.normal(0.0, 40.0, (int(out.sum()), 2))
        z = float(pose.apply(eyes)[:, 2].mean()) - EYE_CENTRE_TO_IRIS_M
        iris = K.fx * IRIS_DIAMETER_M / z
        label = ("front", "left", "right")[i]
        obs.append(ViewObservation(label, K, uv, iris, focal_known))
    return subj, obs


@pytest.mark.parametrize(
    ("seed", "yaws", "limit_mm"),
    [(1, (0.0, -40.0, 40.0), 1.5), (2, (0.0, -40.0, 40.0), 1.5), (4, (0.0, -35.0), 3.0)],
)
def test_multiview_fit_recovers_the_head(seed: int, yaws: tuple[float, ...], limit_mm: float) -> None:
    _, assets = model_and_assets()
    subj, obs = _observations(seed, yaws, noise_px=2.0, outlier_rate=0.0)
    fit = fit_photos(assets, obs)
    err = np.linalg.norm(fit.vertices - subj.vertices, axis=1)[assets.face_mask] * 1000.0
    assert err.mean() < limit_mm, err.mean()
    assert np.percentile(err, 95) < 3 * limit_mm


@pytest.mark.parametrize("seed", [3, 9, 10])
def test_single_front_photo_recovers_shape_up_to_scale(seed: int) -> None:
    """One frontal photo cannot observe depth or absolute size well: the shape is right, the scale is a prior
    (iris diameter, about 5 %), which is why photo reconstructions are always flagged "estimated"."""
    from face_engine.geometry.rotation import kabsch

    _, assets = model_and_assets()
    subj, obs = _observations(seed, (0.0,), noise_px=2.0, outlier_rate=0.0)
    fit = fit_photos(assets, obs)
    m = assets.face_mask
    err = np.linalg.norm(fit.vertices - subj.vertices, axis=1)[m] * 1000.0
    R, t, s = kabsch(fit.vertices[m], subj.vertices[m], scale=True)
    aligned = np.linalg.norm(s * fit.vertices[m] @ R.T + t - subj.vertices[m], axis=1) * 1000.0
    assert aligned.mean() < 2.5
    assert abs(s - 1.0) < 0.1
    assert err.mean() < 8.0


def test_fit_is_robust_to_outliers() -> None:
    _, assets = model_and_assets()
    subj, obs = _observations(5, (0.0, -40.0, 40.0), noise_px=2.0, outlier_rate=0.12)
    fit = fit_photos(assets, obs)
    err = np.linalg.norm(fit.vertices - subj.vertices, axis=1)[assets.face_mask] * 1000.0
    assert err.mean() < 2.0
    assert all(v.inlier_fraction > 0.8 for v in fit.views)


def test_unknown_focal_length_is_estimated() -> None:
    _, assets = model_and_assets()
    subj, obs = _observations(6, (0.0, -40.0, 40.0), noise_px=1.5, outlier_rate=0.0, focal_known=False)
    fit = fit_photos(assets, obs)
    err = np.linalg.norm(fit.vertices - subj.vertices, axis=1)[assets.face_mask] * 1000.0
    assert err.mean() < 3.0
    assert 0.8 < fit.focal_scale < 1.25


def test_expression_is_neutralised() -> None:
    model, assets = model_and_assets()
    subj, obs = _observations(7, (0.0, -40.0, 40.0), noise_px=1.0, outlier_rate=0.0)
    # Re-project with a smile: the fitted output must still be the neutral shape.
    psi = np.zeros(model.n_expr)
    psi[0] = 0.8
    smiling = model.shaped(subj.betas, psi)
    lm = assets.landmarks(smiling)
    obs2 = []
    for v, yaw in zip(obs, (0.0, -40.0, 40.0), strict=True):
        R = FRONT_VIEW_ROTATION @ rotation_from_euler_yxz_degrees(yaw, 3.0, 1.0)
        uv = project(Pose(R, np.array([0.01, -0.01, 0.5])).apply(lm), v.K)[:, :2]
        obs2.append(ViewObservation(v.label, v.K, uv, v.iris_diameter_px, True))
    fit = fit_photos(assets, obs2)
    assert fit.psi_fitted[0] > 0.3
    err = np.linalg.norm(fit.vertices - subj.vertices, axis=1)[assets.face_mask] * 1000.0
    assert err.mean() < 2.0


def test_fit_is_deterministic() -> None:
    _, assets = model_and_assets()
    _, obs = _observations(8, (0.0, -40.0, 40.0), noise_px=2.0, outlier_rate=0.05)
    a = fit_photos(assets, obs)
    b = fit_photos(assets, obs)
    assert np.array_equal(a.vertices, b.vertices)
    assert np.array_equal(a.betas, b.betas)
