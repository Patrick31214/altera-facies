"""Register the morphable model to a fused TrueDepth surface, keeping the fixed model topology.

1. Rigid initialisation: ICP of the template face region to the ARKit face geometry (or the fused surface).
2. Shape fit: Gauss-Newton on robust point-to-plane distances to the fused surface (identity, a small
   expression residual and the rigid pose), optionally with 2D landmarks from the frontal colour frame.
3. Non-rigid refinement: per-vertex offsets with Laplacian smoothness, data only in the scanned face region,
   so the result is the model topology following the measured skin, and plain model elsewhere.
4. Detail: a displacement map along the surface normal, from the zero crossing of the TSDF, plus a matching
   tangent-space normal map.
"""

from __future__ import annotations

from dataclasses import dataclass

import cv2
import numpy as np
import scipy.sparse as sp
from scipy.sparse.linalg import spsolve
from scipy.spatial import cKDTree

from face_engine.geometry.mesh import MeshQuery, barycentric_interpolate, uniform_laplacian, vertex_normals
from face_engine.geometry.rotation import matrix_to_axis_angle, rodrigues, skew
from face_engine.landmarks import canonical as mp
from face_engine.morphable.assets import ModelAssets
from face_engine.scan.tsdf import TSDFVolume
from face_engine.texture.fill import push_pull
from face_engine.types import F64, I32, U8, Arr

DATA_SIGMA_M = 0.001
CAUCHY_M = 0.002
MAX_CORRESPONDENCE_M = 0.012
MAX_NORMAL_ANGLE_COS = 0.5
N_SHAPE_SCAN = 100
N_EXPR_SCAN = 20
EXPR_PRIOR = 3.0
DISPLACEMENT_RANGE_M = 0.004
ROTATION_PRIOR_RAD = 0.14
COARSE_ITERATIONS = 8
LANDMARK_FINE_SCALE = 4.0
FREE_RING = 6


def _inner_landmark_mask() -> F64:
    m = np.zeros(mp.N_MESH)
    ids = list(mp.EYE_LEFT + mp.EYE_RIGHT + mp.BROW_LEFT + mp.BROW_RIGHT + mp.LIPS_OUTER + mp.LIPS_INNER)
    ids += [1, 2, 4, 5, 6, 19, 94, 98, 327, 168, 195, 197]
    m[ids] = 1.0
    return m


INNER_LANDMARKS = _inner_landmark_mask()
POINT_TO_POINT_SHARE = 0.1
DISPLACEMENT_LIMIT_M = 0.003


@dataclass(frozen=True)
class Landmark2D:
    """2D landmarks in a colour frame whose camera is known in fusion space."""

    points: F64
    """(468, 2) pixels."""
    fx: float
    fy: float
    cx: float
    cy: float
    to_camera_cv: F64
    """4x4 fusion space -> OpenCV camera."""
    normalizer: float


@dataclass(frozen=True)
class Landmark3D:
    """3D landmark targets in the surface's space (asset conversion: lifted from renders or given by hand)."""

    points: F64
    """(468, 3) target positions; rows with weight 0 are ignored."""
    weights: F64
    """(468,) per-landmark weight in [0, 1]."""
    sigma_m: float = 0.003
    """Landmark noise scale in the coarse stage; the fine stage uses LANDMARK_FINE_SCALE times it."""


@dataclass(frozen=True)
class Registration:
    G: F64
    """4x4 model space -> fusion (face-anchor) space."""
    betas: F64
    offsets: F64
    """(V, 3) model-space offsets on top of the shaped template (expression residual folded in)."""
    vertices: F64
    """Final model-space vertices (template + shape + offsets)."""
    rigid_rms_mm: float
    fit_rms_mm: float
    final_rms_mm: float
    data_vertices: int


def rigid_init(assets: ModelAssets, target_points: F64) -> F64:
    """Initial model -> face-anchor transform.

    ARKit's face anchor is oriented like the model (y up, z out of the face), so the rotation starts at identity
    and only a robust translation is estimated (trimmed ICP over translation, which cannot drift into a wrong
    rotation on a smooth head). Rotation is refined later together with the shape, under a prior.
    """
    model = assets.model
    src = model.v_template[assets.face_mask]
    tree = cKDTree(target_points)
    t = target_points.mean(axis=0) - src.mean(axis=0)
    for it in range(30):
        d, j = tree.query(src + t)
        keep = d <= np.quantile(d, 0.6 if it < 10 else 0.8)
        t = t + (target_points[j[keep]] - (src[keep] + t)).mean(axis=0)
    G = np.eye(4)
    G[:3, 3] = t
    return G


