"""The HTTP API.

- `POST /v1/transcriptions/{language}` (HMAC-signed, contracts.md §4): the body is the audio file itself
  (WebM/Opus, Ogg, MP4/AAC, WAV or MP3); `language` is `pt-BR`, `en`, `es` or `auto`. Answers the transcript
  with segments and timings. The audio stays in memory and is dropped when the response is sent.
- `GET /health` (liveness) and `GET /ready` (the model is loaded): no signature, no data.

Only the platform's worker calls this service, over the private network. The service makes no outbound
connection: the model is read from a local directory.
"""

from __future__ import annotations

import asyncio
import logging
import time
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from typing import Any

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from starlette.concurrency import run_in_threadpool
from starlette.exceptions import HTTPException as StarletteHTTPException

from speech import __version__
from speech.auth import HmacAuthMiddleware
from speech.config import Settings
from speech.errors import SpeechError, error_payload, negotiate_locale
from speech.schemas import Health, Segment, TranscriptionResult
from speech.transcriber import LANGUAGES, Transcriber, WhisperTranscriber

log = logging.getLogger("speech.api")

ACCEPTED_TYPES = {
    "audio/webm",
    "video/webm",
    "audio/ogg",
    "audio/wav",
    "audio/x-wav",
    "audio/wave",
    "audio/mp4",
    "audio/m4a",
    "audio/x-m4a",
    "audio/aac",
    "audio/mpeg",
    "application/octet-stream",
}


class Gate:
    """Limits concurrent transcriptions; beyond the waiting room the caller gets 503 busy (and retries)."""

    def __init__(self, running: int, waiting: int) -> None:
        self._semaphore = asyncio.Semaphore(running)
        self._capacity = running + waiting
        self._inside = 0

    @asynccontextmanager
    async def slot(self) -> AsyncIterator[None]:
        if self._inside >= self._capacity:
            raise SpeechError(503, "busy")
        self._inside += 1
        try:
            async with self._semaphore:
                yield
        finally:
            self._inside -= 1


def build_transcriber(settings: Settings) -> WhisperTranscriber:
    return WhisperTranscriber(
        settings.model_dir,
        model_name=settings.model_name,
        compute_type=settings.compute_type.value,
        cpu_threads=settings.cpu_threads,
        workers=settings.max_concurrency,
        beam_size=settings.beam_size,
        vad_filter=settings.vad_filter,
        max_audio_seconds=settings.max_audio_seconds,
    )


def create_app(settings: Settings, transcriber: Transcriber | None = None) -> FastAPI:
    engine: Transcriber = transcriber if transcriber is not None else build_transcriber(settings)

    @asynccontextmanager
    async def lifespan(_app: FastAPI) -> AsyncIterator[None]:
        if isinstance(engine, WhisperTranscriber) and not engine.ready():
            await run_in_threadpool(engine.load)
        yield

    app = FastAPI(
        title="Speech",
        version=__version__,
        description="Speech-to-text for Voice Clinic (Whisper on our own servers).",
        lifespan=lifespan,
        docs_url=None,
        redoc_url=None,
    )
    gate = Gate(settings.max_concurrency, settings.max_waiting)

    def locale_of(request: Request) -> str:
        return negotiate_locale(request.headers.get("accept-language"))

    def request_id(request: Request) -> str:
        state: dict[str, Any] = request.scope.get("state", {})
        return str(state.get("request_id", ""))

    @app.exception_handler(SpeechError)
    async def speech_error(request: Request, exc: SpeechError) -> JSONResponse:
        body = error_payload(exc.code, locale_of(request), request_id(request), exc.details, **exc.params)
        return JSONResponse(body, status_code=exc.status, headers={"x-request-id": request_id(request)})

    @app.exception_handler(RequestValidationError)
    async def validation_error(request: Request, exc: RequestValidationError) -> JSONResponse:
        fields = {".".join(str(p) for p in e["loc"]): e["type"] for e in exc.errors()}
        body = error_payload("validation_failed", locale_of(request), request_id(request), {"fields": fields})
        return JSONResponse(body, status_code=422)

    @app.exception_handler(StarletteHTTPException)
    async def http_error(request: Request, exc: StarletteHTTPException) -> JSONResponse:
        code = "not_found" if exc.status_code == 404 else "validation_failed"
        body = error_payload(code, locale_of(request), request_id(request))
        return JSONResponse(body, status_code=exc.status_code)

    @app.exception_handler(Exception)
    async def unexpected(request: Request, exc: Exception) -> JSONResponse:
        log.error("unexpected error", extra={"error_type": type(exc).__name__})
        body = error_payload("internal", locale_of(request), request_id(request))
        return JSONResponse(body, status_code=500)

    @app.get("/health", response_model=Health)
    async def health() -> Health:
        return Health(status="ok", model=engine.model_name, ready=engine.ready(), version=__version__)

    @app.get(
        "/ready", response_model=Health, responses={503: {"description": "The model is not loaded yet."}}
    )
    async def ready() -> Health | JSONResponse:
        payload = Health(
            status="ok" if engine.ready() else "loading",
            model=engine.model_name,
            ready=engine.ready(),
            version=__version__,
        )
        if not engine.ready():
            return JSONResponse(payload.model_dump(), status_code=503)
        return payload

    @app.post(
        "/v1/transcriptions/{language}",
        response_model=TranscriptionResult,
        responses={
            401: {"description": "Missing, invalid, expired or replayed signature."},
            413: {"description": "Audio larger than SPEECH_MAX_BODY_MB."},
            415: {"description": "Not an audio content type."},
            422: {"description": "Empty, unreadable or too long audio; unsupported language."},
            503: {"description": "Busy or the model is not ready (retry later)."},
        },
    )
    async def transcribe(language: str, request: Request) -> TranscriptionResult:
        if language not in LANGUAGES:
            raise SpeechError(422, "unsupported_language", details={"supported": sorted(LANGUAGES)})
        content_type = request.headers.get("content-type", "").split(";")[0].strip().lower()
        if content_type not in ACCEPTED_TYPES:
            raise SpeechError(415, "unsupported_media_type", details={"contentType": content_type})
        state: dict[str, Any] = request.scope["state"]
        audio: bytes = state.pop("body", b"")
        if not audio:
            raise SpeechError(422, "audio_empty")
        if not engine.ready():
            raise SpeechError(503, "not_ready")
        started = time.monotonic()
        async with gate.slot():
            result = await run_in_threadpool(engine.transcribe, audio, LANGUAGES[language])
        del audio
        elapsed = int((time.monotonic() - started) * 1000)
        # Never log the transcript: only sizes and timings.
        log.info(
            "transcribed",
            extra={"seconds": result.duration_seconds, "segments": len(result.segments), "ms": elapsed},
        )
        return TranscriptionResult(
            text=result.text,
            language=result.language,
            languageProbability=result.language_probability,
            durationSeconds=result.duration_seconds,
            speechSeconds=result.speech_seconds,
            segments=[
                Segment(
                    id=s.id,
                    start=s.start,
                    end=s.end,
                    text=s.text,
                    avgLogprob=s.avg_logprob,
                    noSpeechProb=s.no_speech_prob,
                )
                for s in result.segments
            ],
            model=engine.model_name,
            processingMs=elapsed,
        )

    app.add_middleware(
        HmacAuthMiddleware,
        key=settings.key_bytes,
        window_s=settings.signature_window_s,
        max_body_bytes=settings.max_body_bytes,
    )
    return app
