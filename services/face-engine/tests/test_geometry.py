from __future__ import annotations

import numpy as np
import pytest

from face_engine.geometry.camera import Intrinsics, Pose, backproject, project
from face_engine.geometry.mesh import (
    MeshQuery,
    closest_point_on_triangles,
    points_in_polygon,
    uniform_laplacian,
    vertex_normals,
)
from face_engine.geometry.rotation import (
    euler_yxz_degrees,
    kabsch,
    matrix_to_axis_angle,
    rodrigues,
    rotation_from_euler_yxz_degrees,
)
from face_engine.render.raster import rasterize
from face_engine.texture.fill import multiband_blend, push_pull

from .helpers import model_and_assets


def test_rodrigues_roundtrip() -> None:
    rng = np.random.default_rng(0)
    for _ in range(50):
        aa = rng.normal(0, 1.0, 3)
        aa *= min(1.0, 3.0 / np.linalg.norm(aa))
        R = rodrigues(aa)
        assert np.allclose(R @ R.T, np.eye(3), atol=1e-12)
        assert np.linalg.det(R) == pytest.approx(1.0)
        assert np.allclose(rodrigues(matrix_to_axis_angle(R)), R, atol=1e-9)


def test_euler_roundtrip() -> None:
    R = rotation_from_euler_yxz_degrees(30.0, -10.0, 5.0)
    assert euler_yxz_degrees(R) == pytest.approx((30.0, -10.0, 5.0), abs=1e-9)


def test_kabsch_recovers_similarity() -> None:
    rng = np.random.default_rng(1)
    src = rng.normal(size=(100, 3))
    R = rodrigues(np.array([0.2, -0.4, 0.1]))
    dst = 1.3 * src @ R.T + np.array([1.0, 2.0, 3.0])
    R2, t2, s2 = kabsch(src, dst, scale=True)
    assert np.allclose(R2, R, atol=1e-10)
    assert s2 == pytest.approx(1.3)
    assert np.allclose(t2, [1.0, 2.0, 3.0])


def test_closest_points_are_exact() -> None:
    model, _ = model_and_assets()
    q = MeshQuery(model.v_template, model.faces)
    rng = np.random.default_rng(2)
    pts = model.v_template[rng.choice(model.n_vertices, 60)] + rng.normal(0, 0.02, (60, 3))
    res = q.closest(pts)
    tri = model.v_template[model.faces]
    for i, p in enumerate(pts):
        cp, _ = closest_point_on_triangles(np.repeat(p[None], len(tri), 0), tri[:, 0], tri[:, 1], tri[:, 2])
        assert res.distance[i] == pytest.approx(np.linalg.norm(cp - p, axis=1).min(), abs=1e-12)


def test_closest_point_barycentrics_reconstruct_point() -> None:
    rng = np.random.default_rng(3)
    a, b, c = rng.normal(size=(3, 200, 3))
    p = rng.normal(size=(200, 3)) * 2
    pts, bary = closest_point_on_triangles(p, a, b, c)
    assert np.allclose(bary.sum(1), 1.0)
    assert (bary >= -1e-12).all()
    assert np.allclose(a * bary[:, :1] + b * bary[:, 1:2] + c * bary[:, 2:], pts)


def test_rasterizer_depth_of_a_plane() -> None:
    K = Intrinsics(100.0, 100.0, 31.5, 31.5, 64, 64)
    verts = np.array([[-1.0, -1.0, 2.0], [1.0, -1.0, 2.0], [1.0, 1.0, 2.0], [-1.0, 1.0, 2.0]])
    faces = np.array([[0, 1, 2], [0, 2, 3]], dtype=np.int32)
    r = rasterize(project(verts, K), faces, 64, 64)
    assert r.mask.all()
    assert np.allclose(r.depth, 2.0, atol=1e-5)
    v, u = np.mgrid[0:64, 0:64]
    back = backproject(u.astype(float), v.astype(float), r.depth.astype(float), K)
    assert np.allclose(back[..., 2], 2.0, atol=1e-5)


def test_rasterizer_z_buffer_keeps_nearest() -> None:
    K = Intrinsics(50.0, 50.0, 15.5, 15.5, 32, 32)
    near = np.array([[-1, -1, 2.0], [1, -1, 2.0], [0, 1, 2.0]])
    far = near + np.array([0, 0, 3.0])
    verts = np.concatenate([far, near])
    faces = np.array([[0, 1, 2], [3, 4, 5]], dtype=np.int32)
    r = rasterize(project(verts, K), faces, 32, 32)
    assert set(np.unique(r.tri[r.mask])) == {1}


def test_vertex_normals_point_outwards_on_synthetic_head() -> None:
    model, _ = model_and_assets()
    n = vertex_normals(model.v_template, model.faces)
    centre = model.v_template[~model.eyeball_mask].mean(axis=0)
    out = ((model.v_template - centre) * n).sum(axis=1)[~model.eyeball_mask]
    assert (out > 0).mean() > 0.97


def test_points_in_polygon() -> None:
    square = np.array([[0, 0], [1, 0], [1, 1], [0, 1]], dtype=float)
    pts = np.array([[0.5, 0.5], [1.5, 0.5], [-0.1, 0.2], [0.99, 0.01]])
    assert points_in_polygon(pts, square).tolist() == [True, False, False, True]


def test_laplacian_rows_sum_to_zero() -> None:
    model, _ = model_and_assets()
    L = uniform_laplacian(model.n_vertices, model.faces)
    assert np.allclose(np.asarray(L.sum(axis=1)).ravel(), 0.0)


def test_push_pull_keeps_known_and_fills_holes() -> None:
    rng = np.random.default_rng(4)
    img = rng.random((256, 256, 3)).astype(np.float32)
    mask = rng.random((256, 256)) > 0.7
    out = push_pull(img, mask)
    assert np.allclose(out[mask], img[mask])
    assert np.isfinite(out).all()
    assert out.min() >= 0.0
    assert out.max() <= 1.0


def test_multiband_blend_of_identical_images_is_identity() -> None:
    img = np.random.default_rng(5).random((128, 128, 3)).astype(np.float32)
    w1 = np.ones((128, 128), np.float32)
    w2 = np.linspace(0, 1, 128 * 128, dtype=np.float32).reshape(128, 128)
    out, total = multiband_blend([img, img], [w1, w2], levels=4)
    assert np.allclose(out, img, atol=1e-4)
    assert total.min() >= 1.0


def test_pose_inverse() -> None:
    pose = Pose(rodrigues(np.array([0.1, 0.2, 0.3])), np.array([1.0, 2.0, 3.0]))
    p = np.random.default_rng(6).normal(size=(10, 3))
    assert np.allclose(pose.inverse().apply(pose.apply(p)), p)