def _surface_normals(query: MeshQuery, normals: F64, face_index: Arr, bary: F64) -> F64:
    n = barycentric_interpolate(normals, query.faces, face_index, bary)
    return np.asarray(n / np.maximum(np.linalg.norm(n, axis=1, keepdims=True), 1e-12))


def fit_to_surface(
    assets: ModelAssets,
    surface_vertices: F64,
    surface_faces: I32,
    G0: F64,
    landmarks: Landmark2D | None,
    iterations: int = 30,
    beta0: F64 | None = None,
    *,
    data_mask: Arr | None = None,
    landmarks3d: Landmark3D | None = None,
) -> tuple[F64, F64, F64, F64, float]:
    """Returns (G, betas, psi, data mask, rms_mm).

    `data_mask` selects the model vertices with surface data (default: the face region, as for TrueDepth);
    `landmarks3d` adds 3D landmark targets (strong in the coarse stage, weak afterwards).
    """
    model = assets.model
    nb = min(N_SHAPE_SCAN, model.n_shape)
    ne = min(N_EXPR_SCAN, model.n_expr)
    ids = np.nonzero(assets.face_mask if data_mask is None else data_mask)[0]
    S = model.shapedirs[ids][:, :, :nb]
    E = model.exprdirs[ids][:, :, :ne]
    T0 = model.v_template[ids]
    query = MeshQuery(surface_vertices, surface_faces)
    s_normals = vertex_normals(surface_vertices, surface_faces)
    model_normals_t = vertex_normals(model.v_template, model.faces)[ids]
    R = G0[:3, :3].copy()
    t = G0[:3, 3].copy()
    beta = np.zeros(nb) if beta0 is None else np.asarray(beta0[:nb], dtype=np.float64).copy()
    psi = np.zeros(ne)
    n_params = nb + ne + 6
    rms = float("nan")
    emb = assets.embedding
    lm_tri = model.faces[emb.face_index]
    for it in range(iterations):
        X = T0 + S @ beta + E @ psi
        V = X @ R.T + t
        cp = query.closest(V)
        n = _surface_normals(query, s_normals, cp.face_index, cp.bary)
        mn = model_normals_t @ R.T
        agree = (mn * n).sum(axis=1) > MAX_NORMAL_ANGLE_COS
        limit = MAX_CORRESPONDENCE_M * (2.0 if it < 4 else 1.0)
        valid = agree & (cp.distance < limit)
        diff = V - cp.points
        r_pl = (diff * n).sum(axis=1)
        coarse = it < COARSE_ITERATIONS
        robust = 1.0 / (1.0 + (r_pl / (CAUCHY_M * (3.0 if coarse else 1.0))) ** 2)
        w = np.sqrt(robust * valid) / DATA_SIGMA_M
        rms = float(np.sqrt((r_pl[valid] ** 2).mean()) * 1000.0) if valid.any() else float("nan")
        J = np.zeros((len(ids), n_params))
        nR = n @ R  # n^T R
        J[:, :nb] = np.einsum("ic,icb->ib", nR, S)
        J[:, nb : nb + ne] = np.einsum("ic,icb->ib", nR, E)
        RX = X @ R.T
        J[:, nb + ne : nb + ne + 3] = np.einsum("ic,icd->id", n, -skew(RX))
        J[:, nb + ne + 3 :] = n
        rows_r = [r_pl * w]
        rows_J = [J * w[:, None]]
        if landmarks is not None:
            Xl = barycentric_interpolate(
                model.shaped(
                    np.concatenate([beta, np.zeros(model.n_shape - nb)]),
                    np.concatenate([psi, np.zeros(model.n_expr - ne)]),
                ),
                model.faces,
                emb.face_index,
                emb.bary,
            )
            Sl = (model.shapedirs[lm_tri][:, :, :, :nb] * emb.bary[:, :, None, None]).sum(axis=1)
            El = (model.exprdirs[lm_tri][:, :, :, :ne] * emb.bary[:, :, None, None]).sum(axis=1)
            C = landmarks.to_camera_cv
            Pf = Xl @ R.T + t
            Pc = Pf @ C[:3, :3].T + C[:3, 3]
            z = Pc[:, 2]
            u = landmarks.fx * Pc[:, 0] / z + landmarks.cx
            v = landmarks.fy * Pc[:, 1] / z + landmarks.cy
            # Landmarks fix the semantic (tangential) alignment that geometry alone cannot: strong in the coarse
            # stage, then weak so a biased detector can never pull the surface away from the measured depth.
            scale = landmarks.normalizer * (1.0 if coarse else LANDMARK_FINE_SCALE)
            res = np.stack([u - landmarks.points[:, 0], v - landmarks.points[:, 1]], 1) / scale
            norm = np.linalg.norm(res, axis=1)
            rw = np.sqrt(INNER_LANDMARKS / (1.0 + (norm / (10.0 if coarse else 2.0)) ** 2))
            dproj = np.zeros((len(z), 2, 3))
            dproj[:, 0, 0] = landmarks.fx / z
            dproj[:, 0, 2] = -landmarks.fx * Pc[:, 0] / z**2
            dproj[:, 1, 1] = landmarks.fy / z
            dproj[:, 1, 2] = -landmarks.fy * Pc[:, 1] / z**2
            dproj = dproj @ C[:3, :3] / scale  # derivative w.r.t. fusion-space point
            Jl = np.zeros((len(z), 2, n_params))
            Jl[:, :, :nb] = np.einsum("lij,jk,lkn->lin", dproj, R, Sl)
            Jl[:, :, nb : nb + ne] = np.einsum("lij,jk,lkn->lin", dproj, R, El)
            Jl[:, :, nb + ne : nb + ne + 3] = np.einsum("lij,ljk->lik", dproj, -skew(Xl @ R.T))
            Jl[:, :, nb + ne + 3 :] = dproj
            rows_r.append((res * rw[:, None]).reshape(-1))
            rows_J.append((Jl * rw[:, None, None]).reshape(-1, n_params))
        if landmarks3d is not None:
            Xl = barycentric_interpolate(
                model.shaped(
                    np.concatenate([beta, np.zeros(model.n_shape - nb)]),
                    np.concatenate([psi, np.zeros(model.n_expr - ne)]),
                ),
                model.faces,
                emb.face_index,
                emb.bary,
            )
            Sl = (model.shapedirs[lm_tri][:, :, :, :nb] * emb.bary[:, :, None, None]).sum(axis=1)
            El = (model.exprdirs[lm_tri][:, :, :, :ne] * emb.bary[:, :, None, None]).sum(axis=1)
            sigma = landmarks3d.sigma_m * (1.0 if coarse else LANDMARK_FINE_SCALE)
            RXl = Xl @ R.T
            res3 = (RXl + t - landmarks3d.points) / sigma
            norm3 = np.linalg.norm(res3, axis=1)
            w3 = np.sqrt(landmarks3d.weights / (1.0 + (norm3 / (10.0 if coarse else 2.0)) ** 2))
            J3 = np.zeros((len(Xl), 3, n_params))
            J3[:, :, :nb] = np.einsum("ab,ibn->ian", R, Sl) / sigma
            J3[:, :, nb : nb + ne] = np.einsum("ab,ibn->ian", R, El) / sigma
            J3[:, :, nb + ne : nb + ne + 3] = -skew(RXl) / sigma
            J3[:, :, nb + ne + 3 :] = np.eye(3)[None] / sigma
            rows_r.append((res3 * w3[:, None]).reshape(-1))
            rows_J.append((J3 * w3[:, None, None]).reshape(-1, n_params))
        prior_J = np.zeros((nb + ne + 3, n_params))
        prior_J[:nb, :nb] = np.eye(nb)
        prior_J[nb : nb + ne, nb : nb + ne] = np.eye(ne) * EXPR_PRIOR
        # Rotation prior around the face anchor's orientation (left perturbation, small-angle Jacobian).
        rot = matrix_to_axis_angle(R @ G0[:3, :3].T)
        prior_J[nb + ne :, nb + ne : nb + ne + 3] = np.eye(3) / ROTATION_PRIOR_RAD
        rows_r.append(np.concatenate([beta, psi * EXPR_PRIOR, rot / ROTATION_PRIOR_RAD]))
        rows_J.append(prior_J)
        # A small point-to-point share limits tangential sliding on smooth regions.
        pp = (diff * (w * POINT_TO_POINT_SHARE)[:, None]).reshape(-1)
        Jpp = np.zeros((len(ids), 3, n_params))
        Jpp[:, :, :nb] = np.einsum("ab,ibn->ian", R, S)
        Jpp[:, :, nb : nb + ne] = np.einsum("ab,ibn->ian", R, E)
        Jpp[:, :, nb + ne : nb + ne + 3] = -skew(RX)
        Jpp[:, :, nb + ne + 3 :] = np.eye(3)[None]
        rows_r.append(pp)
        rows_J.append((Jpp * (w * POINT_TO_POINT_SHARE)[:, None, None]).reshape(-1, n_params))
        r = np.concatenate(rows_r)
        Jm = np.concatenate(rows_J)
        H = Jm.T @ Jm
        step = np.linalg.solve(H + 1e-6 * np.eye(n_params) + 1e-3 * np.diag(np.diag(H)), -Jm.T @ r)
        beta = beta + step[:nb]
        psi = psi + step[nb : nb + ne]
        R = rodrigues(step[nb + ne : nb + ne + 3]) @ R
        t = t + step[nb + ne + 3 :]
        if np.linalg.norm(step[nb + ne + 3 :]) < 1e-6 and np.abs(step[:nb]).max() < 1e-4:
            break
    G = np.eye(4)
    G[:3, :3] = R
    G[:3, 3] = t
    full_beta = np.concatenate([beta, np.zeros(model.n_shape - nb)])
    full_psi = np.concatenate([psi, np.zeros(model.n_expr - ne)])
    return G, full_beta, full_psi, valid, rms


