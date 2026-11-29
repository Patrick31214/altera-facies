"""Hole filling and multi-band blending for texture atlases."""

from __future__ import annotations

import cv2
import numpy as np

from face_engine.types import F32, Arr


def push_pull(image: Arr, mask: Arr, *, coarse: int = 4) -> F32:
    """Fill pixels where `mask` is False by pyramid push-pull interpolation of the known pixels.

    Known pixels are kept exactly. Works for (H, W) and (H, W, C) float images; deterministic. The pyramid
    starts at 1/`coarse` resolution (hole fills are smooth by nature), which keeps large atlases fast.
    """
    img = np.asarray(image, dtype=np.float32)
    m = np.asarray(mask, dtype=np.float32)
    if img.ndim == 2:
        return push_pull(img[..., None], mask, coarse=coarse)[..., 0]
    if m.sum() == 0:
        return np.zeros_like(img)
    h0, w0 = m.shape
    if coarse > 1 and min(h0, w0) >= 64 * coarse:
        ch, cw = h0 // coarse, w0 // coarse
        cm = cv2.resize(m, (cw, ch), interpolation=cv2.INTER_AREA)
        cc = cv2.resize(img * m[..., None], (cw, ch), interpolation=cv2.INTER_AREA).reshape(ch, cw, -1)
        low = push_pull(cc / np.maximum(cm[..., None], 1e-12), cm > 0, coarse=1)
        up = cv2.resize(low, (w0, h0), interpolation=cv2.INTER_LINEAR).reshape(h0, w0, -1)
        return np.asarray(np.where(m[..., None] > 0.5, img, up), dtype=np.float32)
    levels: list[tuple[F32, F32]] = []
    cur_c: F32 = np.asarray(img * m[..., None], dtype=np.float32)
    cur_w: F32 = m.copy()
    while min(cur_w.shape) > 1:
        levels.append((cur_c, cur_w))
        ch, cw = cur_w.shape
        nh, nw = max(ch // 2, 1), max(cw // 2, 1)
        cur_c = np.asarray(cv2.resize(cur_c, (nw, nh), interpolation=cv2.INTER_AREA), dtype=np.float32)
        cur_c = cur_c.reshape(nh, nw, -1)
        cur_w = np.asarray(cv2.resize(cur_w, (nw, nh), interpolation=cv2.INTER_AREA), dtype=np.float32)
    # Coarsest: normalise.
    filled = cur_c / np.maximum(cur_w[..., None], 1e-12)
    for c, wl in reversed(levels):
        h, wd = wl.shape
        w = wl
        up = cv2.resize(filled, (wd, h), interpolation=cv2.INTER_LINEAR).reshape(h, wd, -1)
        known = c / np.maximum(w[..., None], 1e-12)
        alpha = np.clip(w, 0.0, 1.0)[..., None]
        filled = alpha * known + (1.0 - alpha) * up
    out = np.where(m[..., None] > 0.5, img, filled)
    return np.asarray(out, dtype=np.float32)


def _gaussian_pyramid(img: F32, levels: int) -> list[F32]:
    pyr = [img]
    for _ in range(levels - 1):
        pyr.append(np.asarray(cv2.pyrDown(pyr[-1]), dtype=np.float32))
    return pyr


def _laplacian_pyramid(img: F32, levels: int) -> list[F32]:
    g = _gaussian_pyramid(img, levels)
    lap: list[F32] = []
    for i in range(levels - 1):
        up = cv2.pyrUp(g[i + 1], dstsize=(g[i].shape[1], g[i].shape[0]))
        lap.append(g[i] - up)
    lap.append(g[-1])
    return lap


def multiband_blend(colours: list[F32], weights: list[F32], levels: int = 6) -> tuple[F32, F32]:
    """Burt-Adelson multi-band blending of images with soft weights. Returns (image, total weight).

    Colours must already be defined everywhere (fill holes first) so low frequencies never bleed black.
    """
    total = np.sum(weights, axis=0)
    norm = [w / np.maximum(total, 1e-12) for w in weights]
    zero = total <= 1e-12
    out_pyr: list[F32] | None = None
    for c, w_norm in zip(colours, norm, strict=True):
        w = np.where(zero, 1.0 / len(weights), w_norm)
        lap = _laplacian_pyramid(c.astype(np.float32), levels)
        gw = _gaussian_pyramid(w.astype(np.float32), levels)
        contrib = [lap_i * gw_i[..., None] for lap_i, gw_i in zip(lap, gw, strict=True)]
        out_pyr = contrib if out_pyr is None else [a + b for a, b in zip(out_pyr, contrib, strict=True)]
    assert out_pyr is not None
    img = out_pyr[-1]
    for lvl in reversed(out_pyr[:-1]):
        img = cv2.pyrUp(img, dstsize=(lvl.shape[1], lvl.shape[0])) + lvl
    return np.asarray(img, dtype=np.float32), np.asarray(total, dtype=np.float32)
