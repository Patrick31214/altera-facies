"""`convert-anatomy`: a synthetic vendor anatomy model -> af-anatomy-pack v1 that loads, verifies and warps."""

from __future__ import annotations

import json
from pathlib import Path

import pytest

from face_engine.anatomy.pack import load_pack
from face_engine.convert.anatomy import convert_anatomy, read_mapping
from face_engine.convert.scene import SceneError
from face_engine.geometry.mesh import face_normals
from face_engine.pipeline.outputs import HeadResult, finalize

from .convert_fixtures import DEPTHS_M, vendor_anatomy, vendor_mapping
from .helpers import model_and_assets, subject, texture
from .test_anatomy import _signed_distance


@pytest.fixture(scope="module")
def case(tmp_path_factory: pytest.TempPathFactory):
    _, assets = model_and_assets()
    root = tmp_path_factory.mktemp("anatomy")
    va = vendor_anatomy(root / "src")
    report = convert_anatomy(
        va.model_path, va.mapping_path, root / "pack", assets=assets, zip_path=root / "pack.zip"
    )
    return root, report


def _structures(report: dict) -> dict[str, dict]:
    return {s["id"]: s for s in report["structures"]}


def test_skin_registration_residuals(case) -> None:
    _, report = case
    reg = report["skinRegistration"]
    assert report["placement"]["units"] == "cm"
    assert reg["fittedSurfaceToVendorSkin"]["faceMm"]["mean"] < 0.3
    assert reg["fittedSurfaceToVendorSkin"]["allSkinMm"]["p95"] < 1.0
    assert reg["vendorSkinToTemplateSkinMm"]["mean"] < 0.5
    assert reg["sizeScale"] == pytest.approx(1 / 1.12, rel=0.06)


@pytest.mark.parametrize(
    ("structure", "depth"),
    [
        ("frontalis_left", "frontalis"),
        ("frontalis_right", "frontalis"),
        ("corrugator_left", "corrugator"),
        ("corrugator_right", "corrugator"),
        ("procerus", "procerus"),
        ("facial_artery_right", "artery"),
        ("frontal_and_facial_bones", "skull"),
    ],
)
def test_depths_are_preserved(case, structure: str, depth: str) -> None:
    """The depth below the template skin equals the source depth below the vendor skin (after size normalisation;
    in concave areas such as the nasion a normal offset is closer to other skin, which is what both measure)."""
    _, report = case
    s = _structures(report)[structure]
    source = s["sourceDepthMm"]
    after = s["depthBelowSkinMm"]
    key = "min" if structure == "facial_artery_right" else "median"  # the tube: its closest side
    assert after[key] == pytest.approx(source[key], abs=0.08 * source[key] + 0.2)
    if structure.startswith(("frontalis", "corrugator")) or structure == "frontal_and_facial_bones":
        # Flat areas: the nominal depth of the vendor model (scaled to the template's size).
        nominal = DEPTHS_M[depth] * 1000.0 * report["skinRegistration"]["sizeScale"] * 1.12
        assert after["median"] == pytest.approx(nominal, abs=0.12 * nominal + 0.3)


def test_pack_loads_and_stays_inside(case) -> None:
    model, assets = model_and_assets()
    root, report = case
    pack = load_pack(root / "pack", model_name=model.name, model_sha256=model.sha256)
    assert pack is not None
    assert sorted(pack.layers) == ["arteries", "bone", "muscles"]
    assert [s.id for s in pack.layers["muscles"]] == [
        "corrugator_left",
        "corrugator_right",
        "frontalis_left",
        "frontalis_right",
        "procerus",
    ]
    procerus = next(s for s in pack.layers["muscles"] if s.id == "procerus")
    assert procerus.labels == {"pt-BR": "estrutura", "en": "structure", "es": "estructura"}
    assert procerus.extras["kind"] == "depressor"
    for layer in pack.layers.values():
        for s in layer:
            assert (_signed_distance(assets, model.v_template, s.vertices) < 0).all(), s.id
    # Left is the subject's left (+x in model space).
    left = next(s for s in pack.layers["muscles"] if s.id == "corrugator_left")
    assert left.vertices[:, 0].mean() > 0
    assert {a.id for a in pack.anchors} == {"G1", "F1"}
    f1 = next(a for a in pack.anchors if a.id == "F1")
    depth = -_signed_distance(assets, model.v_template, f1.position[None, :])[0] * 1000.0
    assert depth == pytest.approx(4.0, abs=0.8)
    meta = json.loads((root / "pack" / "pack.json").read_text())
    assert meta["licence"]["commercialUse"] is True
    assert meta["report"]["file"] == "conversion_report.json"
    assert all(s["pushedInside"] >= 0 for s in report["structures"])


