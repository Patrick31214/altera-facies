"""Data derived once per model and reused by every job: landmark embedding, face regions, symmetry, UV rasters."""

from __future__ import annotations

import threading
from dataclasses import dataclass, field

import numpy as np
import scipy.sparse as sp
from scipy.spatial import cKDTree

from face_engine.geometry.mesh import MeshQuery, barycentric_interpolate
from face_engine.landmarks.canonical import canonical_face
from face_engine.landmarks.embedding import LandmarkEmbedding, build_landmark_embedding, skin_faces
from face_engine.landmarks.regions import build_vertex_regions
from face_engine.morphable.model import MorphableModel
from face_engine.render.raster import rasterize
from face_engine.types import F32, F64, I32, I64, U8, Arr

FACE_REGION_MAX_DISTANCE_M = 0.004


@dataclass(frozen=True)
class UVRaster:
    size: int
    tri: I32
    """(N, N) mesh triangle per texel, -1 outside the layout."""
    bary: F32
    """(N, N, 3) barycentrics."""
    mirror_xy: F32
    """(N, N, 2) texel coordinates (x, y) of the mirror-image point, NaN where undefined."""

    rows: Arr
    """Row index of every covered texel."""
    cols: Arr
    interp: sp.csr_matrix
    """(n_covered, V) barycentric interpolation matrix: texel values = interp @ vertex values."""
    tri_vertices: Arr
    """(n_covered, 3) int64 vertex indices of each covered texel's triangle."""
    bary_covered: F64
    """(n_covered, 3) barycentrics of each covered texel."""

    @property
    def mask(self) -> Arr:
        return np.asarray(self.tri >= 0)

    def surface_points(self, vertices: F64, faces: I32) -> tuple[Arr, F64]:
        """(rows, cols) of covered texels and their 3D positions on a mesh with the model topology."""
        rows, cols = np.nonzero(self.tri >= 0)
        f = self.tri[rows, cols].astype(np.int64)
        b = self.bary[rows, cols].astype(np.float64)
        return np.stack([rows, cols]), barycentric_interpolate(vertices, faces, f, b)


@dataclass
class ModelAssets:
    model: MorphableModel
    embedding: LandmarkEmbedding
    face_mask: Arr
    """(V,) skin vertices inside the MediaPipe face area."""
    vertex_region: I32
    """(V,) index into REGIONS, -1 outside the face."""
    symmetric_vertex: I64
    """(V,) index of the mirror-image vertex."""
    skin_face_ids: I64
    face_regions: U8
    """(V,) index into `landmarks.regions.FACE_REGIONS` (255 = none): the `regions.u8` output."""
    _uv: dict[int, UVRaster] = field(default_factory=dict)
    _lock: threading.Lock = field(default_factory=threading.Lock)

    def landmarks(self, vertices: F64) -> F64:
        return self.embedding.evaluate(vertices, self.model.faces)

    def uv_raster(self, size: int) -> UVRaster:
        with self._lock:
            cached = self._uv.get(size)
            if cached is None:
                cached = _build_uv_raster(self.model, size)
                self._uv[size] = cached
            return cached


def _uv_screen(coords: F64, size: int) -> F64:
    return np.stack([coords[:, 0] * size - 0.5, (1.0 - coords[:, 1]) * size - 0.5, np.ones(len(coords))], 1)


def _build_uv_raster(model: MorphableModel, size: int) -> UVRaster:
    uv = model.uv
    r = rasterize(_uv_screen(uv.coords, size), uv.faces, size, size, perspective=False)
    # Mirror map: per UV corner, the UV of the mirror-image surface point; interpolated inside each triangle.
    T = len(uv.coords)
    corner_vertex = np.zeros(T, dtype=np.int64)
    corner_vertex[uv.faces.reshape(-1)] = model.faces.reshape(-1)
    mirrored = model.v_template[corner_vertex] * np.array([-1.0, 1.0, 1.0])
    q = MeshQuery(model.v_template, model.faces).closest(mirrored)
    tri_uv = uv.coords[uv.faces[q.face_index]]
    mirror_uv = (tri_uv * q.bary[:, :, None]).sum(axis=1)
    mirror_xy = _uv_screen(mirror_uv, size)[:, :2]
    rows, cols = np.nonzero(r.tri >= 0)
    f = r.tri[rows, cols]
    b = r.bary[rows, cols].astype(np.float64)
    corners = mirror_xy[uv.faces[f]]  # (n, 3, 2)
    span = corners[:, :, 0].max(axis=1) - corners[:, :, 0].min(axis=1)
    interp = (corners * b[:, :, None]).sum(axis=1)
    interp[span > size * 0.25] = np.nan
    out = np.full((size, size, 2), np.nan, dtype=np.float32)
    out[rows, cols] = interp.astype(np.float32)
    n = len(rows)
    tri_v = model.faces[f].astype(np.int64)
    W = sp.csr_matrix(
        (b.reshape(-1), (np.repeat(np.arange(n), 3), tri_v.reshape(-1))), shape=(n, model.n_vertices)
    )
    return UVRaster(
        size,
        r.tri,
        r.bary,
        out,
        rows.astype(np.int64),
        cols.astype(np.int64),
        W,
        np.ascontiguousarray(tri_v),
        np.ascontiguousarray(b),
    )


def build_assets(model: MorphableModel) -> ModelAssets:
    embedding = build_landmark_embedding(model)
    canon = canonical_face()
    tri_ids = skin_faces(model)
    skin = ~model.eyeball_mask
    reg_query = MeshQuery(embedding.registered_canonical, canon.faces)
    d = reg_query.closest(model.v_template).distance
    face_mask = (d < FACE_REGION_MAX_DISTANCE_M) & skin
    nearest = cKDTree(embedding.registered_canonical).query(model.v_template)[1]
    region = np.where(face_mask, canon.regions[nearest], -1).astype(np.int32)
    mirrored = model.v_template * np.array([-1.0, 1.0, 1.0])
    sym = np.asarray(cKDTree(model.v_template).query(mirrored)[1], dtype=np.int64)
    return ModelAssets(
        model=model,
        embedding=embedding,
        face_mask=face_mask,
        vertex_region=region,
        symmetric_vertex=sym,
        skin_face_ids=tri_ids,
        face_regions=build_vertex_regions(model, embedding, face_mask),
    )


_ASSETS: dict[str, ModelAssets] = {}
_ASSETS_LOCK = threading.Lock()


def assets_for(model: MorphableModel) -> ModelAssets:
    with _ASSETS_LOCK:
        a = _ASSETS.get(model.sha256)
        if a is None:
            a = build_assets(model)
            _ASSETS[model.sha256] = a
        return a
