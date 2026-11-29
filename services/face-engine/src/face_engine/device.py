"""Compute device selection: CPU always works; a CUDA GPU is used for the volumetric fusion when CuPy and a
device are available (auto-detected) or required by FACE_ENGINE_DEVICE=gpu."""

from __future__ import annotations

import logging
from dataclasses import dataclass
from types import ModuleType
from typing import Any

import numpy as np

from face_engine.types import Arr

log = logging.getLogger(__name__)


@dataclass(frozen=True)
class Device:
    kind: str
    """"cpu" or "gpu"."""
    name: str
    xp: ModuleType
    """Array module (numpy or cupy)."""

    def to_host(self, array: Any) -> Arr:
        if self.kind == "gpu":
            return np.asarray(self.xp.asnumpy(array))
        return np.asarray(array)


CPU = Device("cpu", "cpu", np)


def detect_device(preference: str) -> Device:
    """`preference` is "auto", "cpu" or "gpu" (gpu fails loudly when no usable GPU exists)."""
    if preference == "cpu":
        return CPU
    try:
        import cupy  # noqa: PLC0415 - optional dependency (extra "gpu")

        count = int(cupy.cuda.runtime.getDeviceCount())
        if count > 0:
            props = cupy.cuda.runtime.getDeviceProperties(0)
            name = props["name"].decode() if isinstance(props.get("name"), bytes) else str(props.get("name"))
            return Device("gpu", name, cupy)
    except Exception as exc:
        if preference == "gpu":
            raise RuntimeError(f"FACE_ENGINE_DEVICE=gpu but no usable CUDA device: {exc}") from exc
        log.info("no GPU available, using CPU", extra={"reason": str(exc)[:200]})
        return CPU
    if preference == "gpu":
        raise RuntimeError("FACE_ENGINE_DEVICE=gpu but no CUDA device was found")
    return CPU
