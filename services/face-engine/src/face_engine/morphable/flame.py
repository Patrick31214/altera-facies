"""Loader for the FLAME 2023 Open head model (CC-BY-4.0).

FLAME 2023 Open is the only FLAME release licensed for commercial use. It is downloaded by the operator after a
free registration at https://flame.is.tue.mpg.de and mounted into the container; it is never committed.

Safety: the file is verified against a pinned SHA-256 *before* it is parsed, and pickles are read with a
restricted unpickler that only reconstructs NumPy arrays, SciPy sparse matrices and inert stand-ins for the
legacy `chumpy` arrays used by FLAME pickles. No code from the file can run.
"""

from __future__ import annotations

import codecs
import hashlib
import io
import logging
import pickle
from pathlib import Path
from typing import Any

import numpy as np
import scipy.sparse as sp

from face_engine.morphable.model import N_JOINTS, MorphableModel, UVLayout
from face_engine.morphable.uv import build_spherical_layout, load_obj_uv
from face_engine.types import Arr

log = logging.getLogger(__name__)

FLAME_NAME = "flame2023_open"
FLAME_LICENCE = "CC-BY-4.0"
FLAME_ATTRIBUTION = (
    "FLAME 2023 Open head model by the Max Planck Institute for Intelligent Systems, "
    "licensed under CC-BY-4.0 (https://creativecommons.org/licenses/by/4.0/). "
    "T. Li, T. Bolkart, M. J. Black, H. Li, J. Romero: Learning a model of facial shape and expression from "
    "4D scans. ACM Transactions on Graphics (Proc. SIGGRAPH Asia) 36(6), 2017. https://flame.is.tue.mpg.de"
)
FLAME_DOWNLOAD_HINT = (
    "Download 'FLAME 2023 Open' (CC-BY-4.0) from https://flame.is.tue.mpg.de after the free registration, "
    "extract flame2023_Open.pkl and mount it at this path (or set FACE_ENGINE_FLAME_MODEL_PATH), then pin its "
    "digest in FACE_ENGINE_FLAME_MODEL_SHA256 (run `face-engine flame-verify <path>` to print it). "
    "Earlier FLAME releases (2017/2019/2020/2023 non-Open) are not licensed for commercial use and must not "
    "be installed."
)
EXPECTED_VERTICES = 5023
EXPECTED_FACES = 9976
DEFAULT_SHAPE_COMPONENTS = 300


class ModelNotInstalledError(RuntimeError):
    """The configured head model file is missing."""


