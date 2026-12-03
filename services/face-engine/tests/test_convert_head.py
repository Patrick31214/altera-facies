"""`convert-head`: synthetic licensed head scans (OBJ, GLB, FBX) -> af-builtin-head v1 that installs and runs."""

from __future__ import annotations

import json
import zipfile
from pathlib import Path

import numpy as np
import pytest
from PIL import Image

from face_engine.builtin.heads import load_builtin
from face_engine.convert.head import convert_head, read_licence
from face_engine.convert.scene import SceneError, load_scene, merge
from face_engine.landmarks.canonical import NAMED

from .convert_fixtures import HeadScan, file_transform, head_scan, write_fbx, write_glb, write_obj
from .helpers import model_and_assets, texture

TEX = 512


@pytest.fixture(scope="module")
def scan() -> HeadScan:
    return head_scan()


@pytest.fixture(scope="module")
def licence(tmp_path_factory: pytest.TempPathFactory) -> Path:
    p = tmp_path_factory.mktemp("lic") / "licence.json"
    p.write_text(
        json.dumps(
            {
                "id": "vendor-eula-7",
                "commercialUse": True,
                "attribution": "Head by Vendor",
                "vendor": "Vendor",
            }
        )
    )
    return p


@pytest.fixture(scope="module")
def obj_case(scan: HeadScan, licence: Path, tmp_path_factory: pytest.TempPathFactory):
    _, assets = model_and_assets()
    root = tmp_path_factory.mktemp("obj")
    src = write_obj(scan, root / "src")
    report = convert_head(
        src, "model_female", licence, root / "out", assets=assets, zip_path=root / "head.zip", texture_size=TEX,
        normal_map=True,
    )  # fmt: skip
    return root, report


@pytest.fixture(scope="module")
def glb_case(scan: HeadScan, licence: Path, tmp_path_factory: pytest.TempPathFactory):
    _, assets = model_and_assets()
    root = tmp_path_factory.mktemp("glb")
    src = write_glb(scan, root / "src" / "head.glb")
    # Manual correspondences in the file's own (world) coordinates.
    R, t, units = file_transform("glb")
    lm = assets.landmarks(scan.true_vertices)
    node_t = np.array([0.05, 1.62, -0.02])
    points = [
        {"landmark": name, "position": list((lm[idx] @ R.T) * units + t + node_t)}
        for name, idx in sorted(NAMED.items())
    ]
    lm_file = root / "landmarks.json"
    lm_file.write_text(json.dumps({"points": points}))
    report = convert_head(
        src, "model_male", licence, root / "out", assets=assets, texture_size=TEX, landmarks=lm_file
    )
    return root, report


def _vertex_error_mm(root: Path, head_id: str, scan: HeadScan) -> np.ndarray:
    model, _ = model_and_assets()
    head = load_builtin(root / "out", head_id, model)
    return np.linalg.norm(model.shaped(head.betas) + head.offsets - scan.true_vertices, axis=1) * 1000.0


def _texture_error(root: Path, head_id: str) -> float:
    model, assets = model_and_assets()
    albedo = np.asarray(Image.open(root / "out" / head_id / "albedo.png"), dtype=np.float64)
    gt = texture(TEX).astype(np.float64)
    r = assets.uv_raster(TEX)
    face_tri = assets.face_mask[model.faces].all(axis=1)
    sel = np.zeros(r.tri.shape, bool)
    sel[r.tri >= 0] = face_tri[r.tri[r.tri >= 0]]
    return float(np.abs(albedo - gt).mean(axis=2)[sel].mean())


def test_obj_scan_with_automatic_landmarks(obj_case, scan: HeadScan) -> None:
    _, assets = model_and_assets()
    root, report = obj_case
    assert report["placement"]["units"] == "cm"
    assert report["placement"]["scaleSource"] == "auto"
    assert report["landmarks"]["source"] == "mediapipe"
    assert report["residuals"]["faceMm"]["mean"] < 0.3
    assert report["residuals"]["faceMm"]["p95"] < 1.0
    assert report["residuals"]["restOfHeadMm"]["mean"] < 0.3
    err = _vertex_error_mm(root, "model_female", scan)
    assert (
        err[assets.face_mask].mean() < 3.0
    )  # tangential sliding on smooth skin; the surface itself is < 0.3 mm
    assert np.percentile(err[~assets.model.eyeball_mask], 95) < 7.0
    assert _texture_error(root, "model_female") < 8.0
    assert report["texture"]["faceRayHitFraction"] > 0.98
    files = sorted(p.name for p in (root / "out" / "model_female").iterdir())
    assert files == ["albedo.png", "conversion_report.json", "head.json", "normal.png", "offsets.f32"]


def test_glb_scan_with_manual_landmarks(glb_case, scan: HeadScan) -> None:
    _, assets = model_and_assets()
    root, report = glb_case
    assert report["placement"]["units"] == "m"
    assert report["landmarks"]["source"] == "manual"
    assert report["residuals"]["faceMm"]["mean"] < 0.3
    err = _vertex_error_mm(root, "model_male", scan)
    assert err[assets.face_mask].mean() < 3.0
    assert _texture_error(root, "model_male") < 8.0


