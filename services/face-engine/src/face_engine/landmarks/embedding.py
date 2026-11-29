"""Automatic embedding of the MediaPipe face-mesh landmarks on a morphable model's surface.

No third-party landmark embedding is used (the published FLAME/MediaPipe embeddings come from
non-commercial projects). Instead the Apache-2.0 MediaPipe canonical face is registered to the model template:

1. similarity ICP (trimmed) from a nose-tip initialisation;
2. non-rigid ICP with a Laplacian-regularised displacement field on the canonical mesh;
3. each registered landmark is projected to the closest point of the template skin (eyeballs excluded),
   giving a (triangle, barycentric) embedding valid for every shape of the model.

The registered canonical mesh also defines the face region and the per-vertex facial regions.
"""

from __future__ import annotations

import logging
from dataclasses import dataclass

import numpy as np
import scipy.sparse as sp
from scipy.sparse.linalg import spsolve

from face_engine.geometry.mesh import MeshQuery, barycentric_interpolate, uniform_laplacian
from face_engine.geometry.rotation import kabsch
from face_engine.landmarks.canonical import canonical_face
from face_engine.morphable.model import MorphableModel
from face_engine.types import F64, I32, I64

log = logging.getLogger(__name__)


@dataclass(frozen=True)
class LandmarkEmbedding:
    face_index: I64
    """(468,) triangle of the model for each MediaPipe landmark."""
    bary: F64
    """(468, 3) barycentric coordinates."""
    registered_canonical: F64
    """(468, 3) canonical face registered onto the template (model space)."""
    rigid_rms_mm: float
    final_rms_mm: float
    scale: float

    def evaluate(self, vertices: F64, faces: I32) -> F64:
        return barycentric_interpolate(vertices, faces, self.face_index, self.bary)


def skin_faces(model: MorphableModel) -> I64:
    """Indices of triangles that belong to the skin (not the eyeballs)."""
    eye = model.eyeball_mask
    return np.asarray(np.nonzero(~eye[model.faces].any(axis=1))[0], dtype=np.int64)


def build_landmark_embedding(model: MorphableModel) -> LandmarkEmbedding:
    canon = canonical_face()
    src = canon.vertices.copy()
    tri_ids = skin_faces(model)
    query = MeshQuery(model.v_template, model.faces[tri_ids])

    # 1) Initialise by matching the most anterior points (the nose tip on both).
    skin_v = model.v_template[~model.eyeball_mask]
    t0 = skin_v[int(np.argmax(skin_v[:, 2]))] - src[int(np.argmax(src[:, 2]))]
    R = np.eye(3)
    t = t0
    s = 1.0
    for _ in range(40):
        cur = s * src @ R.T + t
        cp = query.closest(cur)
        keep = cp.distance <= np.quantile(cp.distance, 0.8)
        R, t, s = kabsch(src[keep], cp.points[keep], scale=True)
    cur = s * src @ R.T + t
    rigid_rms = float(np.sqrt((query.closest(cur).distance ** 2).mean()) * 1000.0)

    # 2) Non-rigid ICP: displacement D on the canonical mesh, smoothness weight decreasing.
    L = uniform_laplacian(len(src), canon.faces)
    LtL = (L.T @ L).tocsc()
    D = np.zeros_like(cur)
    for alpha in (40.0, 20.0, 10.0, 5.0, 2.5, 1.5):
        cp = query.closest(cur + D)
        resid = cp.distance
        sigma = max(float(np.median(resid)) * 3.0, 5e-4)
        w = 1.0 / (1.0 + (resid / sigma) ** 2)
        A = (sp.diags(w) + alpha * LtL).tocsc()
        for k in range(3):
            rhs = w * (cp.points[:, k] - cur[:, k])
            D[:, k] = spsolve(A, rhs)
    registered = cur + D
    final = query.closest(registered)
    final_rms = float(np.sqrt((final.distance**2).mean()) * 1000.0)
    log.info(
        "landmark embedding built",
        extra={"model": model.name, "rigid_rms_mm": rigid_rms, "final_rms_mm": final_rms, "scale": s},
    )
    return LandmarkEmbedding(
        face_index=tri_ids[final.face_index],
        bary=final.bary,
        registered_canonical=final.points,
        rigid_rms_mm=rigid_rms,
        final_rms_mm=final_rms,
        scale=s,
    )
