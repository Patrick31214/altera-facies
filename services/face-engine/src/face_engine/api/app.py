"""FastAPI application: async reconstruction jobs under /v1 (HMAC-authenticated), health, readiness, metrics."""

from __future__ import annotations

import hashlib
import logging
import re
import tempfile
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from datetime import datetime
from typing import Annotated, Any

from fastapi import FastAPI, File, Form, Header, Request, UploadFile
from fastapi.concurrency import run_in_threadpool
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse, PlainTextResponse, Response
from prometheus_client import generate_latest
from prometheus_client.exposition import CONTENT_TYPE_LATEST
from starlette.exceptions import HTTPException as StarletteHTTPException

from face_engine import __version__
from face_engine.api.auth import HmacAuthMiddleware
from face_engine.api.errors import error_payload
from face_engine.api.middleware import RequestContextMiddleware
from face_engine.api.routes_analysis import register_analysis_routes
from face_engine.api.routes_anatomy import register_anatomy_routes
from face_engine.api.routes_packs import register_pack_routes
from face_engine.api.schemas import (
    BuiltinModelsResponse,
    CancelAllResponse,
    EngineInfo,
    ErrorResponse,
    FilesResponse,
    IntakeRequest,
    IntakeResponse,
    JobView,
    LayersResponse,
)
from face_engine.api.state import EngineState, locale_of, request_id_of, require_org, state_of
from face_engine.builtin.heads import BUILTIN_IDS
from face_engine.config import Settings
from face_engine.i18n import t
from face_engine.ids import is_uuid
from face_engine.jobs.manager import EngineError, JobManager, JobRecord
from face_engine.jobs.worker import RESULT_SUMMARY
from face_engine.pipeline.dumps import dumps

log = logging.getLogger(__name__)

SOURCES = ("patient_photos", "patient_scan", *BUILTIN_IDS)
PHOTO_FIELDS = ("front", "left", "right")
ERRORS: dict[int | str, dict[str, Any]] = {
    400: {"model": ErrorResponse, "description": "Invalid request"},
    401: {"model": ErrorResponse, "description": "Missing, invalid, expired or replayed service signature"},
    404: {"model": ErrorResponse, "description": "Not found"},
}


_locale = locale_of
_request_id = request_id_of
_state = state_of


def _job_error(err: dict[str, Any] | None, locale: str) -> dict[str, Any] | None:
    if not err:
        return None
    code = str(err.get("code", "processing_failed"))
    details: dict[str, Any] = {}
    if code == "invalid_scan_package":
        reason = t(
            str(err.get("reasonKey", "scan.bad_manifest")), locale, **(err.get("params") or {"detail": ""})
        )
        message = t("error.invalid_scan_package", locale, reason=reason)
        details = {"reason": err.get("reasonKey")}
    elif code == "builtin_not_installed":
        message = t("error.builtin_not_installed", locale, **(err.get("params") or {"modelId": ""}))
    elif code == "quality_rejected":
        message = t("error.quality_rejected", locale)
        details = dict(err.get("details") or {})
    else:
        key = f"error.{code}"
        message = t(key if key in _KNOWN_JOB_ERRORS else "error.processing_failed", locale)
    return {"code": code, "message": message, "details": details}


_KNOWN_JOB_ERRORS = {
    "error.timeout",
    "error.cancelled",
    "error.engine_restarted",
    "error.processing_failed",
}


def _view(rec: JobRecord, locale: str) -> dict[str, Any]:
    base = f"/v1/reconstructions/{rec.id}"
    return {
        "jobId": rec.id,
        "orgId": rec.org_id,
        "source": rec.source,
        "status": rec.status,
        "createdAt": rec.created_at,
        "startedAt": rec.started_at,
        "finishedAt": rec.finished_at,
        "progress": rec.progress,
        "error": _job_error(rec.error, locale),
        "usage": rec.usage,
        "resultExpired": rec.result_expired,
        "statusUrl": base,
        "resultUrl": f"{base}/result",
    }


_require_org = require_org
PACK_UPLOAD_PATH = re.compile(r"^/v1/admin/(packs/verify|anatomy-pack|builtin-heads/[^/]+)$")


