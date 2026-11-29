"""Facial measurements on the reconstructed neutral head (model space: y up, z out of the face, metres).

All values are reported in millimetres or degrees. Landmarks are the MediaPipe points embedded on the model
surface (see `landmarks.canonical.NAMED`); profile measurements use the mesh's midsagittal section.

Definitions
- Facial thirds: vertical distances trichion-glabella, glabella-subnasale, subnasale-menton. The trichion is
  the hairline detected in the frontal image (`measure.hairline`); when it is not visible, the top forehead
  landmark is used and `upperBoundary` says "forehead_landmark".
- Bizygomatic width: zygion right-left; bigonial width: gonion right-left (3D distances).
- Eyebrow height: brow apex above the mid-point of the same eye's canthi; difference = left - right.
- Upper:lower lip ratio: vermilion heights labrale superius-stomion and stomion-labrale inferius.
- Nasolabial angle: angle at subnasale between the columella tangent and the upper-lip tangent, measured on
  the midsagittal profile; only reported when the profile was observed.
- Symmetry: the midsagittal plane is fitted to mirror-vertex pairs; each face vertex is reflected and compared
  with its mirror partner. Index = 100 * (1 - mean asymmetry / mean distance to the plane), globally and per region.
"""

from __future__ import annotations

import math

import numpy as np

from face_engine.landmarks.canonical import NAMED, REGIONS
from face_engine.measure.hairline import SurfacePoint
from face_engine.morphable.assets import ModelAssets
from face_engine.types import F64, Arr

MM = 1000.0


def _r(x: float, nd: int = 2) -> float:
    return round(float(x), nd)


def trichion_point(assets: ModelAssets, vertices: F64, trichion: SurfacePoint | None) -> F64 | None:
    if trichion is None:
        return None
    tri = assets.model.faces[trichion.face_index]
    return np.asarray((vertices[tri] * trichion.bary[:, None]).sum(axis=0), dtype=np.float64)


def named_landmarks(
    assets: ModelAssets, vertices: F64, *, trichion: SurfacePoint | None = None
) -> dict[str, list[float]]:
    lm = assets.landmarks(vertices)
    out = {name: [_r(c, 6) for c in lm[idx]] for name, idx in sorted(NAMED.items())}
    tp = trichion_point(assets, vertices, trichion)
    if tp is not None:
        out["trichion"] = [_r(c, 6) for c in tp]
    return out


def midsagittal_profile(vertices: F64, faces: Arr, plane_n: F64, plane_d: float) -> F64:
    """Points where mesh edges cross the plane n.x = d (the profile curve), unordered."""
    s = vertices @ plane_n - plane_d
    pts: list[F64] = []
    for a, b in ((0, 1), (1, 2), (2, 0)):
        ia, ib = faces[:, a], faces[:, b]
        sa, sb = s[ia], s[ib]
        cross = (sa * sb) < 0
        t = sa[cross] / (sa[cross] - sb[cross])
        pts.append(vertices[ia[cross]] + t[:, None] * (vertices[ib[cross]] - vertices[ia[cross]]))
    return np.concatenate(pts) if pts else np.zeros((0, 3))


def symmetry_plane(assets: ModelAssets, vertices: F64) -> tuple[F64, float]:
    face = assets.face_mask
    i = np.nonzero(face)[0]
    j = assets.symmetric_vertex[i]
    diff = vertices[i] - vertices[j]
    lateral = np.linalg.norm(diff, axis=1) > 0.004  # pairs that are not on the midline
    d = diff[lateral]
    # Orient all differences consistently with +x before the principal direction.
    d = d * np.sign(d[:, 0:1] + 1e-12)
    _, _, vt = np.linalg.svd(d - 0.0, full_matrices=False)
    n = vt[0] * np.sign(vt[0][0])
    mid = (vertices[i] + vertices[j]) / 2.0
    offset = float(np.median(mid @ n))
    return np.asarray(n, dtype=np.float64), offset


def _angle_deg(u: F64, v: F64) -> float:
    c = float(u @ v / (np.linalg.norm(u) * np.linalg.norm(v)))
    return math.degrees(math.acos(max(-1.0, min(1.0, c))))