class ModelIntegrityError(RuntimeError):
    """The head model file exists but is not the pinned, expected file."""


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as fh:
        for chunk in iter(lambda: fh.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


class _ChumpyStandIn:
    """Inert replacement for chumpy objects: keeps the pickled state, executes nothing."""

    def __init__(self) -> None:
        self.state: object = None

    def __setstate__(self, state: object) -> None:
        self.state = state

    def value(self) -> Arr:
        st = self.state
        if isinstance(st, dict):
            for key in ("x", "a", "r"):
                v = st.get(key)
                if isinstance(v, np.ndarray):
                    return v
                if isinstance(v, _ChumpyStandIn):
                    return v.value()
        if isinstance(st, np.ndarray):
            return st
        raise ModelIntegrityError("unsupported chumpy object in the model file")


class _SparseStandIn:
    """Captures a pickled SciPy sparse matrix's attributes; rebuilt with the current SciPy API."""

    def __init__(self) -> None:
        self.state: dict[str, Any] = {}

    def __setstate__(self, state: dict[str, Any]) -> None:
        self.state = dict(state)

    def value(self) -> Arr:
        st = self.state
        shape = st.get("_shape", st.get("shape"))
        fmt = st.get("format", "csc")
        if fmt == "csr":
            m: sp.spmatrix = sp.csr_matrix((st["data"], st["indices"], st["indptr"]), shape=shape)
        elif fmt == "coo":
            m = sp.coo_matrix((st["data"], (st["row"], st["col"])), shape=shape)
        else:
            m = sp.csc_matrix((st["data"], st["indices"], st["indptr"]), shape=shape)
        return np.asarray(m.toarray(), dtype=np.float64)


def _reconstructor(cls: type[object], base: type, state: object) -> object:
    if base is not object or state is not None:
        raise pickle.UnpicklingError("only plain object reconstruction is allowed")
    return object.__new__(cls)


class _RestrictedUnpickler(pickle.Unpickler):
    _NUMPY: frozenset[tuple[str, str]] = frozenset(
        {
            ("numpy.core.multiarray", "_reconstruct"),
            ("numpy._core.multiarray", "_reconstruct"),
            ("numpy.core.multiarray", "scalar"),
            ("numpy._core.multiarray", "scalar"),
            ("numpy", "ndarray"),
            ("numpy", "dtype"),
        }
    )

    def find_class(self, module: str, name: str) -> Any:
        if (module, name) in self._NUMPY:
            return getattr(__import__(module, fromlist=[name]), name)
        if (module, name) in {("copy_reg", "_reconstructor"), ("copyreg", "_reconstructor")}:
            return _reconstructor
        if (module, name) in {("__builtin__", "object"), ("builtins", "object")}:
            return object
        if (module, name) == ("_codecs", "encode"):
            # Protocol-2 pickles written by Python 3 encode raw array bytes with codecs.encode (pure function).
            return codecs.encode
        if module.startswith("scipy.sparse") and name in {"csc_matrix", "csr_matrix", "coo_matrix"}:
            return _SparseStandIn
        if module == "chumpy" or module.startswith("chumpy."):
            return _ChumpyStandIn
        raise pickle.UnpicklingError(f"forbidden global in model file: {module}.{name}")


def _as_array(value: object) -> Arr:
    if isinstance(value, (_ChumpyStandIn, _SparseStandIn)):
        return value.value()
    if isinstance(value, sp.spmatrix | sp.sparray):
        return np.asarray(value.toarray())
    return np.asarray(value)


def _read_raw(path: Path) -> dict[str, Arr]:
    data = path.read_bytes()
    if path.suffix == ".npz":
        with np.load(io.BytesIO(data), allow_pickle=False) as npz:
            return {k: np.asarray(npz[k]) for k in npz.files}
    try:
        raw = _RestrictedUnpickler(io.BytesIO(data), encoding="latin1").load()
    except (pickle.UnpicklingError, EOFError, AttributeError, ValueError, TypeError) as exc:
        raise ModelIntegrityError(f"cannot read FLAME model file {path}: {exc}") from exc
    if not isinstance(raw, dict):
        raise ModelIntegrityError("FLAME model file must contain a dictionary")
    out: dict[str, Arr] = {}
    for key in ("v_template", "f", "shapedirs", "posedirs", "J_regressor", "kintree_table", "weights"):
        if key not in raw:
            raise ModelIntegrityError(f"FLAME model file is missing '{key}'")
        out[key] = _as_array(raw[key])
    return out


def model_from_arrays(
    raw: dict[str, Arr],
    *,
    sha256: str,
    uv: UVLayout | None,
    n_shape: int = DEFAULT_SHAPE_COMPONENTS,
) -> MorphableModel:
    v_template = np.asarray(raw["v_template"], dtype=np.float64)
    faces = np.asarray(raw["f"], dtype=np.int64).astype(np.int32)
    shapedirs_all = np.asarray(raw["shapedirs"], dtype=np.float64)
    V = len(v_template)
    if V != EXPECTED_VERTICES or len(faces) != EXPECTED_FACES:
        raise ModelIntegrityError(
            f"not a FLAME topology: {V} vertices / {len(faces)} faces "
            f"(expected {EXPECTED_VERTICES} / {EXPECTED_FACES})"
        )
    if shapedirs_all.ndim != 3 or shapedirs_all.shape[:2] != (V, 3) or shapedirs_all.shape[2] <= n_shape:
        raise ModelIntegrityError("unexpected FLAME shapedirs layout")
    posedirs_raw = np.asarray(raw["posedirs"], dtype=np.float64)
    posedirs = posedirs_raw.reshape(-1, posedirs_raw.shape[-1]).T if posedirs_raw.ndim == 3 else posedirs_raw
    kintree = np.asarray(raw["kintree_table"], dtype=np.int64)
    parents = kintree[0].copy()
    parents[0] = -1
    if len(parents) != N_JOINTS:
        raise ModelIntegrityError("FLAME must have 5 joints")
    weights = np.asarray(raw["weights"], dtype=np.float64)
    j_regressor = np.asarray(raw["J_regressor"], dtype=np.float64)
    eyeball_mask = (weights[:, 3] + weights[:, 4]) > 0.5
    if uv is None:
        head = v_template[~eyeball_mask]
        centre = np.array([0.0, float(np.median(head[:, 1])), float(np.median(head[:, 2]))])
        uv = build_spherical_layout(v_template, faces, eyeball_mask, centre)
    model = MorphableModel(
        name=FLAME_NAME,
        sha256=sha256,
        licence=FLAME_LICENCE,
        attribution=FLAME_ATTRIBUTION,
        v_template=v_template,
        faces=faces,
        shapedirs=np.ascontiguousarray(shapedirs_all[:, :, :n_shape]),
        exprdirs=np.ascontiguousarray(shapedirs_all[:, :, n_shape:]),
        posedirs=np.ascontiguousarray(posedirs),
        j_regressor=j_regressor,
        parents=parents.astype(np.int32),
        lbs_weights=weights,
        uv=uv,
    )
    try:
        model.validate()
    except ValueError as exc:
        raise ModelIntegrityError(f"FLAME model failed validation: {exc}") from exc
    return model


def load_flame(
    path: Path,
    expected_sha256: str,
    *,
    uv_path: Path | None = None,
    uv_sha256: str = "",
) -> MorphableModel:
    """Load and verify FLAME 2023 Open. Raises a clear error naming the missing or wrong file."""
    if not path.is_file():
        raise ModelNotInstalledError(f"FLAME 2023 Open model file not found: {path}. {FLAME_DOWNLOAD_HINT}")
    digest = sha256_file(path)
    if expected_sha256:
        if digest != expected_sha256:
            raise ModelIntegrityError(
                f"FLAME model file {path} has SHA-256 {digest}, but FACE_ENGINE_FLAME_MODEL_SHA256 pins "
                f"{expected_sha256}. Install the pinned 'FLAME 2023 Open' file."
            )
    else:
        log.warning("FLAME model digest is not pinned (development only)", extra={"sha256": digest})
    uv: UVLayout | None = None
    raw = _read_raw(path)
    if uv_path is not None:
        if not uv_path.is_file():
            raise ModelNotInstalledError(f"FLAME UV template not found: {uv_path}")
        uv_digest = sha256_file(uv_path)
        if uv_sha256 and uv_digest != uv_sha256:
            raise ModelIntegrityError(
                f"FLAME UV template {uv_path} does not match FACE_ENGINE_FLAME_UV_SHA256"
            )
        uv = load_obj_uv(uv_path, np.asarray(raw["f"], dtype=np.int32), len(raw["v_template"]))
    return model_from_arrays(raw, sha256=digest, uv=uv)


def convert_to_npz(path: Path, out: Path) -> str:
    """Convert a FLAME pickle to a pickle-free .npz (same arrays); returns the new file's digest."""
    raw = _read_raw(path)
    with out.open("wb") as fh:
        np.savez(fh, **raw)
    return sha256_file(out)
