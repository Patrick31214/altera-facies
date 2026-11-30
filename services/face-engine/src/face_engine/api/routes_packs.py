"""Admin pack endpoints: verify (dry run), install and retire anatomy packs and built-in heads.

The platform API calls them for the Founder console and enforces who may; the HMAC middleware covers the raw ZIP.
"""

from __future__ import annotations

import logging
from pathlib import Path
from typing import Annotated, Any

from fastapi import FastAPI, Header, Request
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import JSONResponse

from face_engine.api.errors import error_payload
from face_engine.api.schemas import ErrorResponse, PackInstallResponse, PackReport, PackRetireResponse
from face_engine.api.state import EngineState, locale_of, request_id_of, spool_body, state_of
from face_engine.builtin.heads import BUILTIN_IDS, head_status
from face_engine.jobs.manager import EngineError
from face_engine.packs.store import PackInvalidError, PackNotInstalledError
from face_engine.packs.verify import KIND_ANATOMY, KIND_BUILTIN, KINDS

log = logging.getLogger(__name__)

ZIP_BODY: dict[str, Any] = {
    "requestBody": {
        "required": True,
        "content": {"application/zip": {"schema": {"type": "string", "format": "binary"}}},
        "description": "The pack archive (ZIP) exactly as `face-engine convert-anatomy/convert-head --zip` writes.",
    }
}
INVALID: dict[int | str, dict[str, Any]] = {
    409: {"model": ErrorResponse, "description": "pack_invalid: details hold the full verification report"}
}
TOO_LARGE: dict[int | str, dict[str, Any]] = {
    413: {"model": ErrorResponse, "description": "Archive larger than FACE_ENGINE_MAX_PACK_MB (512 MB)"}
}


def _head_id(model_id: str) -> str:
    if model_id not in BUILTIN_IDS:
        raise EngineError("invalid_request", 400)
    return model_id


async def _upload(request: Request, state: EngineState) -> Path:
    return await spool_body(request, state.settings.temp_dir / "packs", ".zip")


def _anatomy_status(state: EngineState) -> str:
    layers = state.ctx.info()["anatomy"]["layers"]
    return "installed" if any(i["status"] == "installed" for i in layers) else "not_installed"


def register_pack_routes(app: FastAPI) -> None:
    @app.post(
        "/v1/admin/packs/verify",
        response_model=PackReport,
        summary="Verify a pack archive (dry run, nothing is installed)",
        openapi_extra=ZIP_BODY,
        responses=TOO_LARGE,
    )
    async def verify_pack(
        request: Request,
        x_pack_kind: Annotated[
            str | None, Header(alias="X-Pack-Kind", description="anatomy | builtin_head")
        ] = None,
    ) -> JSONResponse:
        state = state_of(request)
        if x_pack_kind not in KINDS:
            raise EngineError("invalid_request", 400)
        archive = await _upload(request, state)
        try:
            res = await run_in_threadpool(state.ctx.store.verify, x_pack_kind, archive, state.ctx.model)
        finally:
            archive.unlink(missing_ok=True)
        return JSONResponse(res.to_json(locale_of(request)))

    async def _install(request: Request, kind: str, head_id: str | None) -> JSONResponse:
        state = state_of(request)
        locale = locale_of(request)
        archive = await _upload(request, state)
        try:
            res, sha = await run_in_threadpool(
                state.ctx.store.install, kind, archive, state.ctx.model, head_id=head_id
            )
        except PackInvalidError as exc:
            payload = error_payload(
                "pack_invalid", locale, request_id_of(request), details=exc.result.to_json(locale)
            )
            return JSONResponse(payload, status_code=409)
        finally:
            archive.unlink(missing_ok=True)
        await run_in_threadpool(state.refresh)
        log.warning(
            "pack installed",
            extra={"kind": kind, "id": res.ident, "sha256": sha, "requestId": request_id_of(request)},
        )
        return JSONResponse({**res.to_json(locale), "installed": True, "sha256": sha})

    @app.put(
        "/v1/admin/anatomy-pack",
        response_model=PackInstallResponse,
        summary="Install an anatomy pack (verified, atomic; the previous one is retired, never deleted)",
        openapi_extra=ZIP_BODY,
        responses={**INVALID, **TOO_LARGE},
    )
    async def install_anatomy(request: Request) -> JSONResponse:
        return await _install(request, KIND_ANATOMY, None)

    @app.put(
        "/v1/admin/builtin-heads/{modelId}",
        response_model=PackInstallResponse,
        summary="Install a built-in head (model_female | model_male)",
        openapi_extra=ZIP_BODY,
        responses={**INVALID, **TOO_LARGE},
    )
    async def install_builtin(request: Request, modelId: str) -> JSONResponse:
        return await _install(request, KIND_BUILTIN, _head_id(modelId))

    @app.post(
        "/v1/admin/anatomy-pack/retire",
        response_model=PackRetireResponse,
        summary="Retire the installed anatomy pack (moved to retired/, the mounted pack applies again)",
        responses={404: {"model": ErrorResponse, "description": "pack_not_installed"}},
    )
    async def retire_anatomy(request: Request) -> dict[str, Any]:
        state = state_of(request)
        try:
            name = await run_in_threadpool(state.ctx.store.retire, KIND_ANATOMY)
        except PackNotInstalledError as exc:
            raise EngineError("pack_not_installed", 404) from exc
        await run_in_threadpool(state.refresh)
        log.warning("anatomy pack retired", extra={"retiredAs": name, "requestId": request_id_of(request)})
        return {"kind": KIND_ANATOMY, "retired": True, "retiredAs": name, "status": _anatomy_status(state)}

    @app.post(
        "/v1/admin/builtin-heads/{modelId}/retire",
        response_model=PackRetireResponse,
        summary="Retire an installed built-in head",
        responses={404: {"model": ErrorResponse, "description": "pack_not_installed"}},
    )
    async def retire_builtin(request: Request, modelId: str) -> dict[str, Any]:
        state = state_of(request)
        head_id = _head_id(modelId)
        try:
            name = await run_in_threadpool(state.ctx.store.retire, KIND_BUILTIN, head_id=head_id)
        except PackNotInstalledError as exc:
            raise EngineError("pack_not_installed", 404) from exc
        await run_in_threadpool(state.refresh)
        log.warning("built-in head retired", extra={"headId": head_id, "retiredAs": name})
        status = head_status(state.ctx.store.builtin_location(head_id).root, head_id)
        return {"kind": KIND_BUILTIN, "headId": head_id, "retired": True, "retiredAs": name, "status": status}
