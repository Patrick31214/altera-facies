"""Facial regions per model vertex (`regions.json` + `regions.u8` in every result).

The web app uses them for per-region volume change between sessions (Beauty Evolution) and region heat maps; the
ids are shared with the web and iOS clients.

Derivation (deterministic, once per model, cached with the model assets):

1. Every skin vertex of the template gets coordinates in the frame of the Apache-2.0 MediaPipe canonical face
   (centimetres; y up, z out of the face, +x the subject's left). Inside the face area the coordinates come from the
   registered canonical mesh itself (closest triangle and barycentrics, so they follow the non-rigid registration
   exactly); elsewhere from the inverse of the similarity between the canonical face and its registration.
2. Fixed rules on those coordinates assign one region: facial rules inside the face area (anchored on canonical
   landmark positions: canthi, brows, alae, lip contours, the face oval), head-wide rules outside it (temples and
   jawline in front of the ears, submental area and neck below the mandible line, scalp and ears elsewhere).
3. Two passes of a majority filter over the one-ring neighbourhood remove isolated vertices at rule boundaries.

Eyeball vertices get 255 ("none"). "Left" and "right" are the subject's own sides.
"""

from __future__ import annotations

from typing import Final

import numpy as np
import scipy.sparse as sp

from face_engine.geometry.mesh import MeshQuery, barycentric_interpolate, edges
from face_engine.geometry.rotation import kabsch
from face_engine.landmarks.canonical import canonical_face
from face_engine.landmarks.embedding import LandmarkEmbedding
from face_engine.morphable.model import MorphableModel
from face_engine.types import F64, U8, Arr

FACE_REGIONS: Final = (
    "forehead",
    "glabella",
    "temple_left",
    "temple_right",
    "brow_left",
    "brow_right",
    "periorbital_left",
    "periorbital_right",
    "nose",
    "cheek_left",
    "cheek_right",
    "nasolabial_left",
    "nasolabial_right",
    "upper_lip",
    "lower_lip",
    "perioral",
    "chin",
    "jawline_left",
    "jawline_right",
    "submental",
    "neck",
    "scalp_ears",
)
NO_REGION: Final = 255
REGIONS_VERSION: Final = 1
SMOOTHING_PASSES: Final = 2

# Lower face oval of the canonical face (|x|, y in cm), from the menton (152) to the side of the face (356):
# the mandible line used to separate the face from the submental area and the neck.
_OVAL_AX: Final = (0.0, 1.29, 2.31, 3.21, 4.07, 5.09, 5.94, 6.72, 7.27, 7.54, 7.74)
_OVAL_Y: Final = (-9.40, -9.30, -8.97, -8.53, -7.99, -7.18, -6.22, -4.79, -2.89, -1.05, 2.36)
# Nasolabial fold line (|x|, y in cm): from beside the ala to beside the mouth corner.
_NASOLABIAL_A: Final = (1.75, -1.30)
_NASOLABIAL_B: Final = (3.40, -4.90)


def _idx(name: str) -> int:
    return FACE_REGIONS.index(name)


def _sided(x: F64, left: str, right: str) -> Arr:
    return np.where(x >= 0.0, _idx(left), _idx(right))


def _nasolabial_band(ax: F64, y: F64) -> Arr:
    a = np.asarray(_NASOLABIAL_A)
    b = np.asarray(_NASOLABIAL_B)
    d = b - a
    length = float(np.linalg.norm(d))
    u = d / length
    rel = np.stack([ax - a[0], y - a[1]], axis=1)
    along = rel @ u
    # Positive = lateral of the fold line (towards the cheek).
    lateral = -(rel[:, 0] * u[1] - rel[:, 1] * u[0])
    return np.asarray((along >= 0.0) & (along <= length) & (lateral >= -0.35) & (lateral <= 0.9) & (y < -0.9))