def test_head_json_follows_the_builtin_format(obj_case) -> None:
    model, _ = model_and_assets()
    root, report = obj_case
    doc = json.loads((root / "out" / "model_female" / "head.json").read_text())
    assert doc["format"] == "af-builtin-head"
    assert doc["template"] == {"model": model.name, "sha256": model.sha256, "uvLayout": model.uv.name}
    assert doc["licence"]["commercialUse"] is True
    assert set(doc["files"]) == {"albedo", "offsets", "normal"}
    assert len(doc["shape"]) == model.n_shape
    assert doc["report"]["file"] == "conversion_report.json"
    assert json.loads((root / "out" / "model_female" / "conversion_report.json").read_text()) == report
    with zipfile.ZipFile(root / "head.zip") as zf:
        assert sorted(zf.namelist()) == sorted(p.name for p in (root / "out" / "model_female").iterdir())


def test_result_installs_and_runs_as_a_builtin_job(obj_case, tmp_path: Path) -> None:
    from face_engine.config import Settings
    from face_engine.packs.verify import KIND_BUILTIN
    from face_engine.runtime import load_context, run_job

    root, _ = obj_case
    settings = Settings(  # type: ignore[call-arg]
        data_dir=tmp_path / "data",
        builtin_dir=tmp_path / "mounted",
        anatomy_dir=tmp_path / "anatomy",
        texture_size=256,
    )
    ctx = load_context(settings)
    res, _ = ctx.store.install(KIND_BUILTIN, root / "head.zip", ctx.model, head_id="model_female")
    assert res.ok, res.problems
    ctx.refresh_packs()
    files, summary = run_job(ctx, {"source": "model_female", "inputDir": str(tmp_path)}, lambda s, f: None)
    assert {"head.glb", "measurements.json", "regions.u8", "vertex_offsets.f32"} <= set(files)
    assert summary["fidelity"] == "reference"


def test_fbx_reads_like_the_obj(scan: HeadScan, tmp_path: Path) -> None:
    obj = load_scene(write_obj(scan, tmp_path / "obj"))
    fbx = load_scene(write_fbx(scan, tmp_path / "fbx"))
    assert fbx.format == "fbx"
    a, b = merge(obj.meshes, obj.textures), merge(fbx.meshes, fbx.textures)
    assert len(a.faces) == len(b.faces)
    # Same surface (assimp may reorder vertices): compare triangle centroids and their texture coordinates.
    ca = np.sort(a.positions[a.faces].mean(axis=1).round(4), axis=0)
    cb = np.sort(b.positions[b.faces].mean(axis=1).round(4), axis=0)
    assert np.abs(ca - cb).max() < 2e-3
    ua = np.sort(a.uv[a.uv_faces].mean(axis=1).round(4), axis=0)
    ub = np.sort(b.uv[b.uv_faces].mean(axis=1).round(4), axis=0)
    assert np.abs(ua - ub).max() < 2e-3
    assert np.array_equal(b.textures[0], scan.texture)


def test_refusals(scan: HeadScan, licence: Path, tmp_path: Path) -> None:
    _, assets = model_and_assets()
    nc = tmp_path / "nc.json"
    nc.write_text(json.dumps({"id": "x", "commercialUse": False, "attribution": "x"}))
    with pytest.raises(SceneError) as exc:
        read_licence(nc)
    assert exc.value.code == "licence_not_commercial"
    bad = tmp_path / "bad.json"
    bad.write_text(json.dumps({"commercialUse": True}))
    with pytest.raises(SceneError, match="licence_invalid"):
        read_licence(bad)
    stl = tmp_path / "head.stl"
    stl.write_text("solid x")
    with pytest.raises(SceneError, match="format_unsupported"):
        convert_head(stl, "model_female", licence, tmp_path / "o", assets=assets)
    with pytest.raises(SceneError, match="head_id_unknown"):
        convert_head(stl, "model_child", licence, tmp_path / "o", assets=assets)
    tiny = tmp_path / "tiny.obj"
    (tmp_path / "t.mtl").write_text("newmtl m\nKd 0.8 0.6 0.5\n")
    tiny.write_text("mtllib t.mtl\nusemtl m\nv 0 0 0\nv 1e-6 0 0\nv 0 1e-6 0\nf 1 2 3\n")
    with pytest.raises(SceneError, match="units_unknown"):
        convert_head(tiny, "model_female", licence, tmp_path / "o", assets=assets)
    draco = tmp_path / "d.gltf"
    draco.write_text(
        json.dumps({"asset": {"version": "2.0"}, "extensionsRequired": ["KHR_draco_mesh_compression"]})
    )
    with pytest.raises(SceneError, match="gltf_compressed"):
        load_scene(draco)
