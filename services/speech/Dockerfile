# syntax=docker/dockerfile:1.7
# Speech-to-text service: multi-stage, non-root, pinned base image. The Whisper model is downloaded while the
# image is BUILT and baked in read-only; the running container makes no outbound connection.

ARG PYTHON_IMAGE=python:3.12.12-slim-bookworm

FROM ${PYTHON_IMAGE} AS builder
ENV UV_COMPILE_BYTECODE=1 \
    UV_LINK_MODE=copy \
    UV_PYTHON_DOWNLOADS=never \
    UV_PROJECT_ENVIRONMENT=/opt/venv \
    PIP_DISABLE_PIP_VERSION_CHECK=1
RUN pip install --no-cache-dir uv==0.11.32
WORKDIR /src
COPY pyproject.toml uv.lock README.md ./
RUN uv sync --frozen --no-dev --no-install-project
COPY src ./src
RUN uv sync --frozen --no-dev --no-editable

FROM builder AS model
# CTranslate2 conversion of OpenAI Whisper (MIT). Pin the revision for reproducible images:
#   docker build --build-arg SPEECH_MODEL_REVISION=<commit sha> …
ARG SPEECH_MODEL_REPO=Systran/faster-whisper-small
ARG SPEECH_MODEL_REVISION=main
RUN /opt/venv/bin/speech fetch-model --repo "${SPEECH_MODEL_REPO}" --revision "${SPEECH_MODEL_REVISION}" --dest /models/whisper \
    && rm -rf /models/whisper/.cache

FROM ${PYTHON_IMAGE} AS runtime
ARG SPEECH_MODEL_NAME=whisper-small
RUN groupadd --system --gid 10001 speech \
    && useradd --system --uid 10001 --gid speech --home-dir /nonexistent --shell /usr/sbin/nologin speech
COPY --from=builder /opt/venv /opt/venv
COPY --from=model --chown=root:root --chmod=0755 /models/whisper /models/whisper
ENV PATH=/opt/venv/bin:$PATH \
    PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    HF_HUB_OFFLINE=1 \
    HF_HUB_DISABLE_TELEMETRY=1 \
    OMP_NUM_THREADS=1 \
    SPEECH_MODEL_DIR=/models/whisper \
    SPEECH_MODEL_NAME=${SPEECH_MODEL_NAME} \
    SPEECH_PORT=8090
USER 10001:10001
EXPOSE 8090
HEALTHCHECK --interval=30s --timeout=5s --start-period=120s --retries=3 \
    CMD python -c "import urllib.request,sys; sys.exit(0 if urllib.request.urlopen('http://127.0.0.1:8090/ready', timeout=4).status == 200 else 1)"
ENTRYPOINT ["speech"]
CMD ["serve"]
