"""Shared steps of the asset converters: units, orientation, landmarks on renders, and the model fit.

1. Units: a head is 0.12-0.7 m across; the first of m, cm, mm, in, dm that brings the file's extent into that range
   is used (or the operator's `--scale`).
2. Orientation: the mesh is rendered (the engine's own rasteriser, its texture, a head light) in the 24 axis-aligned
   orientations; MediaPipe runs on each render and the most frontal upright detection wins. The head pose measured
   on that render then refines the orientation and a second frontal render gives the final 2D landmarks.
3. Landmarks are lifted to 3D exactly on the mesh surface through the render's per-pixel triangle and barycentrics.
   Manual correspondences (`--landmarks`) replace steps 2-3 when the automatic detection fails.
4. The model template is aligned to the landmarks (similarity / rigid Kabsch on the inner face landmarks), then the
   identity shape and pose are fitted to the whole head surface (`scan.register.fit_to_surface` with 3D landmarks),
   and per-vertex non-rigid offsets (Laplacian-regularised, stiffer away from the face) follow the measured surface
   (`scan.register.nonrigid_refine`).
"""

from __future__ import annotations

import json
import math
from dataclasses import dataclass
from itertools import permutations, product
from pathlib import Path
from typing import Any, Final

import numpy as np

from face_engine.convert.scene import SceneError, TexturedMesh
from face_engine.fitting.photo_fit import initial_pose
from face_engine.geometry.camera import FRONT_VIEW_ROTATION, Intrinsics, Pose, project
from face_engine.geometry.mesh import MeshQuery, barycentric_interpolate, vertex_normals
from face_engine.geometry.rotation import euler_yxz_degrees, kabsch
from face_engine.geometry.sampling import bilinear
from face_engine.landmarks import canonical as mp
from face_engine.landmarks.detector import DetectedFace
from face_engine.morphable.assets import ModelAssets
from face_engine.render.raster import RasterResult, rasterize
from face_engine.scan.register import (
    INNER_LANDMARKS,
    Landmark3D,
    fit_to_surface,
    nonrigid_refine,
)
from face_engine.types import F64, U8, Arr

UNIT_CANDIDATES: Final = ((1.0, "m"), (0.01, "cm"), (0.001, "mm"), (0.0254, "in"), (0.1, "dm"))
HEAD_EXTENT_M: Final = (0.12, 0.7)
RENDER_SIZE: Final = (960, 1280)
RENDER_FOCAL_35MM: Final = 50.0
MAX_POSE_DEG: Final = 35.0
MIN_LANDMARKS: Final = 6
SMOOTH_FACE: Final = 1.0
SMOOTH_REST: Final = 2.5
"""Laplacian weight of the non-rigid offsets: the rest of the head is stiffer than the face."""
CONTOUR_WEIGHT: Final = 0.3


@dataclass(frozen=True)
class Placement:
    """Input file space -> working space (metres, model orientation: y up, z out of the face)."""

    scale: float
    units: str
    scale_source: str
    rotation: F64
    centre: F64
    """Centre in file units (subtracted before scaling and rotating)."""

    def apply(self, points: F64) -> F64:
        return np.asarray(((points - self.centre) * self.scale) @ self.rotation.T)

    def to_json(self) -> dict[str, Any]:
        return {
            "units": self.units,
            "scale": self.scale,
            "scaleSource": self.scale_source,
            "rotation": [[round(float(x), 6) for x in row] for row in self.rotation],
            "centre": [round(float(x), 6) for x in self.centre],
        }


def detect_scale(positions: F64, override: float | None) -> tuple[float, str, str]:
    """(metres per file unit, unit name, "override" | "auto")."""
    if override is not None:
        if not (override > 0 and math.isfinite(override)):
            raise SceneError("scale_invalid", scale=override)
        return float(override), "custom", "override"
    extent = float((positions.max(axis=0) - positions.min(axis=0)).max())
    for s, name in UNIT_CANDIDATES:
        if HEAD_EXTENT_M[0] <= extent * s <= HEAD_EXTENT_M[1]:
            return s, name, "auto"
    raise SceneError("units_unknown", extent=round(extent, 6))


def axis_rotations() -> list[F64]:
    """The 24 proper rotations that map coordinate axes to coordinate axes (deterministic order)."""
    out: list[F64] = []
    for perm in permutations(range(3)):
        for signs in product((1.0, -1.0), repeat=3):
            R = np.zeros((3, 3))
            for row, (col, sgn) in enumerate(zip(perm, signs, strict=True)):
                R[row, col] = sgn
            if np.linalg.det(R) > 0:
                out.append(R)
    return out