def _k_ring(n_vertices: int, faces: I32, seed: Arr, k: int) -> Arr:
    L = uniform_laplacian(n_vertices, faces)
    A = (L != 0).astype(np.int8)
    mask = seed.copy()
    for _ in range(k):
        mask = mask | (A @ mask.astype(np.int8) > 0)
    return np.asarray(mask)


def nonrigid_refine(
    assets: ModelAssets,
    base_vertices_model: F64,
    G: F64,
    surface_vertices: F64,
    surface_faces: I32,
    rounds: tuple[float, ...] = (8.0, 3.0, 1.2, 0.6),
    *,
    data_mask: Arr | None = None,
    free_mask: Arr | None = None,
    smooth_weight: F64 | None = None,
) -> tuple[F64, float, int]:
    """Per-vertex offsets (model space) pulling the face region onto the surface. Returns (offsets, rms, n).

    By default only the face region plus a margin of FREE_RING edges is free; the rest of the head keeps the model
    surface (offset 0), which also anchors the smooth fall-off at the margin. Asset conversion passes the whole
    skin as `data_mask` and `free_mask`, and a per-vertex Laplacian weight (`smooth_weight`, larger = stiffer).
    """
    model = assets.model
    Vn = model.n_vertices
    R = G[:3, :3]
    t = G[:3, 3]
    query = MeshQuery(surface_vertices, surface_faces)
    s_normals = vertex_normals(surface_vertices, surface_faces)
    skin = ~model.eyeball_mask
    free = (_k_ring(Vn, model.faces, assets.face_mask, FREE_RING) if free_mask is None else free_mask) & skin
    free_ids = np.nonzero(free)[0]
    local = np.full(Vn, -1, dtype=np.int64)
    local[free_ids] = np.arange(len(free_ids))
    nf = len(free_ids)
    L = uniform_laplacian(Vn, model.faces)
    LtL = (L.T @ L if smooth_weight is None else L.T @ sp.diags(smooth_weight) @ L).tocsr()[free_ids][
        :, free_ids
    ]
    LtL3 = sp.kron(LtL, sp.eye(3), format="csr")
    data_ids = np.nonzero(assets.face_mask if data_mask is None else data_mask)[0]
    D = np.zeros((Vn, 3))  # fusion-space offsets
    base = base_vertices_model @ R.T + t
    rms = float("nan")
    n_used = 0
    for alpha in rounds:
        cur = base + D
        cp = query.closest(cur[data_ids])
        n = _surface_normals(query, s_normals, cp.face_index, cp.bary)
        mn = vertex_normals(cur, model.faces)[data_ids]
        valid = ((mn * n).sum(axis=1) > MAX_NORMAL_ANGLE_COS) & (cp.distance < 0.006)
        resid = ((cur[data_ids] - cp.points) * n).sum(axis=1)
        robust = 1.0 / (1.0 + (resid / CAUCHY_M) ** 2)
        w = robust * valid
        ids = data_ids[valid]
        nv = n[valid]
        wv = w[valid]
        rms = float(np.sqrt((resid[valid] ** 2).mean()) * 1000.0) if valid.any() else float("nan")
        n_used = int(valid.sum())
        mu = 0.1  # small point-to-point share keeps tangential drift in check
        blocks = wv[:, None, None] * (nv[:, :, None] * nv[:, None, :] + mu * np.eye(3)[None])
        li = local[ids]
        rows = (3 * li[:, None, None] + np.arange(3)[None, :, None]).repeat(3, axis=2)
        cols = (3 * li[:, None, None] + np.arange(3)[None, None, :]).repeat(3, axis=1)
        A_data = sp.csr_matrix(
            (blocks.reshape(-1), (rows.reshape(-1), cols.reshape(-1))), shape=(3 * nf, 3 * nf)
        )
        target = cp.points[valid] - base[ids]
        rhs = np.zeros(3 * nf)
        rhs_blocks = np.einsum("iab,ib->ia", blocks, target)
        np.add.at(rhs, (3 * li[:, None] + np.arange(3)[None, :]).reshape(-1), rhs_blocks.reshape(-1))
        A = (A_data + alpha * LtL3 + 1e-6 * sp.eye(3 * nf)).tocsc()
        D[free_ids] = spsolve(A, rhs).reshape(nf, 3)
    # Eyeballs move rigidly with the surrounding skin.
    eye = model.eyeball_mask
    if eye.any():
        skin_ids = np.nonzero(skin)[0]
        tree = cKDTree(model.v_template[skin_ids])
        for comp_mask in (eye & (model.v_template[:, 0] >= 0), eye & (model.v_template[:, 0] < 0)):
            if comp_mask.any():
                c = model.v_template[comp_mask].mean(axis=0)
                _, near = tree.query(c, k=24)
                D[comp_mask] = D[skin_ids[near]].mean(axis=0)
    offsets_model = D @ R  # rotate back: R^T applied to row vectors
    return offsets_model, rms, n_used


