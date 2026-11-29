from __future__ import annotations

import pickle
import sys
import types
from pathlib import Path

import numpy as np
import pytest
import scipy.sparse as sp

from face_engine.morphable.flame import (
    EXPECTED_FACES,
    EXPECTED_VERTICES,
    ModelIntegrityError,
    ModelNotInstalledError,
    convert_to_npz,
    load_flame,
    sha256_file,
)


def _fake_flame_arrays() -> dict[str, object]:
    """Random arrays with the exact FLAME layout (not FLAME data): exercises the loader without the licensed file."""
    rng = np.random.default_rng(0)
    V, F = EXPECTED_VERTICES, EXPECTED_FACES
    v = rng.normal(0, 0.05, (V, 3))
    faces = np.stack([np.arange(F) % V, (np.arange(F) + 1) % V, (np.arange(F) + 2) % V], 1).astype(np.uint32)
    weights = np.zeros((V, 5))
    weights[:, 0] = 1.0
    weights[:40, 0] = 0.0
    weights[:20, 3] = 1.0
    weights[20:40, 4] = 1.0
    J = sp.csc_matrix(np.full((5, V), 1.0 / V))
    return {
        "v_template": v,
        "f": faces,
        "shapedirs": rng.normal(0, 1e-3, (V, 3, 400)),
        "posedirs": rng.normal(0, 1e-4, (V, 3, 36)),
        "J_regressor": J,
        "kintree_table": np.array([[4294967295, 0, 1, 1, 1], [0, 1, 2, 3, 4]], dtype=np.int64),
        "weights": weights,
    }


def _write_chumpy_style_pickle(path: Path) -> None:
    """Pickle like the official files: legacy chumpy arrays for some entries (via a stand-in module)."""
    mod = types.ModuleType("chumpy.ch")

    class Ch:  # noqa: D401 - mimics chumpy.ch.Ch for pickling only
        def __init__(self, x: np.ndarray) -> None:
            self.x = x

        def __getstate__(self) -> dict[str, object]:
            return {"x": self.x}

    Ch.__module__ = "chumpy.ch"
    Ch.__qualname__ = "Ch"
    mod.Ch = Ch  # type: ignore[attr-defined]
    sys.modules["chumpy"] = types.ModuleType("chumpy")
    sys.modules["chumpy.ch"] = mod
    try:
        data = _fake_flame_arrays()
        data["shapedirs"] = Ch(np.asarray(data["shapedirs"]))
        data["v_template"] = Ch(np.asarray(data["v_template"]))
        path.write_bytes(pickle.dumps(data, protocol=2))
    finally:
        del sys.modules["chumpy.ch"]
        del sys.modules["chumpy"]


def test_missing_file_names_the_file_and_the_download(tmp_path: Path) -> None:
    missing = tmp_path / "flame2023_Open.pkl"
    with pytest.raises(ModelNotInstalledError) as exc:
        load_flame(missing, "")
    msg = str(exc.value)
    assert str(missing) in msg
    assert "FLAME 2023 Open" in msg
    assert "flame.is.tue.mpg.de" in msg


def test_loads_flame_layout_with_chumpy_entries(tmp_path: Path) -> None:
    path = tmp_path / "flame.pkl"
    _write_chumpy_style_pickle(path)
    model = load_flame(path, sha256_file(path))
    assert model.n_vertices == EXPECTED_VERTICES
    assert model.n_shape == 300
    assert model.n_expr == 100
    assert model.posedirs.shape == (36, EXPECTED_VERTICES * 3)
    assert model.parents.tolist() == [-1, 0, 1, 1, 1]
    assert model.sha256 == sha256_file(path)


def test_sha256_mismatch_is_refused(tmp_path: Path) -> None:
    path = tmp_path / "flame.pkl"
    _write_chumpy_style_pickle(path)
    with pytest.raises(ModelIntegrityError, match="SHA-256"):
        load_flame(path, "0" * 64)


def test_malicious_pickle_never_executes(tmp_path: Path) -> None:
    class Evil:
        def __reduce__(self) -> tuple[object, tuple[str]]:
            import os

            return (os.system, ("echo pwned > " + str(tmp_path / "pwned"),))

    path = tmp_path / "evil.pkl"
    path.write_bytes(pickle.dumps({"v_template": Evil()}, protocol=2))
    with pytest.raises(ModelIntegrityError):
        load_flame(path, sha256_file(path))
    assert not (tmp_path / "pwned").exists()


def test_wrong_topology_is_refused(tmp_path: Path) -> None:
    data = _fake_flame_arrays()
    data["v_template"] = np.zeros((100, 3))
    path = tmp_path / "small.npz"
    np.savez(path, **{k: (v.toarray() if sp.issparse(v) else np.asarray(v)) for k, v in data.items()})
    with pytest.raises(ModelIntegrityError, match="topology"):
        load_flame(path, sha256_file(path))


def test_convert_to_npz_is_equivalent(tmp_path: Path) -> None:
    src = tmp_path / "flame.pkl"
    _write_chumpy_style_pickle(src)
    dst = tmp_path / "flame.npz"
    digest = convert_to_npz(src, dst)
    a = load_flame(src, sha256_file(src))
    b = load_flame(dst, digest)
    assert np.array_equal(a.v_template, b.v_template)
    assert np.array_equal(a.shapedirs, b.shapedirs)


@pytest.mark.flame
def test_real_flame_2023_open_loads_and_embeds() -> None:
    """Runs only when the licensed file is provided (FACE_ENGINE_FLAME_MODEL_PATH)."""
    import os

    from face_engine.morphable.assets import build_assets

    path = Path(os.environ["FACE_ENGINE_FLAME_MODEL_PATH"])
    model = load_flame(path, os.environ.get("FACE_ENGINE_FLAME_MODEL_SHA256", ""))
    assert model.n_vertices == EXPECTED_VERTICES
    assets = build_assets(model)
    assert assets.embedding.final_rms_mm < 2.0
    assert assets.face_mask.sum() > 1000