@dataclass(frozen=True)
class Render:
    rgb: U8
    raster: RasterResult
    K: Intrinsics
    pose: Pose


def sample_textures(mesh: TexturedMesh, face: Arr, bary: F64) -> F64:
    """RGB in [0, 1] at surface samples (face index, barycentrics), bilinear in each face's texture."""
    uv = barycentric_interpolate(mesh.uv, mesh.uv_faces, face, bary)
    out = np.full((len(face), 3), 0.75)
    tex_ids = mesh.face_texture[face]
    for k, tex in enumerate(mesh.textures):
        sel = tex_ids == k
        if sel.any():
            h, w = tex.shape[:2]
            u = np.mod(uv[sel, 0], 1.0) if np.any((uv[sel, 0] < 0) | (uv[sel, 0] > 1)) else uv[sel, 0]
            v = np.mod(uv[sel, 1], 1.0) if np.any((uv[sel, 1] < 0) | (uv[sel, 1] > 1)) else uv[sel, 1]
            out[sel] = bilinear(tex, u * w - 0.5, (1.0 - v) * h - 0.5) / 255.0
    return out


def render_front(mesh: TexturedMesh, vertices: F64, size: tuple[int, int] = RENDER_SIZE) -> Render:
    """Textured frontal render (camera on +z looking at -z) framing the whole mesh."""
    w, h = size
    K = Intrinsics.from_focal_35mm(RENDER_FOCAL_35MM, w, h)
    lo, hi = vertices.min(axis=0), vertices.max(axis=0)
    centre = (lo + hi) / 2.0
    half = max((hi[0] - lo[0]) / 2.0 * K.fx / (w / 2.0), (hi[1] - lo[1]) / 2.0 * K.fy / (h / 2.0))
    distance = half * 1.08 + (hi[2] - centre[2])
    cam_centre = centre + np.array([0.0, 0.0, distance])
    R = FRONT_VIEW_ROTATION
    pose = Pose(R, -R @ cam_centre)
    cam = pose.apply(vertices)
    r = rasterize(project(cam, K), mesh.faces.astype(np.int32), h, w)
    rows, cols = np.nonzero(r.tri >= 0)
    f = r.tri[rows, cols].astype(np.int64)
    b = r.bary[rows, cols].astype(np.float64)
    albedo = sample_textures(mesh, f, b)
    n = barycentric_interpolate(vertex_normals(cam, mesh.faces.astype(np.int32)), mesh.faces, f, b)
    n /= np.maximum(np.linalg.norm(n, axis=1, keepdims=True), 1e-12)
    shade = 0.45 + 0.55 * np.abs(n[:, 2])  # head light (two-sided: scans can have inconsistent winding)
    img = np.full((h, w, 3), 128, dtype=np.uint8)
    img[rows, cols] = np.clip(albedo * shade[:, None] * 255.0 + 0.5, 0, 255).astype(np.uint8)
    return Render(img, r, K, pose)


def _head_rotation(face: DetectedFace, render: Render) -> F64:
    """Rotation of the detected head relative to the working frame (identity = frontal, upright)."""
    pose = initial_pose(mp.canonical_face().vertices, face.points[: mp.N_MESH, :2], render.K)
    return np.asarray(FRONT_VIEW_ROTATION.T @ pose.R)


def _surface_points(render: Render, vertices: F64, faces: Arr, pixels: F64) -> tuple[F64, Arr]:
    """3D surface points under sub-pixel positions (bilinear over the covered 2x2 neighbourhood)."""
    h, w = render.raster.tri.shape
    tri = render.raster.tri
    out = np.zeros((len(pixels), 3))
    ok = np.zeros(len(pixels), dtype=bool)
    for i, (x, y) in enumerate(pixels):
        x0, y0 = math.floor(x), math.floor(y)
        acc = np.zeros(3)
        wsum = 0.0
        for dy in (0, 1):
            for dx in (0, 1):
                px, py = x0 + dx, y0 + dy
                if 0 <= px < w and 0 <= py < h and tri[py, px] >= 0:
                    wgt = (1.0 - abs(x - px)) * (1.0 - abs(y - py))
                    f = int(tri[py, px])
                    p = (vertices[faces[f]] * render.raster.bary[py, px][:, None]).sum(axis=0)
                    acc += wgt * p
                    wsum += wgt
        if wsum > 1e-6:
            out[i] = acc / wsum
            ok[i] = True
    return out, ok


@dataclass(frozen=True)
class FaceLandmarks:
    points: F64
    """(468, 3) in the working frame."""
    weights: F64
    source: str
    """"mediapipe" or "manual"."""
    orientation_candidates: int
    detected_pose_deg: tuple[float, float, float] | None


