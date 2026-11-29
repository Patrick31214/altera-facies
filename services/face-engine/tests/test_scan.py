"""TrueDepth pipeline: package validation and synthetic ground truth (depth + colour of a known head)."""

from __future__ import annotations

import io
import json
import zipfile
from pathlib import Path

import numpy as np
import pytest

from face_engine.device import CPU
from face_engine.pipeline.outputs import finalize
from face_engine.pipeline.photos import QualityRejectedError
from face_engine.pipeline.scan import reconstruct_scan
from face_engine.render.afscan_synth import (
    SynthScanSpec,
    anchor_from_model,
    frame_poses,
    make_photos_package,
    make_scan_package,
)
from face_engine.scan.package import ScanPackageError, read_scan_package

from .helpers import (
    GroundTruthDetector,
    ground_truth_points,
    model_and_assets,
    render_photos,
    subject,
    texture,
)


def _write(tmp_path: Path, data: bytes, name: str = "scan.afscan") -> Path:
    p = tmp_path / name
    p.write_bytes(data)
    return p


def _rezip(data: bytes, mutate) -> bytes:
    src = zipfile.ZipFile(io.BytesIO(data))
    entries = {i.filename: src.read(i) for i in src.infolist()}
    mutate(entries)
    out = io.BytesIO()
    with zipfile.ZipFile(out, "w") as zf:
        for name, content in entries.items():
            zf.writestr(name, content)
    return out.getvalue()


@pytest.fixture(scope="module")
def scan_case(tmp_path_factory: pytest.TempPathFactory):
    _, assets = model_and_assets()
    subj = subject(31, 0.9)
    spec = SynthScanSpec()
    data = make_scan_package(assets, subj.vertices, texture(), spec)
    path = _write(tmp_path_factory.mktemp("scan"), data)
    det = GroundTruthDetector()
    pkg = read_scan_package(path)
    for frame, pose in zip(pkg.frames, frame_poses(spec), strict=True):
        det.register_rgb(frame.color.rgb, ground_truth_points(subj.vertices, frame.K_color, pose))
    head = reconstruct_scan(
        assets, path, locale="pt-BR", texture_size=1024, device=CPU, progress=lambda s, f: None, detect=det
    )
    return subj, spec, data, path, head


def test_reader_accepts_a_valid_package(scan_case) -> None:
    _, spec, _, path, _ = scan_case
    pkg = read_scan_package(path)
    assert pkg.mode == "truedepth"
    assert len(pkg.frames) == len(spec.yaws_deg)
    f = pkg.frames[0]
    assert f.depth is not None
    assert f.depth.shape == (spec.depth_size[1], spec.depth_size[0])
    assert f.face_vertices is not None
    assert f.face_vertices.shape == (1220, 3)
    assert len(f.blend_shapes) == 52


@pytest.mark.parametrize(
    ("mutation", "key"),
    [
        (lambda e: e.update({"../evil.txt": b"x"}), "scan.unsafe_entry"),
        (lambda e: e.update({"frames/extra.bin": b"x"}), "scan.unsafe_entry"),
        (lambda e: e.pop("manifest.json"), "scan.missing_entry"),
        (lambda e: e.update({"manifest.json": b"{not json"}), "scan.bad_manifest"),
        (lambda e: e.update({"frames/0000_depth.bin": b"\x00" * 12}), "scan.bad_depth"),
        (lambda e: e.pop("frames/0001_face.json"), "scan.missing_entry"),
    ],
)
def test_reader_rejects_bad_packages(scan_case, tmp_path: Path, mutation, key: str) -> None:
    _, _, data, _, _ = scan_case
    with pytest.raises(ScanPackageError) as exc:
        read_scan_package(_write(tmp_path, _rezip(data, mutation)))
    assert exc.value.key == key


