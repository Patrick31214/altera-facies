"""Thread pinning (deterministic results) and the pinned MediaPipe model bundle."""

from __future__ import annotations

import hashlib
import os
import zipfile
from importlib import resources

import pytest

from face_engine.landmarks import detector as det
from face_engine.threads import DISABLED, PINNED_TO_ONE, pin_deterministic


def test_package_import_pins_blas_and_openmp_to_one_thread() -> None:
    for var in PINNED_TO_ONE:
        assert os.environ[var] == "1", var
    for var in DISABLED:
        assert os.environ[var] == "FALSE", var


def test_pin_overrides_operator_values_and_sizes_numba() -> None:
    env = {"OMP_NUM_THREADS": "8", "OPENBLAS_NUM_THREADS": "16", "MKL_DYNAMIC": "TRUE"}
    pin_deterministic(env, numba_threads=4)
    assert all(env[v] == "1" for v in PINNED_TO_ONE)
    assert env["MKL_DYNAMIC"] == "FALSE"
    assert env["NUMBA_NUM_THREADS"] == "4"


def test_pin_without_numba_leaves_numba_alone() -> None:
    env: dict[str, str] = {"NUMBA_NUM_THREADS": "3"}
    pin_deterministic(env)
    assert env["NUMBA_NUM_THREADS"] == "3"


def test_pin_rejects_zero_threads() -> None:
    with pytest.raises(ValueError, match="at least 1"):
        pin_deterministic({}, numba_threads=0)


def test_model_bundle_is_the_pinned_file_with_the_expected_models() -> None:
    data = det.load_model_bundle()
    assert hashlib.sha256(data).hexdigest() == det.MODEL_SHA256
    path = resources.files(det.MODEL_PACKAGE).joinpath(det.MODEL_FILE)
    with resources.as_file(path) as p, zipfile.ZipFile(p) as z:
        names = set(z.namelist())
    assert {"face_detector.tflite", "face_landmarks_detector.tflite"} <= names


def test_model_bundle_with_another_digest_is_refused(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(det, "MODEL_SHA256", "0" * 64)
    with pytest.raises(det.LandmarkModelError, match="expected 0000"):
        det.load_model_bundle()


def test_detector_finds_no_face_on_a_blank_image() -> None:
    import numpy as np

    d = det.LandmarkDetector()
    try:
        assert d.detect(np.zeros((64, 64, 3), dtype=np.uint8)) == []
    finally:
        d.close()
