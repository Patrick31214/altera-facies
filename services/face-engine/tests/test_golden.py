"""Golden outputs: a fixed synthetic input must keep producing the same measurements, shape and LOD structure."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import pytest

from .golden_case import run_golden_case

GOLDEN = Path(__file__).parent / "golden" / "photos_case.json"


def _compare(expected: Any, actual: Any, path: str = "") -> None:
    if isinstance(expected, dict):
        assert set(expected) == set(actual), path
        for k in expected:
            _compare(expected[k], actual[k], f"{path}.{k}")
    elif isinstance(expected, list):
        assert len(expected) == len(actual), path
        for i, (e, a) in enumerate(zip(expected, actual, strict=True)):
            _compare(e, a, f"{path}[{i}]")
    elif isinstance(expected, float):
        # Tolerances cover BLAS/CPU differences between machines, far below clinical relevance.
        assert actual == pytest.approx(expected, rel=2e-3, abs=0.05), path
    else:
        assert expected == actual, path


def test_golden_photos_case() -> None:
    expected = json.loads(GOLDEN.read_text(encoding="utf-8"))
    _compare(expected, run_golden_case())