def classify_canonical(coords_cm: F64, in_face: Arr) -> Arr:
    """Region index per point from canonical-frame coordinates (cm); `in_face` selects the facial rules."""
    x, y, z = coords_cm[:, 0], coords_cm[:, 1], coords_cm[:, 2]
    ax = np.abs(x)
    jaw_y = np.interp(ax, _OVAL_AX, _OVAL_Y)
    out = np.full(len(coords_cm), _idx("scalp_ears"), dtype=np.int64)

    # Head-wide rules (outside the face area); later rules take precedence.
    head: list[tuple[Arr, Arr]] = [
        ((y > 6.0) & (y < 10.0) & (z > 0.5) & (ax < 5.5), np.full(len(x), _idx("forehead"))),
        ((ax > 5.0) & (y > 1.2) & (y < 7.5) & (z > -3.2), _sided(x, "temple_left", "temple_right")),
        (
            (ax > 3.4) & (y < 1.2) & (y >= jaw_y - 0.3) & (z > -3.5),
            _sided(x, "jawline_left", "jawline_right"),
        ),
        ((y < jaw_y - 0.3) & (y < -1.0) & (ax < 6.8), np.full(len(x), _idx("neck"))),
        (
            (y < jaw_y - 0.3) & (y < -1.0) & (ax < 5.5) & (z > -1.5) & (y > -12.5),
            np.full(len(x), _idx("submental")),
        ),
        ((z < -4.0) & (y < -6.5), np.full(len(x), _idx("neck"))),
    ]
    outside = ~in_face
    for mask, value in head:
        sel = outside & mask
        out[sel] = value[sel]

    # Facial rules (inside the face area), from general to specific.
    mouth_y = -4.27 - 0.03 * ax
    eye_core = ((ax - 3.15) / 2.0) ** 2 + ((y - 2.6) / 1.05) ** 2 <= 1.0
    face: list[tuple[Arr, Arr]] = [
        (np.ones(len(x), dtype=bool), _sided(x, "cheek_left", "cheek_right")),
        (((ax > 3.6) & (y < -3.9)) | ((ax > 3.1) & (y < -6.0)), _sided(x, "jawline_left", "jawline_right")),
        (y > 5.9, np.full(len(x), _idx("forehead"))),
        ((ax > 5.8) & (y > 2.3) & (y < 7.0), _sided(x, "temple_left", "temple_right")),
        ((ax < 3.3) & (y < -5.85 + 0.2 * ax), np.full(len(x), _idx("chin"))),
        ((x / 4.0) ** 2 + ((y + 4.4) / 2.3) ** 2 <= 1.0, np.full(len(x), _idx("perioral"))),
        (_nasolabial_band(ax, y), _sided(x, "nasolabial_left", "nasolabial_right")),
        (
            (y < -2.05) & (y > mouth_y) & (ax < 1.95 + 0.3 * (-2.05 - y)),
            np.full(len(x), _idx("upper_lip")),
        ),
        ((y <= mouth_y) & (y > -5.95 + 0.25 * ax) & (ax < 2.6), np.full(len(x), _idx("lower_lip"))),
        (
            ((ax - 3.15) / 2.75) ** 2 + ((y - 2.45) / 1.65) ** 2 <= 1.0,
            _sided(x, "periorbital_left", "periorbital_right"),
        ),
        ((y >= 3.75) & (y <= 5.9) & (ax >= 1.25) & (ax <= 6.1), _sided(x, "brow_left", "brow_right")),
        ((ax < 1.25) & (y > 3.5) & (y < 6.0), np.full(len(x), _idx("glabella"))),
        (
            (y >= -2.3) & (y <= 3.5) & (ax <= 0.75 + np.clip(3.4 - y, 0.0, None) * 0.25) & ~eye_core,
            np.full(len(x), _idx("nose")),
        ),
    ]
    for mask, value in face:
        sel = in_face & mask
        out[sel] = value[sel]
    return out


def canonical_frame_coordinates(model: MorphableModel, embedding: LandmarkEmbedding, face_mask: Arr) -> F64:
    """(V, 3) coordinates of every template vertex in the canonical face frame, in centimetres."""
    canon = canonical_face()
    registered = embedding.registered_canonical
    R, t, s = kabsch(canon.vertices, registered, scale=True)
    coords = ((model.v_template - t) @ R) / s
    ids = np.nonzero(face_mask)[0]
    if len(ids):
        cp = MeshQuery(registered, canon.faces).closest(model.v_template[ids])
        coords[ids] = barycentric_interpolate(canon.vertices, canon.faces, cp.face_index, cp.bary)
    return np.asarray(coords * 100.0, dtype=np.float64)


def _majority_filter(labels: Arr, n_vertices: int, faces: Arr, valid: Arr, passes: int) -> Arr:
    e = edges(faces)
    A = sp.csr_matrix(
        (np.ones(len(e) * 2), (np.r_[e[:, 0], e[:, 1]], np.r_[e[:, 1], e[:, 0]])), (n_vertices,) * 2
    )
    A = (A + sp.eye(n_vertices, format="csr")).tocsr()
    n_labels = len(FACE_REGIONS)
    cur = labels.copy()
    for _ in range(passes):
        known = valid & (cur >= 0)
        onehot = sp.csr_matrix(
            (np.ones(int(known.sum())), (np.nonzero(known)[0], cur[known])), shape=(n_vertices, n_labels)
        )
        counts = np.asarray((A @ onehot).todense(), dtype=np.float64)
        # Ties keep the vertex's own label (+0.5), otherwise the lowest region index wins (argmax is stable).
        counts[np.nonzero(known)[0], cur[known]] += 0.5
        best = np.argmax(counts, axis=1)
        cur = np.where(valid, best, cur)
    return cur


def build_vertex_regions(model: MorphableModel, embedding: LandmarkEmbedding, face_mask: Arr) -> U8:
    """(V,) uint8 region index per model vertex (255 = none, the eyeballs)."""
    skin = ~model.eyeball_mask
    coords = canonical_frame_coordinates(model, embedding, face_mask)
    labels = np.full(model.n_vertices, -1, dtype=np.int64)
    labels[skin] = classify_canonical(coords[skin], face_mask[skin])
    labels = _majority_filter(labels, model.n_vertices, model.faces, skin, SMOOTHING_PASSES)
    out = np.where(skin, labels, NO_REGION).astype(np.uint8)
    return np.asarray(out, dtype=np.uint8)
