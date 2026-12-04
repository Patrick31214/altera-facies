"""AR layer packs for the web AR mirror (`mediapipe_face_v1`)."""

from __future__ import annotations

import hashlib
import time
from typing import Annotated

from fastapi import FastAPI, Header, Request
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import Response

from face_engine.anatomy.ar_pack import UV_LAYOUT, LayerNotInstalledError
from face_engine.anatomy.pack import LAYER_IDS
from face_engine.api.schemas import ErrorResponse
from face_engine.api.state import state_of
from face_engine.jobs.manager import EngineError


def register_anatomy_routes(app: FastAPI) -> None:
    @app.get(
        f"/v1/anatomy/ar-packs/{UV_LAYOUT}/{{layerId}}",
        summary="AR layer pack (ZIP) for the web AR mirror's MediaPipe face mesh",
        response_class=Response,
        responses={
            200: {
                "content": {"application/zip": {"schema": {"type": "string", "format": "binary"}}},
                "description": "pack.json + texture.png (+ ids.png for muscles). ETag = SHA-256 of the ZIP.",
            },
            304: {"description": "Not modified (If-None-Match matched the ETag)"},
            404: {"model": ErrorResponse, "description": "layer_not_installed"},
        },
    )
    async def ar_pack(
        request: Request,
        layerId: str,
        if_none_match: Annotated[str | None, Header(alias="If-None-Match")] = None,
    ) -> Response:
        state = state_of(request)
        if layerId not in LAYER_IDS:
            raise EngineError("invalid_request", 400)
        await run_in_threadpool(state.refresh)
        pack = state.ctx.anatomy
        if pack is None or layerId not in pack.layers:
            raise EngineError("layer_not_installed", 404, layerId=layerId)
        started = time.monotonic()
        try:
            data = await run_in_threadpool(
                state.ar_cache.get, state.ctx.assets, pack, layerId, state.settings.ar_texture_size
            )
        except LayerNotInstalledError as exc:
            raise EngineError("layer_not_installed", 404, layerId=layerId) from exc
        state.sync_seconds.labels("ar_pack").inc(time.monotonic() - started)
        sha = hashlib.sha256(data).hexdigest()
        etag = f'"{sha}"'
        if if_none_match is not None and etag in [v.strip() for v in if_none_match.split(",")]:
            return Response(status_code=304, headers={"ETag": etag})
        return Response(
            data,
            media_type="application/zip",
            headers={
                "ETag": etag,
                "X-Content-SHA256": sha,
                "Content-Disposition": f'attachment; filename="{UV_LAYOUT}-{layerId}.zip"',
            },
        )
