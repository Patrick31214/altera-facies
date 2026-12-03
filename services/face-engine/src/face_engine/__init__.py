"""Face engine: 3D head reconstruction from photos or TrueDepth scans."""

from face_engine.threads import pin_deterministic as _pin_deterministic

# Deterministic results: BLAS and OpenMP run on one thread (see face_engine.threads), set before NumPy loads.
_pin_deterministic()

__version__ = "1.0.0"
