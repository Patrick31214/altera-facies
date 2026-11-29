"""Test configuration.

The suite runs on the synthetic development model by default. Tests marked `flame` need the licensed FLAME 2023
Open file: they are collected only when FACE_ENGINE_FLAME_MODEL_PATH points to an existing file (the CI job
`flame-tests` provides it from a secret); otherwise they are deselected (never silently passed).
"""

from __future__ import annotations

import base64
import os
from collections.abc import Iterator
from pathlib import Path

import pytest

# Deterministic numerics: multi-threaded BLAS can change the last bits of QR/GEMM results between runs,
# so BLAS is pinned to one thread before NumPy is first imported (the container image does the same).
for _var in (
    "OMP_NUM_THREADS",
    "OPENBLAS_NUM_THREADS",
    "MKL_NUM_THREADS",
    "BLIS_NUM_THREADS",
    "VECLIB_MAXIMUM_THREADS",
):
    os.environ[_var] = "1"

TEST_HMAC_KEY = "test-hmac-key-0123456789abcdef0123456789abcdef"
TEST_RESULT_KEY = base64.b64encode(bytes(range(32))).decode()


def _flame_available() -> bool:
    p = os.environ.get("FACE_ENGINE_FLAME_MODEL_PATH")
    return bool(p) and Path(p or "").is_file()


def pytest_collection_modifyitems(config: pytest.Config, items: list[pytest.Item]) -> None:
    if _flame_available():
        return
    keep, drop = [], []
    for item in items:
        (drop if item.get_closest_marker("flame") else keep).append(item)
    if drop:
        config.hook.pytest_deselected(items=drop)
        items[:] = keep


def pytest_report_header(config: pytest.Config) -> str:
    if _flame_available():
        return "FLAME 2023 Open: available, flame tests enabled"
    return "FLAME 2023 Open: not installed, flame tests deselected (see README: running the FLAME tests)"


@pytest.fixture(scope="session", autouse=True)
def _engine_env(tmp_path_factory: pytest.TempPathFactory) -> Iterator[None]:
    root = tmp_path_factory.mktemp("engine")
    env = {
        "FACE_ENGINE_ENV": "test",
        "FACE_ENGINE_HMAC_KEY": TEST_HMAC_KEY,
        "FACE_ENGINE_RESULT_KEY": TEST_RESULT_KEY,
        "FACE_ENGINE_MODEL_BACKEND": "synthetic",
        "FACE_ENGINE_DATA_DIR": str(root / "data"),
        "FACE_ENGINE_TEMP_DIR": str(root / "tmp"),
        "FACE_ENGINE_CACHE_DIR": str(root / "cache"),
        "FACE_ENGINE_BUILTIN_DIR": str(root / "builtin"),
        "FACE_ENGINE_ANATOMY_DIR": str(root / "anatomy"),
        "FACE_ENGINE_TEXTURE_SIZE": "1024",
        "FACE_ENGINE_DEVICE": "cpu",
    }
    old = {k: os.environ.get(k) for k in env}
    os.environ.update(env)
    from face_engine.config import get_settings

    get_settings.cache_clear()
    yield
    for k, v in old.items():
        if v is None:
            os.environ.pop(k, None)
        else:
            os.environ[k] = v
    get_settings.cache_clear()


@pytest.fixture(scope="session")
def output_dir() -> Path:
    """Artifacts for CI (sample GLB for the Khronos validator, timings)."""
    d = Path(os.environ.get("FACE_ENGINE_TEST_OUTPUT", Path(__file__).resolve().parents[1] / "test-output"))
    d.mkdir(parents=True, exist_ok=True)
    return d
