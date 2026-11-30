"""Grid ray caster: exact nearest hits, compared with a brute-force Moller-Trumbore over every triangle."""

from __future__ import annotations

import numpy as np

from face_engine.geometry.raycast import RayCaster

from .helpers import model_and_assets


def _brute(V: np.ndarray, F: np.ndarray, o: np.ndarray, d: np.ndarray, tmax: float) -> np.ndarray:
    a, b, c = V[F[:, 0]], V[F[:, 1]], V[F[:, 2]]
    e1, e2 = b - a, c - a
    out = np.full(len(o), np.inf)
    for i in range(len(o)):
        p = np.cross(d[i], e2)
        det = (e1 * p).sum(1)
        ok = np.abs(det) > 1e-30
        inv = np.where(ok, 1.0 / np.where(ok, det, 1.0), 0.0)
        s = o[i] - a
        u = (s * p).sum(1) * inv
        q = np.cross(s, e1)
        v = (q @ d[i]) * inv
        t = (e2 * q).sum(1) * inv
        hit = ok & (u >= 0) & (v >= 0) & (u + v <= 1) & (t >= 0) & (t <= tmax)
        if hit.any():
            out[i] = t[hit].min()
    return out


def test_matches_brute_force_on_the_head_mesh() -> None:
    model, _ = model_and_assets()
    V, F = model.v_template, model.faces
    caster = RayCaster(V, F)
    rng = np.random.default_rng(3)
    o = rng.normal(0.0, 0.05, (300, 3)) + V.mean(axis=0)
    d = rng.normal(0.0, 1.0, (300, 3))
    d /= np.linalg.norm(d, axis=1, keepdims=True)
    hits = caster.cast(o, d, 0.5)
    ref = _brute(V, F, o, d, 0.5)
    assert np.array_equal(np.isfinite(hits.t), np.isfinite(ref))
    fin = np.isfinite(ref)
    assert np.abs(hits.t[fin] - ref[fin]).max() < 1e-9
    # Hit points reconstructed from (face, barycentrics) lie on the ray.
    p = (V[F[hits.face[fin]]] * hits.bary[fin, :, None]).sum(axis=1)
    assert np.abs(p - (o[fin] + d[fin] * hits.t[fin, None])).max() < 1e-9


def test_misses_limits_and_both_directions() -> None:
    model, _ = model_and_assets()
    V, F = model.v_template, model.faces
    caster = RayCaster(V, F)
    far = np.array([[1.0, 1.0, 1.0]])
    assert not caster.cast(far, np.array([[1.0, 0.0, 0.0]]), 10.0).hit.any()
    centre = V.mean(axis=0, keepdims=True)
    up = np.array([[0.0, 1.0, 0.0]])
    assert not caster.cast(centre, up, 0.01).hit.any()
    hits, signed = caster.cast_both_ways(centre + np.array([[0.0, 0.08, 0.0]]), up, 0.2)
    assert hits.hit.all()
    assert abs(signed[0]) == hits.t[0]
    again = caster.cast(np.repeat(centre, 4, 0), np.repeat(up, 4, 0), 1.0)
    assert np.all(again.t == again.t[0])
