"""MediaPipe face-mesh topology and semantics (Apache-2.0 canonical face model shipped in `data/`).

Indices follow the MediaPipe 468-point face mesh (plus 10 iris points when refined). "Left" and "right" always
mean the *subject's* left and right; in model space the subject's left is +x.
"""

from __future__ import annotations

from dataclasses import dataclass
from functools import lru_cache
from importlib import resources
from typing import Final

import numpy as np

from face_engine.types import F64, I32

N_MESH: Final = 468
N_WITH_IRIS: Final = 478

FACE_OVAL: Final = (
    10, 338, 297, 332, 284, 251, 389, 356, 454, 323, 361, 288, 397, 365, 379, 378, 400, 377,
    152, 148, 176, 149, 150, 136, 172, 58, 132, 93, 234, 127, 162, 21, 54, 103, 67, 109,
)  # fmt: skip
LIPS_OUTER: Final = (
    61,
    146,
    91,
    181,
    84,
    17,
    314,
    405,
    321,
    375,
    291,
    409,
    270,
    269,
    267,
    0,
    37,
    39,
    40,
    185,
)
LIPS_INNER: Final = (
    78,
    95,
    88,
    178,
    87,
    14,
    317,
    402,
    318,
    324,
    308,
    415,
    310,
    311,
    312,
    13,
    82,
    81,
    80,
    191,
)
EYE_RIGHT: Final = (33, 7, 163, 144, 145, 153, 154, 155, 133, 173, 157, 158, 159, 160, 161, 246)
EYE_LEFT: Final = (263, 249, 390, 373, 374, 380, 381, 382, 362, 398, 384, 385, 386, 387, 388, 466)
BROW_RIGHT: Final = (46, 53, 52, 65, 55, 70, 63, 105, 66, 107)
BROW_LEFT: Final = (276, 283, 282, 295, 285, 300, 293, 334, 296, 336)
IRIS_RIGHT: Final = (468, 469, 470, 471, 472)  # centre first
IRIS_LEFT: Final = (473, 474, 475, 476, 477)

# Named anatomical points (approximations on the MediaPipe mesh; documented in the README).
NAMED: Final[dict[str, int]] = {
    "trichion_estimated": 10,
    "glabella": 9,
    "nasion": 168,
    "pronasale": 4,
    "subnasale": 2,
    "columella": 94,
    "labrale_superius": 0,
    "stomion_superius": 13,
    "stomion_inferius": 14,
    "labrale_inferius": 17,
    "menton": 152,
    "cheilion_right": 61,
    "cheilion_left": 291,
    "exocanthion_right": 33,
    "endocanthion_right": 133,
    "exocanthion_left": 263,
    "endocanthion_left": 362,
    "palpebrale_superius_right": 159,
    "palpebrale_inferius_right": 145,
    "palpebrale_superius_left": 386,
    "palpebrale_inferius_left": 374,
    "brow_apex_right": 105,
    "brow_apex_left": 334,
    "brow_inner_right": 107,
    "brow_inner_left": 336,
    "alare_right": 98,
    "alare_left": 327,
    "zygion_right": 234,
    "zygion_left": 454,
    "gonion_right": 172,
    "gonion_left": 397,
    "cheek_right": 205,
    "cheek_left": 425,
}

REGIONS: Final = ("forehead", "brows", "eyes", "nose", "cheeks", "lips", "chin", "jaw")


@dataclass(frozen=True)
class CanonicalFace:
    vertices: F64
    """(468, 3) in metres, model orientation (y up, z out of the face, +x subject's left)."""
    faces: I32
    regions: I32
    """(468,) index into REGIONS."""
    uv: F64
    """(468, 2) texture coordinates of every vertex (OBJ convention, v up): the `mediapipe_face_v1` UV layout
    used by the live MediaPipe face mesh in the web AR mirror."""


def _parse_obj(text: str) -> tuple[F64, I32, F64]:
    verts: list[list[float]] = []
    tex: list[list[float]] = []
    faces: list[list[int]] = []
    vertex_uv: dict[int, int] = {}
    for line in text.splitlines():
        parts = line.split()
        if not parts:
            continue
        if parts[0] == "v":
            verts.append([float(x) for x in parts[1:4]])
        elif parts[0] == "vt":
            tex.append([float(x) for x in parts[1:3]])
        elif parts[0] == "f":
            corners = [p.split("/") for p in parts[1:4]]
            faces.append([int(c[0]) - 1 for c in corners])
            for c in corners:
                vi, ti = int(c[0]) - 1, int(c[1]) - 1
                if vertex_uv.setdefault(vi, ti) != ti:
                    raise RuntimeError("canonical face model: a vertex has two texture coordinates")
    uv = np.asarray([tex[vertex_uv[i]] for i in range(len(verts))], dtype=np.float64)
    return np.asarray(verts, dtype=np.float64), np.asarray(faces, dtype=np.int32), uv


def _region_rules(v_cm: F64) -> I32:
    x, y = v_cm[:, 0], v_cm[:, 1]
    ax = np.abs(x)
    region = np.full(len(v_cm), REGIONS.index("cheeks"), dtype=np.int32)
    eye = ((ax - 3.15) / 2.0) ** 2 + ((y - 2.6) / 1.05) ** 2 <= 1.0
    brows = (y >= 3.65) & (y <= 6.2) & (ax >= 0.9) & (ax <= 6.3)
    forehead = (y > 6.2) | ((y > 3.9) & (ax < 0.9))
    nose_half_width = 0.75 + np.clip(3.4 - y, 0.0, None) * 0.25
    nose = (y >= -2.3) & (y <= 3.9) & (ax <= nose_half_width) & ~eye
    lips = ((x / 3.0) ** 2 + ((y + 4.35) / 1.45) ** 2) <= 1.0
    chin = (y < -5.5) & (ax < 3.3)
    jaw = (y < -2.6) & (ax >= 3.3) & ~lips
    for name, mask in (
        ("jaw", jaw),
        ("chin", chin),
        ("forehead", forehead),
        ("brows", brows),
        ("nose", nose),
        ("eyes", eye),
        ("lips", lips),
    ):
        region[mask] = REGIONS.index(name)
    return region


@lru_cache(maxsize=1)
def canonical_face() -> CanonicalFace:
    text = (
        resources.files("face_engine.data").joinpath("mediapipe_canonical_face_model.obj").read_text("utf-8")
    )
    v_cm, faces, uv = _parse_obj(text)
    if v_cm.shape != (N_MESH, 3) or uv.shape != (N_MESH, 2):
        raise RuntimeError("unexpected MediaPipe canonical face model")
    return CanonicalFace(v_cm * 0.01, faces, _region_rules(v_cm), uv)


def mirror_index() -> I32:
    """MediaPipe landmark index of each landmark's mirror image (left <-> right)."""
    v = canonical_face().vertices
    mirrored = v * np.array([-1.0, 1.0, 1.0])
    d = np.linalg.norm(mirrored[:, None, :] - v[None, :, :], axis=2)
    return np.asarray(np.argmin(d, axis=1), dtype=np.int32)