def _score(face: DetectedFace, render: Render) -> float | None:
    R = _head_rotation(face, render)
    yaw, pitch, roll = euler_yxz_degrees(R)
    if max(abs(yaw), abs(pitch), abs(roll)) > MAX_POSE_DEG:
        return None
    x0, y0, x1, y1 = face.bbox()
    return (x1 - x0) * (y1 - y0) / (1.0 + abs(yaw) + abs(pitch) + abs(roll))


def auto_orientation(mesh: TexturedMesh, positions_m: F64, detect: Any) -> tuple[F64, FaceLandmarks]:
    """Rotation file -> working frame and the lifted landmarks (raises no_face_found)."""
    centre = (positions_m.min(axis=0) + positions_m.max(axis=0)) / 2.0
    rel = positions_m - centre
    best: tuple[float, F64] | None = None
    candidates = axis_rotations()
    for R in candidates:
        render = render_front(mesh, rel @ R.T)
        faces = detect(render.rgb)
        if not faces:
            continue
        score = _score(faces[0], render)
        if score is not None and (best is None or score > best[0]):
            best = (score, R)
    if best is None:
        raise SceneError("no_face_found")
    R = best[1]
    for _ in range(2):  # refine with the measured head pose, then detect on the frontal render
        render = render_front(mesh, rel @ R.T)
        faces = detect(render.rgb)
        if not faces:
            raise SceneError("no_face_found")
        R = _head_rotation(faces[0], render).T @ R
    V = rel @ R.T
    render = render_front(mesh, V)
    faces = detect(render.rgb)
    if not faces:
        raise SceneError("no_face_found")
    pts, ok = _surface_points(render, V, mesh.faces, faces[0].points[: mp.N_MESH, :2])
    weights = np.asarray(np.where(INNER_LANDMARKS > 0, 1.0, CONTOUR_WEIGHT) * ok, dtype=np.float64)
    if int((weights * INNER_LANDMARKS > 0).sum()) < 20:
        raise SceneError("no_face_found")
    yaw, pitch, roll = euler_yxz_degrees(_head_rotation(faces[0], render))
    return R, FaceLandmarks(
        pts,
        weights,
        "mediapipe",
        len(candidates),
        (round(yaw, 2), round(pitch, 2), round(roll, 2)),
    )


def read_manual_landmarks(path: Path) -> tuple[list[int], F64]:
    """`{"points": [{"landmark": "<name in landmarks.canonical.NAMED>" | <0-467>, "position": [x, y, z]}]}` in the
    input file's own coordinates and units."""
    try:
        doc = json.loads(path.read_text("utf-8"))
        ids: list[int] = []
        pos: list[list[float]] = []
        for p in doc["points"]:
            lm = p["landmark"]
            idx = mp.NAMED[lm] if isinstance(lm, str) else int(lm)
            if not 0 <= idx < mp.N_MESH:
                raise ValueError(lm)
            xyz = [float(c) for c in p["position"]]
            if len(xyz) != 3 or not all(math.isfinite(c) for c in xyz):
                raise ValueError(p["position"])
            ids.append(idx)
            pos.append(xyz)
    except (OSError, ValueError, KeyError, TypeError) as exc:
        raise SceneError("landmarks_invalid", detail=str(exc)[:120]) from exc
    if len(set(ids)) < MIN_LANDMARKS:
        raise SceneError("landmarks_too_few", minimum=MIN_LANDMARKS)
    return ids, np.asarray(pos, dtype=np.float64)


def manual_orientation(
    assets: ModelAssets, ids: list[int], positions_m: F64, centre: F64
) -> tuple[F64, FaceLandmarks]:
    """Rotation file -> working frame from manual correspondences (similarity to the template landmarks)."""
    template = assets.landmarks(assets.model.v_template)[ids]
    R, _, _ = kabsch(positions_m - centre, template, scale=True)
    pts = np.zeros((mp.N_MESH, 3))
    weights = np.zeros(mp.N_MESH)
    pts[ids] = (positions_m - centre) @ R.T
    weights[ids] = 1.0
    return R, FaceLandmarks(pts, weights, "manual", 0, None)


