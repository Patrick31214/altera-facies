"""Face engine: 3D head reconstruction from photos or TrueDepth scans."""

import os as _os

# Deterministic results: pin BLAS to one thread unless the operator set otherwise (before NumPy loads).
for _var in (
    "OMP_NUM_THREADS",
    "OPENBLAS_NUM_THREADS",
    "MKL_NUM_THREADS",
    "BLIS_NUM_THREADS",
    "VECLIB_MAXIMUM_THREADS",
):
    _os.environ.setdefault(_var, "1")

__version__ = "1.0.0"
