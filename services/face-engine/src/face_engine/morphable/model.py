"""The morphable head model abstraction (FLAME structure) and linear blend skinning.

Both the licensed FLAME 2023 Open model and the synthetic development model are instances of
`MorphableModel`; every pipeline stage works on this structure only.
"""

from __future__ import annotations

import hashlib
from dataclasses import dataclass, field

import numpy as np

from face_engine.geometry.rotation import rodrigues
from face_engine.types import F64, I32

# FLAME joint order.
JOINT_ROOT = 0
JOINT_NECK = 1
JOINT_JAW = 2
JOINT_EYE_LEFT = 3
JOINT_EYE_RIGHT = 4
N_JOINTS = 5


@dataclass(frozen=True)
class UVLayout:
    """Texture coordinates with their own index buffer (OBJ convention: v points up)."""

    coords: F64
    """(T, 2) in [0, 1]."""
    faces: I32
    """(F, 3) indices into `coords`, parallel to the mesh faces."""
    name: str
    """Identifier of the layout, e.g. "flame2023_open" or "af-cylindrical-v1"."""


@dataclass(frozen=True, eq=False)
class MorphableModel:
    name: str
    """"flame2023_open" or "synthetic"."""
    sha256: str
    """Digest identifying the exact model data (file hash for FLAME)."""
    licence: str
    attribution: str
    v_template: F64
    faces: I32
    shapedirs: F64
    """(V, 3, S) identity basis; coefficients are unit-variance."""
    exprdirs: F64
    """(V, 3, E) expression basis."""
    posedirs: F64
    """(9 * (J - 1), V * 3) pose-corrective basis."""
    j_regressor: F64
    """(J, V) joint regressor."""
    parents: I32
    """(J,) parent joint index, -1 for the root; topologically ordered."""
    lbs_weights: F64
    """(V, J) skinning weights."""
    uv: UVLayout
    _cache: dict[str, object] = field(default_factory=dict, repr=False, compare=False)

    @property
    def n_vertices(self) -> int:
        return int(self.v_template.shape[0])

    @property
    def n_shape(self) -> int:
        return int(self.shapedirs.shape[2])

    @property
    def n_expr(self) -> int:
        return int(self.exprdirs.shape[2])

    @property
    def eyeball_mask(self) -> np.ndarray:
        """Vertices driven by the eye joints (the eyeballs)."""
        w = self.lbs_weights
        return np.asarray((w[:, JOINT_EYE_LEFT] + w[:, JOINT_EYE_RIGHT]) > 0.5)

    def validate(self) -> None:
        V = self.n_vertices
        if self.v_template.shape != (V, 3):
            raise ValueError("v_template must be (V, 3)")
        if self.faces.ndim != 2 or self.faces.shape[1] != 3 or self.faces.max() >= V or self.faces.min() < 0:
            raise ValueError("faces must be (F, 3) indices into the vertices")
        if self.shapedirs.shape[:2] != (V, 3) or self.exprdirs.shape[:2] != (V, 3):
            raise ValueError("shapedirs and exprdirs must be (V, 3, K)")
        J = len(self.parents)
        if J != N_JOINTS:
            raise ValueError(f"expected {N_JOINTS} joints (FLAME structure), got {J}")
        if self.j_regressor.shape != (J, V):
            raise ValueError("j_regressor must be (J, V)")
        if self.lbs_weights.shape != (V, J):
            raise ValueError("lbs_weights must be (V, J)")
        if self.posedirs.shape != (9 * (J - 1), V * 3):
            raise ValueError("posedirs must be (9 * (J - 1), V * 3)")
        if self.parents[0] != -1 or any(self.parents[i] >= i for i in range(1, J)):
            raise ValueError("joint parents must be topologically ordered with the root first")
        if self.uv.faces.shape != self.faces.shape:
            raise ValueError("uv faces must parallel the mesh faces")
        if not np.all(np.isfinite(self.v_template)):
            raise ValueError("model contains non-finite values")

    def shaped(self, betas: F64, psi: F64 | None = None) -> F64:
        """Vertices for identity `betas` and expression `psi` in the neutral (zero) pose."""
        b = np.asarray(betas, dtype=np.float64)
        v = self.v_template + self.shapedirs[:, :, : len(b)] @ b
        if psi is not None and len(psi):
            p = np.asarray(psi, dtype=np.float64)
            v = v + self.exprdirs[:, :, : len(p)] @ p
        return np.asarray(v, dtype=np.float64)

    def joints(self, v_shaped: F64) -> F64:
        return np.asarray(self.j_regressor @ v_shaped, dtype=np.float64)

    def skinning_transforms(self, v_shaped: F64, pose: F64) -> tuple[F64, F64]:
        """Per-joint relative transforms A (J, 4, 4) and the posed joint locations (J, 3)."""
        J = self.joints(v_shaped)
        R = rodrigues(np.asarray(pose, dtype=np.float64).reshape(-1, 3))
        rel = J.copy()
        rel[1:] -= J[self.parents[1:]]
        local = np.zeros((len(J), 4, 4))
        local[:, :3, :3] = R
        local[:, :3, 3] = rel
        local[:, 3, 3] = 1.0
        world = np.zeros_like(local)
        world[0] = local[0]
        for i in range(1, len(J)):
            world[i] = world[self.parents[i]] @ local[i]
        posed_joints = world[:, :3, 3].copy()
        A = world.copy()
        A[:, :3, 3] -= np.einsum("jab,jb->ja", world[:, :3, :3], J)
        return A, posed_joints

    def lbs(self, betas: F64, psi: F64 | None, pose: F64) -> F64:
        """Full FLAME forward pass: shape + expression + pose correctives + skinning.

        `pose` is (J, 3) axis-angle: root, neck, jaw, left eye, right eye.
        """
        v_shaped = self.shaped(betas, psi)
        pose = np.asarray(pose, dtype=np.float64).reshape(-1, 3)
        R = rodrigues(pose)
        pose_feature = (R[1:] - np.eye(3)).reshape(-1)
        v_posed = v_shaped + (pose_feature @ self.posedirs).reshape(-1, 3)
        A, _ = self.skinning_transforms(v_shaped, pose)
        T = np.einsum("vj,jab->vab", self.lbs_weights, A)
        v = np.einsum("vab,vb->va", T[:, :3, :3], v_posed) + T[:, :3, 3]
        return np.asarray(v, dtype=np.float64)


def array_digest(*arrays: np.ndarray) -> str:
    h = hashlib.sha256()
    for a in arrays:
        c = np.ascontiguousarray(a)
        h.update(str(c.dtype).encode())
        h.update(str(c.shape).encode())
        h.update(c.tobytes())
    return h.hexdigest()
