"""Thread pinning that keeps results deterministic.

Multi-threaded BLAS (OpenBLAS, MKL, BLIS, Accelerate) and OpenMP reductions split sums differently depending on
the thread count and on scheduling, so the same input could give results that differ in the last bits. The engine
therefore pins every BLAS and OpenMP pool to one thread and disables dynamic thread adjustment, *before* NumPy,
SciPy or OpenCV load their libraries. Parallelism comes only from kernels whose output does not depend on the
thread count: the Numba texel kernels (each texel written by exactly one iteration) and MediaPipe's CPU inference.
"""

from __future__ import annotations

import os
from collections.abc import MutableMapping

PINNED_TO_ONE = (
    "OMP_NUM_THREADS",
    "OPENBLAS_NUM_THREADS",
    "MKL_NUM_THREADS",
    "BLIS_NUM_THREADS",
    "VECLIB_MAXIMUM_THREADS",
    "NUMEXPR_NUM_THREADS",
)
DISABLED = ("OMP_DYNAMIC", "MKL_DYNAMIC")


def pin_deterministic(
    env: MutableMapping[str, str] | None = None, *, numba_threads: int | None = None
) -> None:
    """Pin BLAS/OpenMP to one thread (always) and size the Numba pool (when given)."""
    target = os.environ if env is None else env
    for var in PINNED_TO_ONE:
        target[var] = "1"
    for var in DISABLED:
        target[var] = "FALSE"
    if numba_threads is not None:
        if numba_threads < 1:
            raise ValueError("numba_threads must be at least 1")
        target["NUMBA_NUM_THREADS"] = str(numba_threads)
