"""Numerical helpers for bit-for-bit reproducible results."""

from __future__ import annotations

import numpy as np

from face_engine.types import F64

ALIGNMENT = 64
"""Bytes; covers every SIMD width NumPy dispatches to (up to AVX-512)."""


def aligned_copy(values: F64) -> F64:
    """A C-contiguous float64 copy whose data starts on an ALIGNMENT-byte boundary.

    Some NumPy SIMD kernels (transcendental functions, some reductions) treat the elements before the first aligned
    address separately, so their last bits depend on the allocation; aligned inputs and outputs remove that.
    """
    a = np.ascontiguousarray(values, dtype=np.float64)
    buf = np.empty(a.nbytes + ALIGNMENT, dtype=np.uint8)
    offset = (-buf.ctypes.data) % ALIGNMENT
    out = buf[offset : offset + a.nbytes].view(np.float64).reshape(a.shape)
    out[...] = a
    return out
