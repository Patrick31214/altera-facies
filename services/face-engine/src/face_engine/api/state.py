"""Process-wide API state (job manager, engine context, metrics) and request helpers shared by the routers."""

from __future__ import annotations

import contextlib
import tempfile
import threading
from collections.abc import Iterator
from dataclasses import dataclass, field
from pathlib import Path
from typing import TYPE_CHECKING, Any

from fastapi import Request
from prometheus_client import CollectorRegistry, Counter, Gauge, Histogram

from face_engine.anatomy.ar_pack import ArPackCache
from face_engine.config import Settings
from face_engine.i18n import negotiate_locale
from face_engine.ids import is_uuid
from face_engine.jobs.manager import EngineError, JobManager, JobRecord

if TYPE_CHECKING:
    from face_engine.runtime import EngineContext


class TenantLimiter:
    """Concurrent synchronous analyses per organisation (fair use of the API process's CPU)."""

    def __init__(self, limit: int) -> None:
        self.limit = limit
        self._active: dict[str, int] = {}
        self._lock = threading.Lock()

    @contextlib.contextmanager
    def slot(self, org_id: str) -> Iterator[None]:
        with self._lock:
            n = self._active.get(org_id, 0)
            if n >= self.limit:
                raise EngineError("tenant_limit_reached", 429)
            self._active[org_id] = n + 1
        try:
            yield
        finally:
            with self._lock:
                left = self._active[org_id] - 1
                if left:
                    self._active[org_id] = left
                else:
                    del self._active[org_id]


@dataclass
class EngineState:
    settings: Settings
    manager: JobManager
    info: dict[str, Any]
    ctx: EngineContext
    registry: CollectorRegistry = field(default_factory=CollectorRegistry)

    def __post_init__(self) -> None:
        self.jobs_finished = Counter(
            "face_engine_jobs_finished_total", "Finished jobs", ["source", "status"], registry=self.registry
        )
        self.job_seconds = Histogram(
            "face_engine_job_wall_seconds",
            "Wall time of successful jobs",
            ["source"],
            buckets=(1, 2, 5, 10, 15, 20, 30, 60, 120, 300),
            registry=self.registry,
        )
        self.job_cpu = Counter(
            "face_engine_job_cpu_seconds_total",
            "CPU seconds used by jobs",
            ["source"],
            registry=self.registry,
        )
        self.sync_seconds = Counter(
            "face_engine_sync_wall_seconds_total",
            "Wall seconds of synchronous analyses and AR bakes",
            ["kind"],
            registry=self.registry,
        )
        queue = Gauge("face_engine_jobs", "Jobs by state", ["state"], registry=self.registry)
        queue.labels("queued").set_function(lambda: self.manager.queue_stats()["queued"])
        queue.labels("running").set_function(lambda: self.manager.queue_stats()["running"])
        self.manager.on_finish = self._on_finish
        self.limiter = TenantLimiter(self.settings.tenant_max_sync)
        self.ar_cache = ArPackCache(self.settings.data_dir)
        self.packs_lock = threading.Lock()

    def _on_finish(self, rec: JobRecord) -> None:
        self.jobs_finished.labels(rec.source, rec.status).inc()
        if rec.usage:
            self.job_cpu.labels(rec.source).inc(float(rec.usage.get("cpuSeconds", 0.0)))
            if rec.status == "succeeded":
                self.job_seconds.labels(rec.source).observe(float(rec.usage.get("wallSeconds", 0.0)))

    def refresh(self) -> None:
        """Reflect packs installed or retired since the last call (cheap when nothing changed)."""
        with self.packs_lock:
            if self.ctx.refresh_packs():
                self.info = self.ctx.info()


def locale_of(request: Request) -> str:
    return negotiate_locale(request.headers.get("accept-language"))


def request_id_of(request: Request) -> str:
    return str(request.scope.get("state", {}).get("request_id", ""))


def state_of(request: Request) -> EngineState:
    state: EngineState = request.app.state.engine
    return state


def require_org(value: str | None) -> str:
    if not value or not is_uuid(value):
        raise EngineError("invalid_request", 400)
    return value.lower()


async def spool_body(request: Request, directory: Path, suffix: str) -> Path:
    """Stream the (already authenticated) request body to a private temp file."""
    directory.mkdir(parents=True, exist_ok=True, mode=0o700)
    fh = tempfile.NamedTemporaryFile(dir=directory, suffix=suffix, delete=False)  # noqa: SIM115
    try:
        async for chunk in request.stream():
            fh.write(chunk)
    except BaseException:
        fh.close()
        Path(fh.name).unlink(missing_ok=True)
        raise
    fh.close()
    return Path(fh.name)