def test_reader_rejects_wrong_version_and_too_many_frames(scan_case, tmp_path: Path) -> None:
    _, _, data, _, _ = scan_case

    def version(e: dict[str, bytes]) -> None:
        m = json.loads(e["manifest.json"])
        m["version"] = 2
        e["manifest.json"] = json.dumps(m).encode()

    def frames(e: dict[str, bytes]) -> None:
        m = json.loads(e["manifest.json"])
        m["frames"] = [dict(m["frames"][0], index=i) for i in range(61)]
        e["manifest.json"] = json.dumps(m).encode()

    with pytest.raises(ScanPackageError) as exc:
        read_scan_package(_write(tmp_path, _rezip(data, version), "v.afscan"))
    assert exc.value.key == "scan.unsupported_version"
    with pytest.raises(ScanPackageError) as exc:
        read_scan_package(_write(tmp_path, _rezip(data, frames), "f.afscan"))
    assert exc.value.key == "scan.too_many_frames"


def test_reader_rejects_non_zip(tmp_path: Path) -> None:
    with pytest.raises(ScanPackageError) as exc:
        read_scan_package(_write(tmp_path, b"PK not really a zip"))
    assert exc.value.key == "scan.not_zip"


def test_registration_error_in_millimetres(scan_case) -> None:
    subj, _, _, _, head = scan_case
    _, assets = model_and_assets()
    err = np.linalg.norm(head.vertices - subj.vertices, axis=1)[assets.face_mask] * 1000.0
    assert err.mean() < 0.8, err.mean()
    assert np.percentile(err, 95) < 2.0


def test_registered_pose_matches_the_anchor(scan_case) -> None:
    _, spec, _, _, head = scan_case
    G = np.asarray(head.quality["registration"]["anchorFromModel"])
    G_true = anchor_from_model(spec)
    assert np.allclose(G[:3, 3], G_true[:3, 3], atol=0.0015)
    assert np.abs(G[:3, :3] - G_true[:3, :3]).max() < 0.03


def test_precise_output_with_measured_accuracy(scan_case) -> None:
    _, _, _, _, head = scan_case
    assert head.fidelity == "precise"
    assert head.accuracy_mm is not None
    assert 0.0 < head.accuracy_mm < 1.0
    assert head.normal_map is not None
    assert head.displacement is not None
    assert head.vertex_offsets is not None
    assert head.profile_visible
    assert head.trichion is not None
    assert head.quality["texture"]["faceCoverage"] > 0.85


def test_scan_outputs(scan_case, output_dir: Path) -> None:
    _, _, _, _, head = scan_case
    _, assets = model_and_assets()
    files, summary = finalize(assets, head, anatomy=None)
    assert {"head.glb", "displacement.png", "vertex_offsets.f32", "measurements.json"} <= set(files)
    (output_dir / "scan_head.glb").write_bytes(files["head.glb"])
    assert summary["fidelity"] == "precise"
    assert summary["measurements"]["nasolabialAngleAvailable"] is True
    params = json.loads(files["model_params.json"])
    assert params["vertexOffsets"]["shape"] == [assets.model.n_vertices, 3]


def test_non_neutral_scan_is_rejected(tmp_path: Path) -> None:
    _, assets = model_and_assets()
    subj = subject(32, 0.5)
    spec = SynthScanSpec(yaws_deg=(-10.0, 0.0, 10.0, 20.0), expression_level=0.7)
    path = _write(tmp_path, make_scan_package(assets, subj.vertices, texture(), spec))
    with pytest.raises(QualityRejectedError) as exc:
        reconstruct_scan(
            assets, path, locale="pt-BR", texture_size=512, device=CPU, progress=lambda s, f: None
        )
    assert exc.value.report["scan"]["reasons"][0]["code"] == "expression_not_neutral"


def test_photos_mode_package_uses_the_photo_pipeline(tmp_path: Path) -> None:
    _, assets = model_and_assets()
    subj = subject(33, 0.8)
    photos = render_photos(subj)
    # Frames deliberately out of order: labels come from the measured head pose, not from the file order.
    order = [photos[2], photos[0], photos[1]]
    path = _write(tmp_path, make_photos_package([(p.data, p.K) for p in order]))
    det = GroundTruthDetector()
    for p in photos:
        det.register(p.data, p.points)
    head = reconstruct_scan(
        assets, path, locale="pt-BR", texture_size=512, device=CPU, progress=lambda s, f: None, detect=det
    )
    assert head.fidelity == "estimated"
    assert head.source == "patient_photos"
    assert sorted(p["view"] for p in head.quality["photos"]) == ["front", "left", "right"]
    assert all(p["accepted"] for p in head.quality["photos"])
