"""Rotation helpers (axis-angle / Rodrigues), vectorised and deterministic."""

from __future__ import annotations

import numpy as np

from face_engine.types import F64


def skew(v: F64) -> F64:
    """Skew-symmetric cross-product matrices for (..., 3) vectors."""
    v = np.asarray(v, dtype=np.float64)
    out = np.zeros((*v.shape[:-1], 3, 3), dtype=np.float64)
    out[..., 0, 1] = -v[..., 2]
    out[..., 0, 2] = v[..., 1]
    out[..., 1, 0] = v[..., 2]
    out[..., 1, 2] = -v[..., 0]
    out[..., 2, 0] = -v[..., 1]
    out[..., 2, 1] = v[..., 0]
    return out


def rodrigues(axis_angle: F64) -> F64:
    """Rotation matrices from (..., 3) axis-angle vectors (radians)."""
    aa = np.asarray(axis_angle, dtype=np.float64)
    theta = np.linalg.norm(aa, axis=-1, keepdims=True)
    small = theta[..., 0] < 1e-12
    safe = np.where(theta < 1e-12, 1.0, theta)
    k = aa / safe
    K = skew(k)
    s = np.sin(theta)[..., None]
    c = np.cos(theta)[..., None]
    eye = np.broadcast_to(np.eye(3), K.shape)
    R = eye + s * K + (1.0 - c) * (K @ K)
    if np.any(small):
        # First-order expansion keeps derivatives smooth near zero.
        R_small = eye + skew(aa)
        R = np.where(small[..., None, None], R_small, R)
    return np.asarray(R, dtype=np.float64)


def matrix_to_axis_angle(R: F64) -> F64:
    """Inverse of `rodrigues` for a single 3x3 rotation."""
    R = np.asarray(R, dtype=np.float64)
    cos_theta = np.clip((np.trace(R) - 1.0) / 2.0, -1.0, 1.0)
    theta = float(np.arccos(cos_theta))
    if theta < 1e-9:
        return np.array([R[2, 1] - R[1, 2], R[0, 2] - R[2, 0], R[1, 0] - R[0, 1]]) * 0.5
    if np.pi - theta < 1e-6:
        # Near 180 degrees: take the axis from the symmetric part.
        M = (R + np.eye(3)) / 2.0
        axis = np.sqrt(np.clip(np.diag(M), 0.0, None))
        i = int(np.argmax(axis))
        axis = M[:, i] / np.sqrt(M[i, i])
        return np.asarray(axis * theta, dtype=np.float64)
    axis = np.array([R[2, 1] - R[1, 2], R[0, 2] - R[2, 0], R[1, 0] - R[0, 1]]) / (2.0 * np.sin(theta))
    return np.asarray(axis * theta, dtype=np.float64)


def euler_yxz_degrees(R: F64) -> tuple[float, float, float]:
    """Head-pose angles (yaw about +Y, pitch about +X, roll about +Z) in degrees for R = Ry @ Rx @ Rz."""
    R = np.asarray(R, dtype=np.float64)
    pitch = float(np.degrees(np.arcsin(np.clip(-R[1, 2], -1.0, 1.0))))
    yaw = float(np.degrees(np.arctan2(R[0, 2], R[2, 2])))
    roll = float(np.degrees(np.arctan2(R[1, 0], R[1, 1])))
    return yaw, pitch, roll


def rotation_from_euler_yxz_degrees(yaw: float, pitch: float, roll: float) -> F64:
    y, p, r = np.radians([yaw, pitch, roll])
    Ry = np.array([[np.cos(y), 0, np.sin(y)], [0, 1, 0], [-np.sin(y), 0, np.cos(y)]])
    Rx = np.array([[1, 0, 0], [0, np.cos(p), -np.sin(p)], [0, np.sin(p), np.cos(p)]])
    Rz = np.array([[np.cos(r), -np.sin(r), 0], [np.sin(r), np.cos(r), 0], [0, 0, 1]])
    return np.asarray(Ry @ Rx @ Rz, dtype=np.float64)


def kabsch(
    source: F64, target: F64, weights: F64 | None = None, *, scale: bool = False
) -> tuple[F64, F64, float]:
    """Best similarity (R, t, s) with target ≈ s * R @ source + t (weighted Umeyama)."""
    src = np.asarray(source, dtype=np.float64)
    dst = np.asarray(target, dtype=np.float64)
    w = np.ones(len(src)) if weights is None else np.asarray(weights, dtype=np.float64)
    w = w / w.sum()
    mu_s = (w[:, None] * src).sum(0)
    mu_d = (w[:, None] * dst).sum(0)
    xs = src - mu_s
    xd = dst - mu_d
    cov = (w[:, None] * xd).T @ xs
    U, S, Vt = np.linalg.svd(cov)
    D = np.eye(3)
    if np.linalg.det(U) * np.linalg.det(Vt) < 0:
        D[2, 2] = -1.0
    R = U @ D @ Vt
    s = 1.0
    if scale:
        var_s = float((w * (xs**2).sum(1)).sum())
        s = float(np.trace(np.diag(S) @ D) / max(var_s, 1e-18))
    t = mu_d - s * R @ mu_s
    return np.asarray(R, dtype=np.float64), np.asarray(t, dtype=np.float64), s
