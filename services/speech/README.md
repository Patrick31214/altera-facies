# speech

Speech-to-text for **Voice Clinic**: a professional dictates the session record, the platform's worker sends
the audio here, and the service answers the transcript with segments and timings. It runs **OpenAI Whisper**
(MIT weights) through **faster-whisper / CTranslate2** on CPU with int8 quantisation, in Brazilian Portuguese,
English and Spanish. Audio never leaves our infrastructure.

Python 3.12 · FastAPI · faster-whisper 1.2 · `uv` with a committed lockfile · `mypy --strict` · `ruff`.

## Run it

```bash
cd services/speech
uv sync --frozen
uv run speech fetch-model --repo Systran/faster-whisper-small --dest ./models/whisper   # once, needs internet
SPEECH_ENV=development SPEECH_HMAC_KEY=$(openssl rand -hex 32) SPEECH_MODEL_DIR=./models/whisper \
  uv run speech serve --port 8090
```

Production image (non-root, uid 10001, pinned base image, the model baked in at build time):

```bash
docker build -t speech services/speech                     # downloads the model during the build only
docker run --env-file services/speech/.env -p 8090:8090 --read-only --tmpfs /tmp speech
```

The running service makes **no outbound connection**: the model is read from `SPEECH_MODEL_DIR`
(`HF_HUB_OFFLINE=1`, `local_files_only=True`). To use another model, mount a converted model directory
read-only over `/models/whisper` and set `SPEECH_MODEL_NAME`.

## API

| Method | Path | Auth | What |
|---|---|---|---|
| `POST` | `/v1/transcriptions/{language}` | HMAC (contracts.md §4) | The body is the audio file (WebM/Opus, Ogg, MP4/AAC, WAV, MP3). `language`: `pt-BR`, `en`, `es` or `auto`. |
| `GET` | `/health` | none | Liveness: `{status, model, ready, version}`. |
| `GET` | `/ready` | none | 200 once the model is loaded, 503 before. |

The OpenAPI document is committed as `openapi.json` (`uv run speech openapi`).

Response of a transcription:

```json
{
  "text": "Aplicado toxina A, quatro unidades na glabela…",
  "language": "pt", "languageProbability": 0.99,
  "durationSeconds": 42.1, "speechSeconds": 39.8,
  "segments": [{ "id": 0, "start": 0.0, "end": 4.2, "text": "Aplicado toxina A,", "avgLogprob": -0.21, "noSpeechProb": 0.01 }],
  "model": "whisper-small", "processingMs": 8120
}
```

Errors use the platform format `{"error": {"code", "message", "details", "requestId"}}` with messages in
pt-BR, en or es (`Accept-Language`): `missing_signature`, `invalid_signature`, `signature_expired`,
`replay_detected`, `query_not_allowed` (401/400); `payload_too_large` (413); `unsupported_media_type` (415);
`unsupported_language`, `audio_empty`, `audio_unreadable`, `audio_too_long` (422); `busy`, `not_ready` (503).

### Authentication (contracts.md §4, with this service's own key)

```
X-AF-Timestamp: <unix seconds>
X-AF-Signature: lowercase hex HMAC-SHA256(SPEECH_HMAC_KEY,
                timestamp + "\n" + METHOD + "\n" + path + "\n" + hex(sha256(body)))
```

Requests outside the ±300 s window and replays (the same signature inside the window) are refused. Query
strings are refused because the signature does not cover them: the language travels in the signed path.
`SPEECH_HMAC_KEY` (at least 32 characters) is set on this service and on the platform worker only.

## Privacy, limits and cost

- The audio body is held **in memory only** (bounded by `SPEECH_MAX_BODY_MB`), decoded in memory by PyAV and
  dropped when the response is sent; nothing is written to disk and the container runs with a read-only root
  filesystem. Logs carry sizes and timings, never audio or text.
- The worker deletes the stored audio permanently after the transcript is saved (with deletion evidence:
  hash, size, duration and time) and meters `speech.transcription` per audio second in the spend ledger.
  Nothing is transcribed by itself: a person starts every dictation.
- `SPEECH_MAX_AUDIO_SECONDS` (default 30 min) bounds one request; `SPEECH_MAX_CONCURRENCY` transcriptions run
  at once and `SPEECH_MAX_WAITING` may wait, beyond that the answer is 503 `busy` and the worker retries with
  backoff.

## Tests

```bash
uv run ruff check src tests && uv run ruff format --check src tests
uv run mypy --strict
uv run pytest -q
```

The API and authentication tests use a fake transcriber. `tests/test_real_model.py` runs the real model and is
skipped **only** when the model files are absent: point `SPEECH_TEST_MODEL_DIR` at a converted model (CI
downloads `Systran/faster-whisper-tiny` and installs `espeak-ng` to synthesise the spoken fixture).