def displacement_map(
    assets: ModelAssets,
    vertices_model: F64,
    G: F64,
    volume: TSDFVolume,
    size: int,
) -> tuple[Arr, F64]:
    """Signed displacement along the normal (metres) per texel and a validity mask, at `size`."""
    model = assets.model
    raster = assets.uv_raster(size)
    V = vertices_model @ G[:3, :3].T + G[:3, 3]
    normals = vertex_normals(V, model.faces)
    face_tri = assets.face_mask[model.faces].all(axis=1)
    sel = face_tri[raster.tri[raster.rows, raster.cols]]
    rows, cols = raster.rows[sel], raster.cols[sel]
    W = raster.interp[np.nonzero(sel)[0]]
    P = np.asarray(W @ V)
    N = np.asarray(W @ normals)
    N /= np.maximum(np.linalg.norm(N, axis=1, keepdims=True), 1e-12)
    # Coarse scan along the normal (1 mm steps) for the zero crossing nearest to the surface, then one secant
    # refinement inside the bracketing interval.
    steps = np.linspace(-DISPLACEMENT_RANGE_M, DISPLACEMENT_RANGE_M, 9)
    vals = np.empty((len(steps), len(P)))
    wts = np.empty((len(steps), len(P)))
    for k, s in enumerate(steps):
        vals[k], wts[k] = volume.sample(P + s * N)
    lo = np.full(len(P), np.nan)
    hi = np.full(len(P), np.nan)
    best = np.full(len(P), np.inf)
    for k in range(len(steps) - 1):
        a, b = vals[k], vals[k + 1]
        cross = (a < 0) & (b >= 0) & (wts[k] > 1.0) & (wts[k + 1] > 1.0)
        mid = 0.5 * (steps[k] + steps[k + 1])
        better = cross & (np.abs(mid) < best)
        lo = np.where(better, steps[k], lo)
        hi = np.where(better, steps[k + 1], hi)
        best = np.where(better, np.abs(mid), best)
    found = np.isfinite(lo)
    h = np.full(len(P), np.nan)
    if found.any():
        f_lo, _ = volume.sample(P[found] + lo[found, None] * N[found])
        f_hi, _ = volume.sample(P[found] + hi[found, None] * N[found])
        frac = np.clip(f_lo / np.where(f_lo - f_hi == 0, 1e-12, f_lo - f_hi), 0.0, 1.0)
        x = lo[found] + frac * (hi[found] - lo[found])
        f_x, _ = volume.sample(P[found] + x[:, None] * N[found])
        # One more secant step on the side that still brackets the root.
        left = f_x < 0
        a_pos = np.where(left, x, lo[found])
        a_val = np.where(left, f_x, f_lo)
        b_pos = np.where(left, hi[found], x)
        b_val = np.where(left, f_hi, f_x)
        frac2 = np.clip(a_val / np.where(a_val - b_val == 0, 1e-12, a_val - b_val), 0.0, 1.0)
        h[found] = a_pos + frac2 * (b_pos - a_pos)
    disp = np.zeros((size, size), dtype=np.float32)
    known = np.zeros((size, size), dtype=bool)
    ok = np.isfinite(h) & (np.abs(h) <= DISPLACEMENT_LIMIT_M)
    disp[rows[ok], cols[ok]] = h[ok].astype(np.float32)
    known[rows[ok], cols[ok]] = True
    filled = push_pull(disp, known, coarse=1)
    dist = cv2.distanceTransform((~known).astype(np.uint8), cv2.DIST_L2, 3)
    fade = np.exp(-dist / max(size / 256.0, 1.0)).astype(np.float32)
    out = np.where(known, filled, filled * fade)
    out = np.where(raster.mask, out, 0.0).astype(np.float32)
    return out, np.asarray(known)