def test_deep_layer_does_not_fold(case) -> None:
    model, _ = model_and_assets()
    root, _ = case
    pack = load_pack(root / "pack", model_name=model.name, model_sha256=model.sha256)
    assert pack is not None
    bone = pack.layers["bone"][0]
    n = face_normals(bone.vertices, bone.faces)
    centre = model.v_template.mean(axis=0)
    outward = ((bone.vertices[bone.faces].mean(axis=1) - centre) * n).sum(axis=1) > 0
    assert outward.mean() > 0.97


def test_archive_verifies_and_warps_in_a_reconstruction(case, tmp_path: Path) -> None:
    from face_engine.packs.store import PackStore
    from face_engine.packs.verify import KIND_ANATOMY

    model, assets = model_and_assets()
    root, _ = case
    store = PackStore(tmp_path / "data", tmp_path / "a", tmp_path / "b")
    res = store.verify(KIND_ANATOMY, root / "pack.zip", model)
    assert res.ok, res.problems
    pack = load_pack(root / "pack", model_name=model.name, model_sha256=model.sha256)
    subj = subject(47, 0.8)
    head = HeadResult("patient_photos", "estimated", subj.vertices, subj.betas, texture(256), {}, False)
    files, _ = finalize(assets, head, anatomy=pack)
    assert {"anatomy/muscles.glb", "anatomy/bone.glb", "anatomy/arteries.glb", "anatomy/anchors.json"} <= set(
        files
    )


def test_conversion_is_deterministic(case, tmp_path: Path) -> None:
    """The same inputs give byte-identical packs (and archives)."""
    _, assets = model_and_assets()
    root, _ = case
    convert_anatomy(
        root / "src" / "vendor.glb", root / "src" / "mapping.json", tmp_path / "pack", assets=assets,
        zip_path=tmp_path / "pack.zip",
    )  # fmt: skip
    assert (tmp_path / "pack.zip").read_bytes() == (root / "pack.zip").read_bytes()
    for f in sorted((root / "pack").rglob("*")):
        if f.is_file():
            assert (tmp_path / "pack" / f.relative_to(root / "pack")).read_bytes() == f.read_bytes(), f.name


def _mapping_file(tmp_path: Path, doc: dict) -> Path:
    p = tmp_path / "mapping.json"
    p.write_text(json.dumps(doc))
    return p


@pytest.mark.parametrize(
    ("change", "code"),
    [
        ({"licence": {"id": "x", "commercialUse": False, "attribution": "x"}}, "licence_not_commercial"),
        ({"structures": [{"node": "A", "layer": "skin", "id": "a", "label": {"pt-BR": "a", "en": "a", "es": "a"}}]},
         "layer_unknown"),
        ({"structures": [{"node": "A", "layer": "muscles", "id": "Frontalis-L",
                          "label": {"pt-BR": "a", "en": "a", "es": "a"}}]}, "structure_id_invalid"),
        ({"structures": [{"node": "A", "layer": "muscles", "id": "zygomaticus_major",
                          "label": {"pt-BR": "a", "en": "a", "es": "a"}}]}, "structure_id_invalid"),
        ({"structures": [{"node": "A", "layer": "muscles", "id": "procerus_left",
                          "label": {"pt-BR": "a", "en": "a", "es": "a"}}]}, "structure_id_invalid"),
        ({"structures": [{"node": "A", "layer": "muscles", "id": "a", "label": {"pt-BR": "a"}}]}, "mapping_invalid"),
    ],
)  # fmt: skip
def test_mapping_refusals(tmp_path: Path, change: dict, code: str) -> None:
    doc = vendor_mapping(**change)
    if "structures" in change:
        doc["anchors"] = []
    with pytest.raises(SceneError) as exc:
        read_mapping(_mapping_file(tmp_path, doc))
    assert exc.value.code == code


def test_scene_refusals(tmp_path: Path) -> None:
    _, assets = model_and_assets()
    unmapped = vendor_mapping(ignore=[])
    va = vendor_anatomy(tmp_path / "a", mapping=unmapped)
    with pytest.raises(SceneError) as exc:
        convert_anatomy(va.model_path, va.mapping_path, tmp_path / "out", assets=assets)
    assert exc.value.code == "unmapped_nodes"
    assert "Helper_Grid" in exc.value.params["nodes"]
    bad_anchor = vendor_mapping()
    bad_anchor["anchors"][0]["structure"] = "masseter_left"
    with pytest.raises(SceneError, match="anchor_invalid"):
        read_mapping(_mapping_file(tmp_path, bad_anchor))
    no_skin = vendor_mapping(skin="Body")
    va = vendor_anatomy(tmp_path / "b", mapping=no_skin)
    with pytest.raises(SceneError, match="skin_node_missing"):
        convert_anatomy(va.model_path, va.mapping_path, tmp_path / "out2", assets=assets)