def nasolabial_angle(assets: ModelAssets, vertices: F64, n: F64, d: float) -> float | None:
    lm = assets.landmarks(vertices)
    sn = lm[NAMED["subnasale"]]
    prn = lm[NAMED["pronasale"]]
    ls = lm[NAMED["labrale_superius"]]
    prof = midsagittal_profile(vertices, assets.model.faces[assets.skin_face_ids], n, d)
    if len(prof) < 10:
        return None
    up = np.array([0.0, 1.0, 0.0])
    rel = prof - sn
    h = rel @ up
    dist = np.linalg.norm(rel, axis=1)
    # Columella: profile points just above subnasale towards the nose tip, in front of subnasale.
    toward_tip = rel @ (prn - sn) > 0
    col = (dist > 0.0025) & (dist < 0.009) & (h > 0) & (h < max(float((prn - sn) @ up), 0.004)) & toward_tip
    lip = (dist > 0.002) & (dist < 0.012) & (h < 0) & (h > (ls - sn) @ up - 0.002)
    if col.sum() < 2 or lip.sum() < 2:
        return None

    def direction(points: F64) -> F64:
        c = points.mean(axis=0)
        _, _, vt = np.linalg.svd(points - c)
        dvec = vt[0]
        if dvec @ (c - sn) < 0:
            dvec = -dvec
        return np.asarray(dvec)

    return _angle_deg(direction(prof[col]), direction(prof[lip]))


def measure(
    assets: ModelAssets, vertices: F64, *, profile_visible: bool, trichion: SurfacePoint | None = None
) -> dict[str, object]:
    lm = assets.landmarks(vertices)
    tp = trichion_point(assets, vertices, trichion)

    def p(name: str) -> F64:
        return np.asarray(lm[NAMED[name]])

    y = np.array([0.0, 1.0, 0.0])
    top = tp if tp is not None else p("trichion_estimated")
    upper = float((top - p("glabella")) @ y) * MM
    middle = float((p("glabella") - p("subnasale")) @ y) * MM
    lower = float((p("subnasale") - p("menton")) @ y) * MM
    total = upper + middle + lower

    def brow_height(side: str) -> float:
        apex = p(f"brow_apex_{side}")
        eye = (p(f"exocanthion_{side}") + p(f"endocanthion_{side}")) / 2.0
        return float((apex - eye) @ y) * MM

    h_right = brow_height("right")
    h_left = brow_height("left")
    upper_lip = abs(float((p("labrale_superius") - p("stomion_superius")) @ y)) * MM
    lower_lip = abs(float((p("stomion_inferius") - p("labrale_inferius")) @ y)) * MM

    n, d = symmetry_plane(assets, vertices)
    face = assets.face_mask
    i = np.nonzero(face)[0]
    j = assets.symmetric_vertex[i]
    s = vertices[i] @ n - d
    reflected = vertices[i] - 2.0 * s[:, None] * n
    asym = np.linalg.norm(reflected - vertices[j], axis=1) * MM
    lateral = np.abs(s) * MM
    per_vertex = np.full(assets.model.n_vertices, np.nan)
    per_vertex[i] = asym
    regions: dict[str, dict[str, float]] = {}
    for k, name in enumerate(REGIONS):
        sel = assets.vertex_region[i] == k
        if sel.any():
            regions[name] = {
                "meanAsymmetryMm": _r(asym[sel].mean()),
                "maxAsymmetryMm": _r(asym[sel].max()),
                "symmetryIndex": _r(100.0 * (1.0 - asym[sel].mean() / max(lateral.mean(), 1e-9)), 1),
            }
    angle = nasolabial_angle(assets, vertices, n, d) if profile_visible else None
    return {
        "unit": "mm",
        "facialThirds": {
            "upperMm": _r(upper),
            "middleMm": _r(middle),
            "lowerMm": _r(lower),
            "upperPercent": _r(100.0 * upper / total, 1),
            "middlePercent": _r(100.0 * middle / total, 1),
            "lowerPercent": _r(100.0 * lower / total, 1),
            "upperBoundary": "hairline_detected" if tp is not None else "forehead_landmark",
        },
        "bizygomaticWidthMm": _r(float(np.linalg.norm(p("zygion_right") - p("zygion_left"))) * MM),
        "bigonialWidthMm": _r(float(np.linalg.norm(p("gonion_right") - p("gonion_left"))) * MM),
        "eyebrowHeight": {
            "rightMm": _r(h_right),
            "leftMm": _r(h_left),
            "differenceMm": _r(h_left - h_right),
            "higherSide": "left" if h_left > h_right else "right",
        },
        "lipRatio": {
            "upperMm": _r(upper_lip),
            "lowerMm": _r(lower_lip),
            "lowerPerUpper": _r(lower_lip / max(upper_lip, 1e-6)),
            "reference": "1:1.6",
        },
        "nasolabialAngleDeg": None if angle is None else _r(angle, 1),
        "nasolabialAngleAvailable": angle is not None,
        "symmetry": {
            "index": _r(100.0 * (1.0 - asym.mean() / max(lateral.mean(), 1e-9)), 1),
            "meanAsymmetryMm": _r(asym.mean()),
            "plane": {"normal": [_r(c, 6) for c in n], "offsetM": _r(d, 6)},
            "regions": regions,
        },
        "_perVertexAsymmetryMm": per_vertex,
    }