def encode_displacement(disp: Arr) -> tuple[Arr, float, float]:
    """uint16 image with value_m = offset + scale * pixel."""
    off = -DISPLACEMENT_LIMIT_M
    scale = (2 * DISPLACEMENT_LIMIT_M) / 65535.0
    img = np.clip(np.round((disp - off) / scale), 0, 65535).astype(np.uint16)
    return img, off, scale


def normal_map_from_displacement(assets: ModelAssets, vertices_model: F64, disp: Arr, size_out: int) -> U8:
    """Tangent-space normal map (glTF convention: +X along u, +Y along v up) from the displacement field."""
    model = assets.model
    size = disp.shape[0]
    raster = assets.uv_raster(size)
    V = vertices_model
    # World-space length of one texel along u and v, from the mesh's UV parametrisation per triangle.
    uv = model.uv.coords[model.uv.faces] * size
    p = V[model.faces]
    e1, e2 = p[:, 1] - p[:, 0], p[:, 2] - p[:, 0]
    d1, d2 = uv[:, 1] - uv[:, 0], uv[:, 2] - uv[:, 0]
    det = d1[:, 0] * d2[:, 1] - d2[:, 0] * d1[:, 1]
    safe = np.where(np.abs(det) < 1e-12, 1.0, det)
    dpdu = (e1 * d2[:, 1:2] - e2 * d1[:, 1:2]) / safe[:, None]
    dpdv = (e2 * d1[:, 0:1] - e1 * d2[:, 0:1]) / safe[:, None]
    tri = raster.tri
    covered = tri >= 0
    su = np.zeros((size, size))
    sv = np.zeros((size, size))
    su[covered] = np.linalg.norm(dpdu, axis=1)[tri[covered]]
    sv[covered] = np.linalg.norm(dpdv, axis=1)[tri[covered]]
    # Image rows grow downwards while v grows upwards.
    gx = cv2.Sobel(disp.astype(np.float64), cv2.CV_64F, 1, 0, ksize=3) / 8.0
    gy = -cv2.Sobel(disp.astype(np.float64), cv2.CV_64F, 0, 1, ksize=3) / 8.0
    dhdu = np.where(su > 1e-12, gx / np.maximum(su, 1e-12), 0.0)
    dhdv = np.where(sv > 1e-12, gy / np.maximum(sv, 1e-12), 0.0)
    n = np.stack([-dhdu, -dhdv, np.ones_like(dhdu)], axis=-1)
    n /= np.linalg.norm(n, axis=-1, keepdims=True)
    rgb = np.clip((n * 0.5 + 0.5) * 255.0 + 0.5, 0, 255).astype(np.uint8)
    rgb[~covered] = (128, 128, 255)
    if size_out != size:
        rgb = cv2.resize(rgb, (size_out, size_out), interpolation=cv2.INTER_LINEAR)
    return np.asarray(rgb, dtype=np.uint8)
