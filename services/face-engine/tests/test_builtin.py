from __future__ import annotations

import json
from pathlib import Path

import numpy as np
import pytest

from face_engine.builtin.heads import (
    BuiltinHeadError,
    BuiltinNotInstalledError,
    head_status,
    load_builtin,
    reconstruct_builtin,
)
from face_engine.pipeline.outputs import finalize

from .builtin_fixtures import write_builtin
from .helpers import model_and_assets


def test_not_installed(tmp_path: Path) -> None:
    model, _ = model_and_assets()
    assert head_status(tmp_path, "model_male") == "not_installed"
    with pytest.raises(BuiltinNotInstalledError):
        load_builtin(tmp_path, "model_male", model)


def test_builtin_head_has_the_same_outputs_as_a_patient(tmp_path: Path) -> None:
    model, assets = model_and_assets()
    expected = write_builtin(tmp_path)
    assert head_status(tmp_path, "model_female") == "installed"
    head = reconstruct_builtin(model, load_builtin(tmp_path, "model_female", model), 512, "pt-BR")
    assert np.allclose(head.vertices, expected, atol=1e-7)
    assert head.fidelity == "reference"
    files, summary = finalize(assets, head, anatomy=None)
    assert {"head.glb", "model_params.json", "landmarks.json", "measurements.json", "quality.json"} <= set(
        files
    )
    assert summary["source"] == "model_female"
    assert json.loads(files["quality.json"])["builtin"]["label"] == "Modelo feminino"
    assert summary["measurements"]["nasolabialAngleAvailable"] is True


def test_tampered_or_foreign_assets_are_refused(tmp_path: Path) -> None:
    model, _ = model_and_assets()
    write_builtin(tmp_path, "model_male", template_sha="a" * 64)
    with pytest.raises(BuiltinHeadError, match="different head model"):
        load_builtin(tmp_path, "model_male", model)
    write_builtin(tmp_path / "x", "model_male")
    p = tmp_path / "x" / "model_male" / "offsets.f32"
    p.write_bytes(p.read_bytes()[:-4] + b"\x00\x00\x00\x00")
    with pytest.raises(BuiltinHeadError, match="checksum"):
        load_builtin(tmp_path / "x", "model_male", model)
