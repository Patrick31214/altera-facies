"""Multi-view fitting of the morphable model to 2D landmarks (photos pipeline).

Unknowns: identity `betas`, expression `psi` and jaw rotation (fitted, then neutralised), one rigid pose per view
and, when the focal length is not known from EXIF or intrinsics, a shared focal-length scale.

Method: Levenberg-Marquardt on robust (Cauchy, IRLS) reprojection residuals with analytic Jacobians for the
linear bases and poses, plus Gaussian priors (unit-variance coefficients) and a metric depth prior from the iris
diameter. Coarse to fine: rigid only, then low-order shape and expression, then the full basis. Visibility is
re-evaluated every iteration so contour landmarks on the far side of a turned head are ignored.

Everything is deterministic (no randomness, fixed iteration schedule).
"""

from __future__ import annotations

import math
from dataclasses import dataclass, field

import cv2
import numpy as np

from face_engine.geometry.camera import Intrinsics, Pose
from face_engine.geometry.mesh import vertex_normals
from face_engine.geometry.rotation import rodrigues, skew
from face_engine.landmarks import canonical as mp
from face_engine.morphable.assets import ModelAssets
from face_engine.morphable.model import JOINT_EYE_LEFT, JOINT_EYE_RIGHT, JOINT_JAW, N_JOINTS
from face_engine.types import F64, I64, Arr

IRIS_DIAMETER_M = 0.0117
"""Mean horizontal visible iris diameter of adults (about 11.7 mm, SD about 0.5 mm)."""
IRIS_DEPTH_SIGMA = 0.05
EYE_CENTRE_TO_IRIS_M = 0.0105
LANDMARK_SIGMA = 0.025
"""Landmark noise as a fraction of the inter-ocular distance (inflated for correlated detector errors)."""
CAUCHY_SCALE = 2.0
CONTOUR_WEIGHT = 0.25
FOCAL_LOG_SIGMA = 0.15
MAX_SHAPE = 100
MAX_EXPR = 50


@dataclass(frozen=True)
class ViewObservation:
    label: str
    K: Intrinsics
    landmarks: F64
    """(468, 2) detected pixel positions."""
    iris_diameter_px: float | None = None
    focal_known: bool = True


@dataclass
class FitState:
    betas: F64
    psi: F64
    jaw: F64
    rotations: list[F64]
    translations: list[F64]
    log_focal: float = 0.0


@dataclass(frozen=True)
class ViewFit:
    label: str
    pose: Pose
    K: Intrinsics
    rms_px: float
    rms_normalized: float
    inlier_fraction: float
    used_landmarks: int


@dataclass(frozen=True)
class PhotoFit:
    betas: F64
    psi_fitted: F64
    jaw_fitted: F64
    views: list[ViewFit]
    vertices: F64
    """Neutral-expression, neutral-pose vertices (model space, metres)."""
    iterations: int
    focal_scale: float
    history: list[float] = field(default_factory=list)


def _contour_set() -> Arr:
    m = np.zeros(mp.N_MESH, dtype=bool)
    m[list(mp.FACE_OVAL)] = True
    return m


_CONTOUR = _contour_set()


def initial_pose(model_points: F64, image_points: F64, K: Intrinsics) -> Pose:
    model_points = np.ascontiguousarray(model_points, dtype=np.float64)
    image_points = np.ascontiguousarray(image_points, dtype=np.float64)
    ok, rvec, tvec = cv2.solvePnP(
        model_points,
        image_points,
        K.K,
        np.zeros(5),
        flags=cv2.SOLVEPNP_EPNP,
    )
    if not ok:
        raise RuntimeError("pose initialisation failed")
    ok, rvec, tvec = cv2.solvePnP(
        model_points,
        image_points,
        K.K,
        np.zeros(5),
        np.asarray(rvec),
        np.asarray(tvec),
        useExtrinsicGuess=True,
        flags=cv2.SOLVEPNP_ITERATIVE,
    )
    R = rodrigues(np.asarray(rvec, dtype=np.float64).reshape(3))
    t = np.asarray(tvec, dtype=np.float64).reshape(3)
    if t[2] < 0:  # mirrored solution; flip to the physical one in front of the camera
        R = -R
        t = -t
    return Pose(R, t)