def place(
    mesh: TexturedMesh,
    assets: ModelAssets,
    detect: Any,
    *,
    scale_override: float | None,
    landmarks_file: Path | None,
) -> tuple[Placement, TexturedMesh, FaceLandmarks]:
    """Units, orientation and landmarks; returns the mesh in the working frame (metres)."""
    scale, units, source = detect_scale(mesh.positions, scale_override)
    positions_m = mesh.positions * scale
    centre_m = (positions_m.min(axis=0) + positions_m.max(axis=0)) / 2.0
    if landmarks_file is not None:
        ids, file_pts = read_manual_landmarks(landmarks_file)
        R, lms = manual_orientation(assets, ids, file_pts * scale, centre_m)
    else:
        R, lms = auto_orientation(mesh, positions_m, detect)
    placement = Placement(scale, units, source, R, centre_m / scale)
    working = TexturedMesh(
        placement.apply(mesh.positions), mesh.faces, mesh.uv, mesh.uv_faces, mesh.face_texture, mesh.textures
    )
    return placement, working, lms


@dataclass(frozen=True)
class HeadFit:
    G: F64
    """4x4 model space -> working space."""
    betas: F64
    offsets: F64
    """(V, 3) model-space offsets on top of the shaped template (expression residual folded in)."""
    vertices: F64
    """Model-space vertices (template + shape + offsets)."""
    similarity_scale: float
    landmark_rms_mm: float
    shape_fit_rms_mm: float
    nonrigid_rms_mm: float
    data_vertices: int


def fit_head(assets: ModelAssets, surface_v: F64, surface_f: Arr, lms: FaceLandmarks) -> HeadFit:
    """Fit the model to a head surface in the working frame (metres, taken as metric). The landmark similarity
    scale is reported (`similarity_scale`); the anatomy converter applies it to the vendor's space first."""
    model = assets.model
    template = assets.landmarks(model.v_template)
    w = lms.weights * np.where(INNER_LANDMARKS > 0, 1.0, CONTOUR_WEIGHT)
    use = w > 0
    if use.sum() < MIN_LANDMARKS:
        raise SceneError("landmarks_too_few", minimum=MIN_LANDMARKS)
    _, _, s = kabsch(lms.points[use], template[use], w[use], scale=True)
    R0, t0, _ = kabsch(template[use], lms.points[use], w[use])
    G0 = np.eye(4)
    G0[:3, :3] = R0
    G0[:3, 3] = t0
    moved = template[use] @ R0.T + t0
    lm_rms = float(np.sqrt(((moved - lms.points[use]) ** 2).sum(axis=1).mean()) * 1000.0)
    skin = ~model.eyeball_mask
    G, betas, psi, _, rms_fit = fit_to_surface(
        assets,
        surface_v,
        np.asarray(surface_f, dtype=np.int32),
        G0,
        None,
        data_mask=skin,
        landmarks3d=Landmark3D(lms.points, w),
    )
    base = model.shaped(betas, psi)
    smooth = np.where(assets.face_mask, SMOOTH_FACE, SMOOTH_REST)
    offsets_d, rms_nr, n_data = nonrigid_refine(
        assets,
        base,
        G,
        surface_v,
        np.asarray(surface_f, dtype=np.int32),
        data_mask=skin,
        free_mask=skin,
        smooth_weight=smooth,
    )
    neutral = model.shaped(betas)
    offsets = (base - neutral) + offsets_d
    return HeadFit(
        G=G,
        betas=betas,
        offsets=offsets,
        vertices=neutral + offsets,
        similarity_scale=float(s),
        landmark_rms_mm=lm_rms,
        shape_fit_rms_mm=float(rms_fit),
        nonrigid_rms_mm=float(rms_nr),
        data_vertices=int(n_data),
    )


def _stats(d_mm: F64) -> dict[str, float]:
    if len(d_mm) == 0:
        return {"mean": 0.0, "p50": 0.0, "p95": 0.0, "max": 0.0}
    return {
        "mean": round(float(d_mm.mean()), 3),
        "p50": round(float(np.percentile(d_mm, 50)), 3),
        "p95": round(float(np.percentile(d_mm, 95)), 3),
        "max": round(float(d_mm.max()), 3),
    }


def surface_residuals(assets: ModelAssets, fit: HeadFit, surface_v: F64, surface_f: Arr) -> dict[str, Any]:
    """Distances (mm) from the fitted model vertices to the input surface: face region and the rest of the head."""
    model = assets.model
    V = fit.vertices @ fit.G[:3, :3].T + fit.G[:3, 3]
    d = MeshQuery(surface_v, np.asarray(surface_f, dtype=np.int32)).closest(V).distance * 1000.0
    skin = ~model.eyeball_mask
    face = assets.face_mask & skin
    rest = skin & ~assets.face_mask
    return {"faceMm": _stats(d[face]), "restOfHeadMm": _stats(d[rest]), "allSkinMm": _stats(d[skin])}
