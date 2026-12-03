"""Warp anatomy layers authored on the model template onto a patient's head (same topology).

Each layer point x gets two candidate positions:

* surface-anchored embedding: x is expressed relative to its closest template skin point s (triangle and
  barycentrics), with a signed normal offset h and a small tangential residual. On the patient, s moves with the
  same triangle; the offset follows the patient's normal and is scaled by the head's overall size
  sqrt(skin area patient / skin area template), so depths scale with the head while a face that is only taller
  or wider in one place keeps its tissue thickness;
* smooth deformation: a thin-plate-spline displacement field fitted to the skin vertices' displacements
  (farthest-point control points; the affine part is reproduced exactly).

They are blended with a smoothstep of the depth: structures within 6 mm of the skin follow the skin exactly, deep
structures (beyond 16 mm) follow the smooth volumetric field and never fold, with a smooth transition between.
Points that would cross the patient's skin are pushed back below it (inside/outside from angle-weighted
pseudo-normals, correct at creases). Anchors are warped the same way and also report their surface point and depth.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any

import numpy as np
from scipy.interpolate import RBFInterpolator

from face_engine.anatomy.pack import AnatomyPack
from face_engine.export.gltf import NamedMesh, build_layer_glb
from face_engine.geometry.mesh import (
    MeshQuery,
    SignedDistance,
    barycentric_interpolate,
    face_areas,
    farthest_point_sampling,
    vertex_normals,
)
from face_engine.morphable.assets import ModelAssets
from face_engine.pipeline.dumps import dumps
from face_engine.types import F64, I64

SURFACE_DEPTH_M = 0.006
DEEP_DEPTH_M = 0.016
N_CONTROL = 700
MIN_INSIDE_DEPTH_M = 0.0003

# Anatomy legend (docs/brief/design.md), linear-ish RGBA for the glTF material.
LAYER_COLOURS: dict[str, str] = {
    "arteries": "#E0414C",
    "veins": "#3F6FF0",
    "nerves": "#E8B730",
    "muscles": "#C65A5C",
    "fat": "#EFB25E",
    "smas_ligaments": "#C9C0EA",
    "bone": "#E9DFCD",
    "risk_zones": "#D9444E",
}


def layer_rgba(hex_colour: str, alpha: float) -> tuple[float, float, float, float]:
    """glTF base colour factor (linear RGB) of a legend colour."""
    h = hex_colour.lstrip("#")
    r, g, b = (int(h[i : i + 2], 16) / 255.0 for i in (0, 2, 4))

    # glTF base colour factors are linear.
    def lin(c: float) -> float:
        return c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4

    return (round(lin(r), 5), round(lin(g), 5), round(lin(b), 5), alpha)


@dataclass(frozen=True)
class Embedding:
    face_index: I64
    bary: F64
    offset: F64
    """Signed normal offset h (negative below the skin)."""
    residual: F64
    """Tangential residual (3D) at the template."""


def embed(assets: ModelAssets, points: F64, source: F64 | None = None) -> Embedding:
    """Embed points on the template skin, or on `source` (any surface with the model topology)."""
    model = assets.model
    tri_ids = assets.skin_face_ids
    if source is None:
        query = _template_query(assets)
        normals = _template_normals(assets)
    else:
        query = MeshQuery(source, model.faces[tri_ids])
        normals = vertex_normals(source, model.faces)
    cp = query.closest(points)
    f = tri_ids[cp.face_index]
    n = barycentric_interpolate(normals, model.faces, f, cp.bary)
    n /= np.maximum(np.linalg.norm(n, axis=1, keepdims=True), 1e-12)
    d = points - cp.points
    h = (d * n).sum(axis=1)
    resid = d - h[:, None] * n
    return Embedding(f, cp.bary, h, resid)


def _template_query(assets: ModelAssets) -> MeshQuery:
    key = "anatomy_template_query"
    cache = assets.model._cache
    q = cache.get(key)
    if not isinstance(q, MeshQuery):
        q = MeshQuery(assets.model.v_template, assets.model.faces[assets.skin_face_ids])
        cache[key] = q
    return q


def _template_normals(assets: ModelAssets) -> F64:
    key = "anatomy_template_normals"
    cache = assets.model._cache
    n = cache.get(key)
    if not isinstance(n, np.ndarray):
        n = vertex_normals(assets.model.v_template, assets.model.faces)
        cache[key] = n
    return n


class LayerWarp:
    """Deformation from the template (or another `source` surface with the model topology) to one patient head.

    The anatomy converter uses a `source`: the template fitted to a vendor's skin, so vendor structures are carried
    onto the template exactly as packs are carried onto patients.
    """

    def __init__(
        self, assets: ModelAssets, patient_vertices: F64, source_vertices: F64 | None = None
    ) -> None:
        model = assets.model
        self.assets = assets
        self.source = None if source_vertices is None else np.asarray(source_vertices, dtype=np.float64)
        src = model.v_template if self.source is None else self.source
        self.patient = np.asarray(patient_vertices, dtype=np.float64)
        self.normals = vertex_normals(self.patient, model.faces)
        # Overall head scale from the skin area (uniform scaling is reproduced exactly).
        skin_faces = model.faces[assets.skin_face_ids]
        scale = float(np.sqrt(face_areas(self.patient, skin_faces).sum() / face_areas(src, skin_faces).sum()))
        self.stretch = np.full(model.n_vertices, scale)
        skin_ids = np.nonzero(~model.eyeball_mask)[0]
        ctrl = skin_ids[farthest_point_sampling(src[skin_ids], min(N_CONTROL, len(skin_ids)))]
        self.rbf = RBFInterpolator(
            src[ctrl],
            self.patient[ctrl] - src[ctrl],
            kernel="thin_plate_spline",
            degree=1,
            smoothing=1e-9,
        )
        self.patient_query = MeshQuery(self.patient, model.faces[assets.skin_face_ids])
        self.patient_sdf = SignedDistance(self.patient, model.faces[assets.skin_face_ids])

    def apply(self, points: F64, emb: Embedding | None = None, stats: dict[str, Any] | None = None) -> F64:
        """Warped points; `stats["pushedInside"]` (count) and `stats["pushedInsideMask"]` mark the points that had to
        be moved back below the skin."""
        model = self.assets.model
        pts = np.asarray(points, dtype=np.float64)
        e = emb or embed(self.assets, pts, self.source)
        s = barycentric_interpolate(self.patient, model.faces, e.face_index, e.bary)
        n = barycentric_interpolate(self.normals, model.faces, e.face_index, e.bary)
        n /= np.maximum(np.linalg.norm(n, axis=1, keepdims=True), 1e-12)
        k = barycentric_interpolate(self.stretch[:, None], model.faces, e.face_index, e.bary)[:, 0]
        surf = s + (k * e.offset)[:, None] * n + k[:, None] * e.residual
        smooth = pts + self.rbf(pts)
        # Smoothstep blend: exact surface anchoring up to SURFACE_DEPTH_M, volumetric field beyond DEEP_DEPTH_M.
        x = np.clip((np.abs(e.offset) - SURFACE_DEPTH_M) / (DEEP_DEPTH_M - SURFACE_DEPTH_M), 0.0, 1.0)
        w = (1.0 - x * x * (3.0 - 2.0 * x))[:, None]
        out = w * surf + (1.0 - w) * smooth
        # Keep structures that were below the template skin below the patient's skin (a few passes, because
        # moving a point back under one part of a concave surface can bring it near another part).
        before = out.copy()
        for _ in range(3):
            out = self._keep_inside(out, e, k)
        if stats is not None:
            moved = np.any(out != before, axis=1)
            stats["pushedInside"] = int(moved.sum())
            stats["pushedInsideMask"] = moved
        return np.asarray(out, dtype=np.float64)

    def _keep_inside(self, out: F64, e: Embedding, k: F64) -> F64:
        model = self.assets.model
        inside = e.offset < -MIN_INSIDE_DEPTH_M
        if inside.any():
            signed, cp = self.patient_sdf(out[inside])
            crossed = signed > -MIN_INSIDE_DEPTH_M
            if crossed.any():
                idx = np.nonzero(inside)[0][crossed]
                f = self.assets.skin_face_ids[cp.face_index[crossed]]
                nn = barycentric_interpolate(self.normals, model.faces, f, cp.bary[crossed])
                nn /= np.maximum(np.linalg.norm(nn, axis=1, keepdims=True), 1e-12)
                depth = np.maximum(np.abs(e.offset[idx]) * k[idx], MIN_INSIDE_DEPTH_M)
                out[idx] = cp.points[crossed] - nn * depth[:, None]
        return out


def warp_pack(assets: ModelAssets, pack: AnatomyPack, patient_vertices: F64) -> dict[str, bytes]:
    """Warped layer files: `<layer>.glb` for every installed layer and `anchors.json`."""
    warp = LayerWarp(assets, patient_vertices)
    cache_key = "embeddings"
    cached = pack._cache.get(cache_key)
    if isinstance(cached, tuple) and cached[0] == assets.model.sha256:
        embeddings: dict[str, Embedding] = cached[1]
    else:
        embeddings = {}
        for layer_id, structures in pack.layers.items():
            for s in structures:
                embeddings[f"{layer_id}/{s.id}"] = embed(assets, s.vertices)
        if pack.anchors:
            embeddings["__anchors__"] = embed(assets, np.stack([a.position for a in pack.anchors]))
        pack._cache[cache_key] = (assets.model.sha256, embeddings)
    out: dict[str, bytes] = {}
    attribution = pack.licence.get("attribution", "")
    copyright_text = f"Anatomy pack {pack.pack_id} {pack.pack_version} by {pack.vendor}: {attribution}"
    for layer_id in sorted(pack.layers):
        meshes = []
        for s in pack.layers[layer_id]:
            e = embeddings[f"{layer_id}/{s.id}"]
            meshes.append(
                NamedMesh(
                    name=s.id,
                    positions=warp.apply(s.vertices, e),
                    faces=s.faces,
                    extras={
                        "label": s.labels,
                        "estimated": True,
                        "labelKey": "label.anatomy_estimated",
                        **s.extras,
                    },
                )
            )
        alpha = 0.55 if layer_id in ("risk_zones", "fat", "smas_ligaments") else 1.0
        out[f"{layer_id}.glb"] = build_layer_glb(
            meshes,
            color_rgba=layer_rgba(LAYER_COLOURS[layer_id], alpha),
            extras={"layer": layer_id, "estimated": True, "labelKey": "label.anatomy_estimated"},
            copyright_text=copyright_text,
            layer_name=layer_id,
        )
    if pack.anchors:
        e = embeddings["__anchors__"]
        warped = warp.apply(np.stack([a.position for a in pack.anchors]), e)
        cp = warp.patient_query.closest(warped)
        anchors: list[dict[str, Any]] = []
        for a, p, s, dist in zip(pack.anchors, warped, cp.points, cp.distance, strict=True):
            anchors.append(
                {
                    "id": a.id,
                    "layer": a.layer,
                    "structure": a.structure,
                    "label": a.labels,
                    "technique": a.technique,
                    "riskLevel": a.risk_level,
                    "position": [round(float(c), 6) for c in p],
                    "surfacePoint": [round(float(c), 6) for c in s],
                    "depthMm": round(float(dist) * 1000.0, 2),
                }
            )
        out["anchors.json"] = dumps(
            {"estimated": True, "labelKey": "label.anatomy_estimated", "anchors": anchors}
        )
    return out