class _Problem:
    def __init__(self, assets: ModelAssets, views: list[ViewObservation], n_shape: int, n_expr: int) -> None:
        self.assets = assets
        self.model = assets.model
        self.views = views
        self.nb = min(n_shape, self.model.n_shape, MAX_SHAPE)
        self.ne = min(n_expr, self.model.n_expr, MAX_EXPR)
        emb = assets.embedding
        tri = self.model.faces[emb.face_index]  # (468, 3)
        self.lm_vertex_ids: I64 = np.asarray(np.unique(tri), dtype=np.int64)
        lookup = {int(v): i for i, v in enumerate(self.lm_vertex_ids)}
        self.lm_tri_local = np.vectorize(lookup.__getitem__)(tri)
        self.lm_bary = emb.bary
        ids = self.lm_vertex_ids
        self.sd = self.model.shapedirs[ids][:, :, : self.nb]
        self.ed = self.model.exprdirs[ids][:, :, : self.ne]
        self.focal_free = not all(v.focal_known for v in views)
        self.normalizers = []
        for v in views:
            iod = float(np.linalg.norm(v.landmarks[263] - v.landmarks[33]))
            # Profile views shorten the inter-ocular distance; use the face height as the floor.
            height = float(np.linalg.norm(v.landmarks[10] - v.landmarks[152]))
            self.normalizers.append(max(iod, 0.55 * height) * LANDMARK_SIGMA)

    # --- forward model -------------------------------------------------------------------------------
    def posed_landmark_vertices(self, state: FitState, jaw: F64 | None = None) -> tuple[F64, F64, F64]:
        """Posed vertices of the landmark triangles, their blended rotations and the posed eye centres."""
        model = self.model
        v_shaped_full = model.shaped(state.betas[: self.nb], state.psi[: self.ne])
        pose = np.zeros((N_JOINTS, 3))
        pose[JOINT_JAW] = state.jaw if jaw is None else jaw
        A, posed_joints = model.skinning_transforms(v_shaped_full, pose)
        R = rodrigues(pose)
        pose_feature = (R[1:] - np.eye(3)).reshape(-1)
        ids = self.lm_vertex_ids
        posedirs = model.posedirs.reshape(model.posedirs.shape[0], -1, 3)[:, ids, :]
        v_posed = v_shaped_full[ids] + np.einsum("p,pvc->vc", pose_feature, posedirs)
        T = np.einsum("vj,jab->vab", model.lbs_weights[ids], A)
        verts = np.einsum("vab,vb->va", T[:, :3, :3], v_posed) + T[:, :3, 3]
        eyes = posed_joints[[JOINT_EYE_LEFT, JOINT_EYE_RIGHT]]
        return verts, T[:, :3, :3], eyes

    def landmarks3d(self, verts: F64) -> F64:
        t = self.lm_tri_local
        b = self.lm_bary
        return np.asarray(
            verts[t[:, 0]] * b[:, 0:1] + verts[t[:, 1]] * b[:, 1:2] + verts[t[:, 2]] * b[:, 2:3]
        )

    def landmark_normals(self, state: FitState) -> F64:
        v = self.model.shaped(state.betas[: self.nb])
        n = vertex_normals(v, self.model.faces)
        tri = self.model.faces[self.assets.embedding.face_index]
        out = (n[tri] * self.lm_bary[:, :, None]).sum(axis=1)
        return np.asarray(out / np.maximum(np.linalg.norm(out, axis=1, keepdims=True), 1e-12))


def _visibility(problem: _Problem, state: FitState, view_index: int, X: F64) -> Arr:
    R = state.rotations[view_index]
    t = state.translations[view_index]
    normals = problem.landmark_normals(state)
    cam_centre = -R.T @ t
    to_cam = cam_centre[None, :] - X
    to_cam /= np.linalg.norm(to_cam, axis=1, keepdims=True)
    cosang = (normals * to_cam).sum(axis=1)
    visible = cosang > math.cos(math.radians(78.0))
    # Contour landmarks only make sense on the near side (the silhouette moves on the far side).
    yaw_side = (R.T @ np.array([0.0, 0.0, -1.0]))[0]  # +x if the camera sits on the subject's left
    far_side = np.sign(X[:, 0]) * np.sign(yaw_side) < 0
    turned = abs(yaw_side) > math.sin(math.radians(15.0))
    return np.asarray(visible & ~(_CONTOUR & far_side & turned))


