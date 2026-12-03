# Third-party components of `services/speech`

Every model, library and tool shipped in the speech service image, with its licence. All allow commercial use.

## Model

| Component | Source | Licence | Notes |
|---|---|---|---|
| OpenAI Whisper weights (default size: small; tests: tiny) | https://github.com/openai/whisper | MIT | The weights and code are MIT-licensed by OpenAI. |
| CTranslate2 conversion `Systran/faster-whisper-small` (and `-tiny` in CI) | https://huggingface.co/Systran | MIT | Format conversion of the MIT weights; downloaded only while building the image (or in CI), never at runtime. |

No dataset is shipped. Audio from clinics is never used for training and never leaves our infrastructure.

## Python runtime dependencies (locked in `uv.lock`)

| Package | Version | Licence |
|---|---|---|
| faster-whisper | 1.2.1 | MIT |
| ctranslate2 | 4.9.1 | MIT |
| av (PyAV; wheels bundle FFmpeg libraries built under the LGPL-2.1+, dynamically linked) | 15.1.0 | BSD-3-Clause (FFmpeg: LGPL-2.1-or-later) |
| tokenizers | 0.23.3 | Apache-2.0 |
| onnxruntime (Silero VAD inside faster-whisper) | 1.32.0 | MIT |
| Silero VAD model (bundled in faster-whisper) | v5/v6 | MIT |
| huggingface-hub (build-time download only; offline at runtime) | 2.5.0 | Apache-2.0 |
| hf-xet | 1.8.0 | Apache-2.0 |
| numpy | 2.5.5 | BSD-3-Clause (and 0BSD, MIT, Zlib, CC0-1.0 parts) |
| fastapi | 0.165.0 | MIT |
| starlette | 1.10.0 | BSD-3-Clause |
| uvicorn | 0.55.0 | BSD-3-Clause |
| pydantic / pydantic-core | 2.14.4 / 2.50.5 | MIT |
| pydantic-settings | 2.16.3 | MIT |
| python-dotenv | 1.2.4 | BSD-3-Clause |
| anyio | 4.16.0 | MIT |
| h11 | 0.16.0 | MIT |
| click | 8.5.1 | BSD-3-Clause |
| annotated-types / annotated-doc | 0.8.0 / 0.0.7 | MIT |
| typing-extensions | 4.16.0 | PSF-2.0 |
| typing-inspection | 0.4.5 | MIT |
| opentelemetry-api | 1.45.2 | Apache-2.0 |
| tqdm | 4.70.1 | MPL-2.0 AND MIT |
| pyyaml | 6.0.4 | MIT |
| filelock | 4.3.2 | MIT |
| fsspec | 2026.9.0 | BSD-3-Clause |
| packaging | 26.4 | Apache-2.0 OR BSD-2-Clause |
| flatbuffers | 25.12.19 | Apache-2.0 |
| protobuf | 7.36.2 | BSD-3-Clause |
| idna | 3.20 | BSD-3-Clause |
| httpx2 / httpcore2 / httpx2-jsfetch | 2.16.2 / 2.16.2 / 1.0 | BSD-3-Clause |
| truststore | 0.10.5 | MIT |

## Development and CI only (not in the image)

| Tool | Licence |
|---|---|
| pytest, pytest-cov | MIT |
| httpx (test client) | BSD-3-Clause |
| mypy | MIT |
| ruff | MIT |
| espeak-ng (synthesises the spoken test fixture in CI; never shipped) | GPL-3.0-or-later (used as a separate tool, not linked or distributed) |
| Base image `python:3.12.12-slim-bookworm` | PSF-2.0 (Python), Debian packages under their own free licences |
