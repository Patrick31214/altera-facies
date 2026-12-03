# syntax=docker/dockerfile:1.7
# Multi-stage, non-root image for the face engine. Models are mounted at runtime (/models), never baked in.

ARG PYTHON_IMAGE=python:3.12-slim-bookworm

FROM ${PYTHON_IMAGE} AS builder
ENV UV_COMPILE_BYTECODE=1 \
    UV_LINK_MODE=copy \
    UV_PYTHON_DOWNLOADS=never \
    UV_PROJECT_ENVIRONMENT=/opt/venv \
    PIP_DISABLE_PIP_VERSION_CHECK=1
# meshoptimizer's Python bindings are published as source only: compile them here (the compiler stays in this stage).
RUN apt-get update \
    && apt-get install -y --no-install-recommends g++ \
    && rm -rf /var/lib/apt/lists/*
RUN pip install --no-cache-dir uv==0.11.32
WORKDIR /src
COPY pyproject.toml uv.lock README.md ./
RUN uv sync --frozen --no-dev --no-install-project
COPY src ./src
RUN uv sync --frozen --no-dev --no-editable

FROM ${PYTHON_IMAGE} AS runtime
# OpenCV (pulled in by MediaPipe) needs libGL and GLib; MediaPipe's runtime links EGL and GLES (CPU delegate only,
# no display needed); OpenMP for the numeric libraries.
RUN apt-get update \
    && apt-get install -y --no-install-recommends libgl1 libglib2.0-0 libgomp1 libegl1 libgles2 \
    && rm -rf /var/lib/apt/lists/* \
    && groupadd --system --gid 10001 engine \
    && useradd --system --uid 10001 --gid engine --home-dir /nonexistent --shell /usr/sbin/nologin engine \
    && mkdir -p /var/lib/face-engine /var/cache/face-engine/numba /tmp/face-engine /models/flame /models/builtin /models/anatomy \
    && chown -R engine:engine /var/lib/face-engine /var/cache/face-engine /tmp/face-engine \
    && chmod 0700 /var/lib/face-engine /tmp/face-engine
COPY --from=builder /opt/venv /opt/venv
ENV PATH=/opt/venv/bin:$PATH \
    PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    OMP_NUM_THREADS=1 \
    OMP_DYNAMIC=FALSE \
    OPENBLAS_NUM_THREADS=1 \
    MKL_NUM_THREADS=1 \
    MKL_DYNAMIC=FALSE \
    BLIS_NUM_THREADS=1 \
    NUMBA_CACHE_DIR=/var/cache/face-engine/numba \
    MPLCONFIGDIR=/var/cache/face-engine/mpl \
    FACE_ENGINE_DATA_DIR=/var/lib/face-engine \
    FACE_ENGINE_TEMP_DIR=/tmp/face-engine \
    FACE_ENGINE_CACHE_DIR=/var/cache/face-engine \
    FACE_ENGINE_FLAME_MODEL_PATH=/models/flame/flame2023_Open.pkl \
    FACE_ENGINE_BUILTIN_DIR=/models/builtin \
    FACE_ENGINE_ANATOMY_DIR=/models/anatomy
USER 10001:10001
# Compile the Numba kernels into the image's cache so the first job does not pay for it.
RUN python -c "from face_engine.render.raster import warm_up; warm_up(); \
import numpy as np; from face_engine.texture.kernels import project_texels as k; \
z=np.zeros((1,1),np.float32); k(np.zeros(1,np.int64),np.zeros(1,np.int64),np.zeros((1,3),np.int64), \
np.full((1,3),1/3),np.zeros((3,3)),np.zeros((3,3)),1.0,1.0,0.0,0.0,1,1,z,1.0,0.004,0.1,z.copy(),z.copy(),z.copy())"
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=180s --retries=3 \
    CMD python -c "import urllib.request,sys; sys.exit(0 if urllib.request.urlopen('http://127.0.0.1:8080/healthz', timeout=4).status == 200 else 1)"
ENTRYPOINT ["face-engine"]
CMD ["serve", "--host", "0.0.0.0", "--port", "8080"]