def _residuals_and_jacobian(
    problem: _Problem,
    state: FitState,
    *,
    use_shape: int,
    use_expr: bool,
    use_jaw: bool,
    robust_scale: float,
) -> tuple[F64, F64, list[dict[str, float]]]:
    nb, ne = problem.nb, problem.ne
    n_views = len(problem.views)
    n_params = nb + ne + 3 + 6 * n_views + 1
    off_jaw = nb + ne
    off_views = off_jaw + 3
    off_f = off_views + 6 * n_views

    verts, Tblend, eyes = problem.posed_landmark_vertices(state)
    X = problem.landmarks3d(verts)
    # d X / d betas, d X / d psi through the blended skinning rotations (joint motion is second order).
    t = problem.lm_tri_local
    b = problem.lm_bary
    dX_db = np.zeros((len(X), 3, nb))
    dX_de = np.zeros((len(X), 3, ne))
    for k in range(3):
        Rv = Tblend[t[:, k]]
        dX_db += b[:, k, None, None] * np.einsum("lab,lbn->lan", Rv, problem.sd[t[:, k]])
        if ne:
            dX_de += b[:, k, None, None] * np.einsum("lab,lbn->lan", Rv, problem.ed[t[:, k]])
    dX_dj = np.zeros((len(X), 3, 3))
    if use_jaw:
        h = 1e-4
        for a in range(3):
            jp = state.jaw.copy()
            jp[a] += h
            v2, _, _ = problem.posed_landmark_vertices(state, jp)
            dX_dj[:, :, a] = (problem.landmarks3d(v2) - X) / h

    rows_r: list[F64] = []
    rows_J: list[F64] = []
    stats: list[dict[str, float]] = []
    focal = math.exp(state.log_focal)
    for vi, view in enumerate(problem.views):
        R = state.rotations[vi]
        tt = state.translations[vi]
        P = X @ R.T + tt
        fx = view.K.fx * focal
        fy = view.K.fy * focal
        z = P[:, 2]
        u = fx * P[:, 0] / z + view.K.cx
        v = fy * P[:, 1] / z + view.K.cy
        obs = view.landmarks
        s = problem.normalizers[vi]
        res = np.stack([(u - obs[:, 0]) / s, (v - obs[:, 1]) / s], axis=1)
        visible = _visibility(problem, state, vi, X)
        w = np.where(_CONTOUR, CONTOUR_WEIGHT, 1.0) * visible
        norm = np.linalg.norm(res, axis=1)
        robust = 1.0 / (1.0 + (norm / robust_scale) ** 2)
        wt = np.sqrt(w * robust)
        # Projection Jacobian (2 x 3 per landmark), scaled.
        dproj = np.zeros((len(P), 2, 3))
        dproj[:, 0, 0] = fx / z
        dproj[:, 0, 2] = -fx * P[:, 0] / z**2
        dproj[:, 1, 1] = fy / z
        dproj[:, 1, 2] = -fy * P[:, 1] / z**2
        dproj /= s
        J = np.zeros((len(P), 2, n_params))
        RdXb = np.einsum("ab,lbn->lan", R, dX_db[:, :, :use_shape])
        J[:, :, :use_shape] = np.einsum("lij,ljn->lin", dproj, RdXb)
        if use_expr and ne:
            J[:, :, nb : nb + ne] = np.einsum("lij,ljn->lin", dproj, np.einsum("ab,lbn->lan", R, dX_de))
        if use_jaw:
            J[:, :, off_jaw : off_jaw + 3] = np.einsum(
                "lij,ljn->lin", dproj, np.einsum("ab,lbn->lan", R, dX_dj)
            )
        RX = X @ R.T
        J[:, :, off_views + 6 * vi : off_views + 6 * vi + 3] = np.einsum("lij,ljk->lik", dproj, -skew(RX))
        J[:, :, off_views + 6 * vi + 3 : off_views + 6 * vi + 6] = dproj
        if problem.focal_free:
            J[:, 0, off_f] = fx * P[:, 0] / z / s
            J[:, 1, off_f] = fy * P[:, 1] / z / s
        rows_r.append((res * wt[:, None]).reshape(-1))
        rows_J.append((J * wt[:, None, None]).reshape(-1, n_params))
        used = visible & (w > 0)
        inlier = used & (robust > 0.5)
        px = np.linalg.norm(res, axis=1) * s
        stats.append(
            {
                "rms_px": float(np.sqrt((px[inlier] ** 2).mean())) if inlier.any() else 0.0,
                "rms_normalized": float(np.sqrt((norm[inlier] ** 2).mean()) * LANDMARK_SIGMA)
                if inlier.any()
                else 0.0,
                "inliers": float(inlier.sum() / max(used.sum(), 1)),
                "used": float(used.sum()),
            }
        )
        # Metric depth prior from the iris diameter.
        if view.iris_diameter_px:
            z_iris = fx * IRIS_DIAMETER_M / view.iris_diameter_px
            E = eyes @ R.T + tt
            z_eye = float(E[:, 2].mean()) - EYE_CENTRE_TO_IRIS_M
            sig = IRIS_DEPTH_SIGMA * z_iris
            r_d = (z_eye - z_iris) / sig
            Jd = np.zeros(n_params)
            Jd[off_views + 6 * vi + 5] = 1.0 / sig
            dz_drot = -skew(eyes @ R.T)[:, 2, :].mean(axis=0)
            Jd[off_views + 6 * vi : off_views + 6 * vi + 3] = dz_drot / sig
            if problem.focal_free:
                Jd[off_f] = -z_eye / sig
            rows_r.append(np.array([r_d]))
            rows_J.append(Jd[None, :])

    # Priors.
    prior_r = [state.betas[:use_shape]]
    prior_J = np.zeros((use_shape, n_params))
    prior_J[:, :use_shape] = np.eye(use_shape)
    rows_r += prior_r
    rows_J.append(prior_J)
    if use_expr and ne:
        lam = 1.0
        rows_r.append(state.psi * lam)
        Je = np.zeros((ne, n_params))
        Je[:, nb : nb + ne] = np.eye(ne) * lam
        rows_J.append(Je)
    if use_jaw:
        lam_j = 1.0 / 0.05  # jaw rotation prior: sigma about 3 degrees for a closed, neutral mouth
        rows_r.append(state.jaw * lam_j)
        Jj = np.zeros((3, n_params))
        Jj[:, off_jaw : off_jaw + 3] = np.eye(3) * lam_j
        rows_J.append(Jj)
    if problem.focal_free:
        rows_r.append(np.array([state.log_focal / FOCAL_LOG_SIGMA]))
        Jf = np.zeros((1, n_params))
        Jf[0, off_f] = 1.0 / FOCAL_LOG_SIGMA
        rows_J.append(Jf)
    return np.concatenate(rows_r), np.concatenate(rows_J), stats