def create_app(settings: Settings | None = None, *, manager: JobManager | None = None) -> FastAPI:
    """Build the app. With `settings=None` the app is only good for exporting the OpenAPI document."""

    @asynccontextmanager
    async def lifespan(app: FastAPI) -> AsyncIterator[None]:
        if settings is None:
            yield
            return
        from face_engine.runtime import load_context  # noqa: PLC0415 - heavy imports only when serving

        settings.temp_dir.mkdir(parents=True, exist_ok=True, mode=0o700)
        tempfile.tempdir = str(settings.temp_dir)
        ctx = load_context(settings)  # fails fast (clear error naming a missing model file)
        mgr = manager or JobManager(settings)
        mgr.start()
        app.state.engine = EngineState(settings, mgr, ctx.info(), ctx)
        try:
            yield
        finally:
            mgr.stop()

    app = FastAPI(
        title="face-engine",
        version=__version__,
        description=(
            "3D face engine: 1-3 photos or an iPhone TrueDepth scan package (.afscan) become the patient's head on "
            "the FLAME 2023 Open topology, with texture, measurements, 3D landmarks and anatomy layers. "
            "Every /v1 request is authenticated with the service HMAC (contracts.md section 4)."
        ),
        lifespan=lifespan,
        openapi_url="/v1/openapi.json",
        docs_url=None,
        redoc_url=None,
        responses=ERRORS,
    )

    @app.exception_handler(EngineError)
    async def engine_error(request: Request, exc: EngineError) -> JSONResponse:
        payload = error_payload(
            exc.code,
            _locale(request),
            _request_id(request),
            message_key=exc.message_key,
            details=exc.details,
            **exc.params,
        )
        return JSONResponse(payload, status_code=exc.status)

    @app.exception_handler(RequestValidationError)
    async def validation_error(request: Request, exc: RequestValidationError) -> JSONResponse:
        fields = [".".join(str(p) for p in e.get("loc", ())) for e in exc.errors()]
        payload = error_payload(
            "invalid_request", _locale(request), _request_id(request), details={"fields": fields}
        )
        return JSONResponse(payload, status_code=400)

    @app.exception_handler(StarletteHTTPException)
    async def http_error(request: Request, exc: StarletteHTTPException) -> JSONResponse:
        code = {404: "not_found", 405: "method_not_allowed"}.get(exc.status_code, "invalid_request")
        return JSONResponse(
            error_payload(code, _locale(request), _request_id(request)), status_code=exc.status_code
        )

    @app.exception_handler(Exception)
    async def internal_error(request: Request, exc: Exception) -> JSONResponse:
        log.error("unhandled error", exc_info=exc, extra={"requestId": _request_id(request)})
        return JSONResponse(
            error_payload("internal", _locale(request), _request_id(request)), status_code=500
        )

    @app.post(
        "/v1/reconstructions",
        status_code=202,
        response_model=JobView,
        summary="Submit a reconstruction",
        responses={
            200: {
                "model": JobView,
                "description": "Idempotent replay: the job created earlier with this key",
            },
            409: {"model": ErrorResponse, "description": "Idempotency key reused with different content"},
            413: {"model": ErrorResponse, "description": "Upload larger than 150 MB"},
            429: {"model": ErrorResponse, "description": "Organisation limit reached"},
            503: {"model": ErrorResponse, "description": "Intake paused by the Founder"},
        },
    )
    async def submit(
        request: Request,
        orgId: Annotated[str, Form(description="Organisation (tenant) UUID; covered by the body signature.")],
        source: Annotated[str, Form(description="patient_photos | patient_scan | model_female | model_male")],
        front: Annotated[UploadFile | None, File(description="Front photo (JPEG, PNG or HEIC).")] = None,
        left: Annotated[UploadFile | None, File(description="Left-side photo, about 45 degrees.")] = None,
        right: Annotated[UploadFile | None, File(description="Right-side photo, about 45 degrees.")] = None,
        scan: Annotated[UploadFile | None, File(description="Scan package v1 (.afscan).")] = None,
        idempotency_key: Annotated[str | None, Header(alias="Idempotency-Key", max_length=128)] = None,
    ) -> Response:
        state = _state(request)
        locale = _locale(request)
        if not is_uuid(orgId) or source not in SOURCES:
            raise EngineError("invalid_request", 400)
        photos = {
            name: f for name, f in (("front", front), ("left", left), ("right", right)) if f is not None
        }
        if source == "patient_photos" and ("front" not in photos or scan is not None):
            raise EngineError("invalid_request", 400)
        if source == "patient_scan" and (scan is None or photos):
            raise EngineError("invalid_request", 400)
        if source in BUILTIN_IDS and (scan is not None or photos):
            raise EngineError("invalid_request", 400)
        mgr = state.manager
        job_id, input_dir = mgr.new_input_dir()
        try:
            h = hashlib.sha256(f"{orgId.lower()}\n{source}\n".encode())
            inputs: dict[str, Any] = {}
            uploads = sorted(photos.items()) + ([("scan", scan)] if scan is not None else [])
            for name, upload in uploads:
                assert upload is not None
                target = input_dir / (f"{name}.bin" if name != "scan" else "scan.afscan")
                fh = hashlib.sha256()
                with target.open("wb") as out:
                    while chunk := await upload.read(1024 * 1024):
                        fh.update(chunk)
                        out.write(chunk)
                h.update(f"{name}:{fh.hexdigest()}\n".encode())
                if name == "scan":
                    inputs["scan"] = target.name
                else:
                    inputs.setdefault("photos", {})[name] = target.name
        except BaseException:
            mgr.discard_input_dir(job_id)
            raise
        rec, created = mgr.submit(
            job_id=job_id,
            org_id=orgId.lower(),
            source=source,
            locale=locale,
            inputs=inputs,
            request_sha256=h.hexdigest(),
            idempotency_key=idempotency_key,
        )
        return JSONResponse(_view(rec, locale), status_code=202 if created else 200)

    @app.get("/v1/reconstructions/{jobId}", response_model=JobView, summary="Job status")
    async def status(
        request: Request, jobId: str, x_org_id: Annotated[str | None, Header(alias="X-Org-Id")] = None
    ) -> dict[str, Any]:
        rec = _state(request).manager.get(jobId, _require_org(x_org_id))
        return _view(rec, _locale(request))

    @app.post("/v1/reconstructions/{jobId}/cancel", response_model=JobView, summary="Cancel a job")
    async def cancel(
        request: Request, jobId: str, x_org_id: Annotated[str | None, Header(alias="X-Org-Id")] = None
    ) -> dict[str, Any]:
        rec = _state(request).manager.cancel(jobId, _require_org(x_org_id))
        return _view(rec, _locale(request))

    @app.get(
        "/v1/reconstructions/{jobId}/result",
        response_model=FilesResponse,
        summary="Result summary and file list",
        responses={409: {"model": ErrorResponse}, 410: {"model": ErrorResponse}},
    )
    async def result(
        request: Request, jobId: str, x_org_id: Annotated[str | None, Header(alias="X-Org-Id")] = None
    ) -> Response:
        mgr = _state(request).manager
        rec = mgr.get(jobId, _require_org(x_org_id))
        summary = mgr.read_result(rec, RESULT_SUMMARY)
        files = [{**f, "url": f"/v1/reconstructions/{rec.id}/files/{f['name']}"} for f in rec.files]
        body = b'{"files":' + dumps(files) + b',"jobId":' + dumps(rec.id) + b',"result":' + summary + b"}"
        return Response(body, media_type="application/json")

    @app.get(
        "/v1/reconstructions/{jobId}/files/{name:path}",
        summary="Download one result file",
        response_class=Response,
        responses={
            200: {
                "content": {
                    "model/gltf-binary": {},
                    "application/json": {},
                    "image/png": {},
                    "application/octet-stream": {},
                }
            },
            409: {"model": ErrorResponse},
            410: {"model": ErrorResponse},
        },
    )
    async def file(
        request: Request,
        jobId: str,
        name: str,
        x_org_id: Annotated[str | None, Header(alias="X-Org-Id")] = None,
    ) -> Response:
        mgr = _state(request).manager
        rec = mgr.get(jobId, _require_org(x_org_id))
        entry = next((f for f in rec.files if f["name"] == name), None)
        if entry is None:
            raise EngineError("file_not_found", 404)
        data = mgr.read_result(rec, name)
        return Response(
            data,
            media_type=entry["contentType"],
            headers={"ETag": f'"{entry["sha256"]}"', "X-Content-SHA256": entry["sha256"]},
        )

    @app.get("/v1/anatomy/layers", response_model=LayersResponse, summary="Anatomy layer availability")
    async def layers(request: Request) -> dict[str, Any]:
        state = _state(request)
        await run_in_threadpool(state.refresh)
        info = state.info["anatomy"]
        from face_engine.anatomy.pack import layer_statuses  # noqa: PLC0415

        statuses = {i["id"]: i["status"] for i in info["layers"]}
        items = [
            {**item, "status": statuses[item["id"]]} for item in layer_statuses(None, locale=_locale(request))
        ]
        return {"items": items, "nextCursor": None, "pack": info["pack"], "sha256": info["sha256"]}

    @app.get("/v1/builtin-models", response_model=BuiltinModelsResponse, summary="Built-in reference heads")
    async def builtin_models(request: Request) -> dict[str, Any]:
        state = _state(request)
        await run_in_threadpool(state.refresh)
        return {"items": state.ctx.builtin_models(_locale(request)), "nextCursor": None}

    @app.get("/v1/engine", response_model=EngineInfo, summary="Engine, model and limits")
    async def engine(request: Request) -> dict[str, Any]:
        state = _state(request)
        await run_in_threadpool(state.refresh)
        s = state.settings
        return {
            "version": __version__,
            **{k: state.info[k] for k in ("model", "device", "anatomy", "builtinModels", "textureSize")},
            "limits": {
                "workers": s.workers,
                "tenantMaxRunning": s.tenant_max_running,
                "tenantMaxQueued": s.tenant_max_queued,
                "jobTimeoutS": s.job_timeout_s,
                "resultTtlS": s.result_ttl_s,
                "maxUploadMb": s.max_upload_mb,
                "maxPackMb": s.max_pack_mb,
                "maxPhotoMb": s.max_photo_mb,
                "tenantMaxSync": s.tenant_max_sync,
            },
            "intakePaused": state.manager.paused,
            "queue": state.manager.queue_stats(),
        }

    @app.post(
        "/v1/admin/intake",
        response_model=IntakeResponse,
        summary="Pause or resume new jobs (Founder control)",
    )
    async def intake(request: Request, body: IntakeRequest) -> dict[str, Any]:
        mgr = _state(request).manager
        mgr.set_paused(body.paused)
        log.warning("intake changed", extra={"paused": body.paused, "requestId": _request_id(request)})
        return {"paused": mgr.paused}

    @app.post(
        "/v1/admin/cancel-all", response_model=CancelAllResponse, summary="Stop every queued and running job"
    )
    async def cancel_all(request: Request) -> dict[str, Any]:
        n = _state(request).manager.cancel_all()
        log.warning("all jobs cancelled", extra={"count": n, "requestId": _request_id(request)})
        return {"cancelled": n}

    register_pack_routes(app)
    register_anatomy_routes(app)
    register_analysis_routes(app)

    @app.get("/healthz", include_in_schema=False)
    async def healthz() -> dict[str, str]:
        return {"status": "ok", "time": datetime.now().astimezone().isoformat()}

    @app.get("/readyz", include_in_schema=False)
    async def readyz(request: Request) -> JSONResponse:
        state: EngineState | None = getattr(request.app.state, "engine", None)
        ready = state is not None and state.manager.ready
        return JSONResponse({"ready": ready}, status_code=200 if ready else 503)

    @app.get("/metrics", include_in_schema=False)
    async def metrics(request: Request) -> PlainTextResponse:
        state: EngineState | None = getattr(request.app.state, "engine", None)
        data = generate_latest(state.registry) if state is not None else b""
        return PlainTextResponse(data, media_type=CONTENT_TYPE_LATEST)

    if settings is not None:
        app.add_middleware(
            HmacAuthMiddleware,
            key=settings.hmac_key_bytes,
            window_s=settings.signature_window_s,
            max_body_bytes=settings.max_upload_bytes,
            spool_dir=str(settings.temp_dir),
            body_limit=lambda method, path: (
                settings.max_pack_bytes
                if method in ("POST", "PUT") and PACK_UPLOAD_PATH.match(path)
                else settings.max_upload_bytes
            ),
        )
    app.add_middleware(RequestContextMiddleware)
    return app
