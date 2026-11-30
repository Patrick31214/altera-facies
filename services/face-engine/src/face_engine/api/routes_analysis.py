"""Synchronous, CPU-only analyses: Photo AI (quality checks, landmarks, proportions) and the dynamic wrinkle scale.

Both are cheap (no job), deterministic, limited to FACE_ENGINE_MAX_PHOTO_MB per photo and to
FACE_ENGINE_TENANT_MAX_SYNC concurrent analyses per organisation (429 tenant_limit_reached beyond it).
"""

from __future__ import annotations

import time
from typing import Annotated, Any

from fastapi import FastAPI, File, Form, Request, UploadFile
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import JSONResponse

from face_engine.analysis.photo import EXPRESSION_VIEWS, VIEWS, analyse_photo
from face_engine.analysis.wrinkles import WrinklePhotoError, analyse_wrinkles
from face_engine.api.schemas import ErrorResponse, PhotoAnalysisResponse, WrinkleAnalysisResponse
from face_engine.api.state import EngineState, locale_of, require_org, state_of
from face_engine.imaging import ImageDecodeError
from face_engine.jobs.manager import EngineError

COMMON_ERRORS: dict[int | str, dict[str, Any]] = {
    413: {"model": ErrorResponse, "description": "photo_too_large (per-photo limit, 25 MB by default)"},
    429: {
        "model": ErrorResponse,
        "description": "tenant_limit_reached (concurrent analyses per organisation)",
    },
}


async def _read_photo(upload: UploadFile, name: str, state: EngineState) -> bytes:
    limit = state.settings.max_photo_bytes
    chunks: list[bytes] = []
    size = 0
    while chunk := await upload.read(1024 * 1024):
        size += len(chunk)
        if size > limit:
            raise EngineError(
                "photo_too_large",
                413,
                details={"photo": name},
                photo=name,
                limitMb=state.settings.max_photo_mb,
            )
        chunks.append(chunk)
    return b"".join(chunks)


def register_analysis_routes(app: FastAPI) -> None:
    @app.post(
        "/v1/photo-analysis",
        response_model=PhotoAnalysisResponse,
        summary="Photo AI: quality checks, pose, landmarks, alignment and proportions of one photo",
        responses={
            **COMMON_ERRORS,
            400: {"model": ErrorResponse, "description": "invalid_request, photo_unreadable"},
        },
    )
    async def photo_analysis(
        request: Request,
        orgId: Annotated[str, Form(description="Organisation (tenant) UUID.")],
        view: Annotated[str, Form(description="front | left | right | frown | raise_brows | smile | squint")],
        photo: Annotated[UploadFile, File(description="JPEG, PNG or HEIC.")],
    ) -> JSONResponse:
        state = state_of(request)
        org = require_org(orgId)
        if view not in VIEWS:
            raise EngineError("invalid_request", 400)
        data = await _read_photo(photo, "photo", state)
        locale = locale_of(request)
        started = time.monotonic()
        with state.limiter.slot(org):
            try:
                result = await run_in_threadpool(analyse_photo, view, data, locale)
            except ImageDecodeError as exc:
                raise EngineError("photo_unreadable", 400, details={"photo": "photo"}, photo="photo") from exc
        state.sync_seconds.labels("photo_analysis").inc(time.monotonic() - started)
        return JSONResponse(result)

    @app.post(
        "/v1/wrinkle-analysis",
        response_model=WrinkleAnalysisResponse,
        summary="Face AI: dynamic wrinkle scale (0-4) per region from a neutral and expression photos (estimate)",
        responses={
            **COMMON_ERRORS,
            400: {"model": ErrorResponse, "description": "invalid_request, photo_unreadable"},
            422: {"model": ErrorResponse, "description": "face_not_found (details.photo names the photo)"},
        },
    )
    async def wrinkle_analysis(
        request: Request,
        orgId: Annotated[str, Form(description="Organisation (tenant) UUID.")],
        neutral: Annotated[UploadFile, File(description="Neutral frontal photo.")],
        frown: Annotated[UploadFile | None, File(description="Frowning (glabella).")] = None,
        raise_brows: Annotated[UploadFile | None, File(description="Raised brows (forehead).")] = None,
        smile: Annotated[
            UploadFile | None, File(description="Smile (periorbital, when no squint photo).")
        ] = None,
        squint: Annotated[UploadFile | None, File(description="Squint (periorbital).")] = None,
    ) -> JSONResponse:
        state = state_of(request)
        org = require_org(orgId)
        uploads = {"frown": frown, "raise_brows": raise_brows, "smile": smile, "squint": squint}
        if not any(uploads.values()):
            raise EngineError("invalid_request", 400)
        photos = {"neutral": await _read_photo(neutral, "neutral", state)}
        for name in EXPRESSION_VIEWS:
            up = uploads[name]
            if up is not None:
                photos[name] = await _read_photo(up, name, state)
        locale = locale_of(request)
        started = time.monotonic()
        with state.limiter.slot(org):
            try:
                result = await run_in_threadpool(analyse_wrinkles, photos, locale)
            except WrinklePhotoError as exc:
                if exc.reason == "unreadable":
                    raise EngineError(
                        "photo_unreadable", 400, details={"photo": exc.photo}, photo=exc.photo
                    ) from exc
                raise EngineError(
                    "face_not_found", 422, details={"photo": exc.photo}, photo=exc.photo
                ) from exc
        state.sync_seconds.labels("wrinkle_analysis").inc(time.monotonic() - started)
        return JSONResponse(result)