def _apply_step(problem: _Problem, state: FitState, delta: F64) -> FitState:
    nb, ne = problem.nb, problem.ne
    off_jaw = nb + ne
    off_views = off_jaw + 3
    new_rot = []
    new_t = []
    for vi in range(len(problem.views)):
        d = delta[off_views + 6 * vi : off_views + 6 * vi + 6]
        Rinc = rodrigues(d[:3])
        new_rot.append(Rinc @ state.rotations[vi])
        # Left-perturbation of the rotation acts on R @ X; translation is additive.
        new_t.append(state.translations[vi] + d[3:])
    return FitState(
        betas=state.betas + delta[:nb],
        psi=state.psi + delta[nb:off_jaw],
        jaw=state.jaw + delta[off_jaw : off_jaw + 3],
        rotations=new_rot,
        translations=new_t,
        log_focal=state.log_focal + (float(delta[-1]) if problem.focal_free else 0.0),
    )


def _cost(r: F64) -> float:
    return float(r @ r)


def fit_photos(assets: ModelAssets, views: list[ViewObservation]) -> PhotoFit:
    model = assets.model
    problem = _Problem(assets, views, MAX_SHAPE, MAX_EXPR)
    nb, ne = problem.nb, problem.ne
    template_lm = assets.landmarks(model.v_template)
    rotations: list[F64] = []
    translations: list[F64] = []
    for view in views:
        pose = initial_pose(template_lm, view.landmarks, view.K)
        rotations.append(pose.R)
        translations.append(pose.t)
    state = FitState(np.zeros(nb), np.zeros(ne), np.zeros(3), rotations, translations, 0.0)
    n_params = nb + ne + 3 + 6 * len(views) + 1
    stages = [
        {"shape": 0, "expr": False, "jaw": False, "iters": 8, "robust": 4.0},
        {"shape": min(10, nb), "expr": True, "jaw": True, "iters": 10, "robust": CAUCHY_SCALE},
        {"shape": nb, "expr": True, "jaw": True, "iters": 25, "robust": CAUCHY_SCALE},
    ]
    history: list[float] = []
    iterations = 0
    stats: list[dict[str, float]] = []
    for stage in stages:
        use_shape = int(stage["shape"])
        use_expr = bool(stage["expr"])
        use_jaw = bool(stage["jaw"])
        robust = float(stage["robust"])
        mu = 1e-3
        active = np.zeros(n_params, dtype=bool)
        active[:use_shape] = True
        if use_expr:
            active[nb : nb + ne] = True
        if use_jaw:
            active[nb + ne : nb + ne + 3] = True
        active[nb + ne + 3 : nb + ne + 3 + 6 * len(views)] = True
        if problem.focal_free:
            active[-1] = True
        idx = np.nonzero(active)[0]
        r, J, stats = _residuals_and_jacobian(
            problem, state, use_shape=use_shape, use_expr=use_expr, use_jaw=use_jaw, robust_scale=robust
        )
        cost = _cost(r)
        for _ in range(int(stage["iters"])):
            iterations += 1
            Ja = J[:, idx]
            H = Ja.T @ Ja
            g = Ja.T @ r
            improved = False
            for _attempt in range(8):
                Hd = H + mu * np.diag(np.maximum(np.diag(H), 1e-9))
                step = np.linalg.solve(Hd, -g)
                delta = np.zeros(n_params)
                delta[idx] = step
                cand = _apply_step(problem, state, delta)
                r2, J2, stats2 = _residuals_and_jacobian(
                    problem,
                    cand,
                    use_shape=use_shape,
                    use_expr=use_expr,
                    use_jaw=use_jaw,
                    robust_scale=robust,
                )
                c2 = _cost(r2)
                if c2 < cost:
                    state, r, J, stats, cost = cand, r2, J2, stats2, c2
                    mu = max(mu / 3.0, 1e-7)
                    improved = True
                    break
                mu *= 4.0
            history.append(cost)
            if not improved or (len(history) > 1 and abs(history[-2] - cost) < 1e-7 * max(cost, 1.0)):
                break

    focal = math.exp(state.log_focal)
    view_fits = []
    for vi, view in enumerate(views):
        K = view.K
        if problem.focal_free:
            K = Intrinsics(K.fx * focal, K.fy * focal, K.cx, K.cy, K.width, K.height)
        st = stats[vi]
        view_fits.append(
            ViewFit(
                label=view.label,
                pose=Pose(state.rotations[vi], state.translations[vi]),
                K=K,
                rms_px=st["rms_px"],
                rms_normalized=st["rms_normalized"],
                inlier_fraction=st["inliers"],
                used_landmarks=int(st["used"]),
            )
        )
    return PhotoFit(
        betas=np.concatenate([state.betas, np.zeros(model.n_shape - nb)]),
        psi_fitted=np.concatenate([state.psi, np.zeros(model.n_expr - ne)]),
        jaw_fitted=state.jaw,
        views=view_fits,
        vertices=model.shaped(state.betas),
        iterations=iterations,
        focal_scale=focal,
        history=history,
    )
