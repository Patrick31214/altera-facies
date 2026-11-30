"""Job manager: persistent job records, fair per-tenant scheduling, worker processes, cancellation, timeouts,
encrypted results with a retention window, and the Founder's intake pause / stop-all controls.

Inputs live in a private temp area and are deleted as soon as a job ends, whatever the outcome.
Job records hold no health data (results are encrypted on disk and expire after FACE_ENGINE_RESULT_TTL_S;
the platform API stores the permanent copy).
"""

from __future__ import annotations

import contextlib
import hashlib
import json
import logging
import multiprocessing as mp
import os
import shutil
import threading
import time
from collections.abc import Callable
from dataclasses import asdict, dataclass, field
from datetime import UTC, datetime
from multiprocessing.connection import Connection
from multiprocessing.context import SpawnProcess
from pathlib import Path
from typing import Any

from face_engine.config import Settings
from face_engine.ids import uuid7
from face_engine.jobs.crypto import decrypt
from face_engine.jobs.worker import RESULT_SUMMARY, worker_main

log = logging.getLogger(__name__)

QUEUED, RUNNING, SUCCEEDED, FAILED, CANCELLED = "queued", "running", "succeeded", "failed", "cancelled"
FINAL = {SUCCEEDED, FAILED, CANCELLED}


def _now_iso() -> str:
    return datetime.now(UTC).strftime("%Y-%m-%dT%H:%M:%S.%f")[:-3] + "Z"


class EngineError(Exception):
    """Business error with a stable code, mapped to the contract error format by the API."""

    def __init__(
        self,
        code: str,
        status: int,
        *,
        message_key: str | None = None,
        details: dict[str, Any] | None = None,
        **params: Any,
    ) -> None:
        super().__init__(code)
        self.code = code
        self.status = status
        self.message_key = message_key or f"error.{code}"
        self.details = details
        self.params = params


@dataclass
class JobRecord:
    id: str
    org_id: str
    source: str
    locale: str
    status: str
    created_at: str
    request_sha256: str
    idempotency_key: str | None = None
    started_at: str | None = None
    finished_at: str | None = None
    progress: dict[str, Any] = field(default_factory=lambda: {"stage": "queued", "fraction": 0.0})
    error: dict[str, Any] | None = None
    files: list[dict[str, Any]] = field(default_factory=list)
    usage: dict[str, Any] | None = None
    result_expires_at: float | None = None
    result_expired: bool = False
    inputs: dict[str, Any] = field(default_factory=dict)
    seq: int = 0


class _Worker:
    def __init__(self, ctx: Any, env: dict[str, str], index: int) -> None:
        self.index = index
        self.ctx = ctx
        self.env = env
        self.proc: SpawnProcess | None = None
        self.conn: Connection | None = None
        self.ready = False
        self.job_id: str | None = None

    def start(self) -> None:
        parent, child = self.ctx.Pipe()
        proc = self.ctx.Process(
            target=worker_main, args=(child, self.env), name=f"face-engine-worker-{self.index}"
        )
        proc.daemon = True
        proc.start()
        child.close()
        self.proc = proc
        self.conn = parent
        self.ready = False
        self.job_id = None

    def kill(self) -> None:
        if self.proc is not None and self.proc.is_alive():
            self.proc.kill()
            self.proc.join(timeout=10)
        if self.conn is not None:
            self.conn.close()
        self.proc = None
        self.conn = None
        self.ready = False
        self.job_id = None


class JobManager:
    def __init__(self, settings: Settings, *, worker_env: dict[str, str] | None = None) -> None:
        self.settings = settings
        self.jobs_dir = settings.data_dir / "jobs"
        self.results_dir = settings.data_dir / "results"
        self.inputs_dir = settings.temp_dir / "inputs"
        self.state_path = settings.data_dir / "intake.json"
        self._lock = threading.RLock()
        self._cond = threading.Condition(self._lock)
        self._jobs: dict[str, JobRecord] = {}
        self._idem: dict[tuple[str, str], str] = {}
        self._cancel: set[str] = set()
        self._seq = 0
        self._stopping = False
        self._threads: list[threading.Thread] = []
        self._workers: list[_Worker] = []
        self._fatal: str | None = None
        self._paused = False
        self._mp = mp.get_context("spawn")
        self._worker_env = dict(worker_env or {})
        self.on_finish: Callable[[JobRecord], None] | None = None

    # --- lifecycle -------------------------------------------------------------------------------------------
    def start(self, *, wait_ready_s: float = 600.0) -> None:
        for d in (self.jobs_dir, self.results_dir, self.inputs_dir):
            d.mkdir(parents=True, exist_ok=True, mode=0o700)
        self._recover()
        if self.state_path.is_file():
            self._paused = bool(json.loads(self.state_path.read_text()).get("paused", False))
        env = {k: v for k, v in os.environ.items() if k.startswith(("FACE_ENGINE_", "NUMBA_"))}
        # Workers use exactly the API's storage and pack locations (the installed-pack overlay lives there).
        env.update(
            {
                "FACE_ENGINE_DATA_DIR": str(self.settings.data_dir),
                "FACE_ENGINE_TEMP_DIR": str(self.settings.temp_dir),
                "FACE_ENGINE_CACHE_DIR": str(self.settings.cache_dir),
                "FACE_ENGINE_ANATOMY_DIR": str(self.settings.anatomy_dir),
                "FACE_ENGINE_BUILTIN_DIR": str(self.settings.builtin_dir),
            }
        )
        env.update(self._worker_env)
        for i in range(self.settings.workers):
            w = _Worker(self._mp, env, i)
            w.start()
            self._workers.append(w)
            t = threading.Thread(target=self._worker_loop, args=(w,), name=f"worker-loop-{i}", daemon=True)
            t.start()
            self._threads.append(t)
        jt = threading.Thread(target=self._janitor, name="janitor", daemon=True)
        jt.start()
        self._threads.append(jt)
        deadline = time.monotonic() + wait_ready_s
        with self._cond:
            while not any(w.ready for w in self._workers) and self._fatal is None:
                remaining = deadline - time.monotonic()
                if remaining <= 0:
                    raise RuntimeError("face-engine workers did not become ready in time")
                self._cond.wait(timeout=min(remaining, 1.0))
            if self._fatal is not None:
                raise RuntimeError(f"face-engine worker failed to start: {self._fatal}")

    def stop(self) -> None:
        with self._cond:
            self._stopping = True
            self._cond.notify_all()
        for w in self._workers:
            try:
                if w.conn is not None and w.ready and w.job_id is None:
                    w.conn.send({"type": "stop"})
            except OSError:
                pass
            w.kill()
        for t in self._threads:
            t.join(timeout=5)

    def _is_stopping(self) -> bool:
        return self._stopping

    @property
    def ready(self) -> bool:
        return any(w.ready for w in self._workers) and self._fatal is None

    # --- persistence -----------------------------------------------------------------------------------------
    def _persist(self, rec: JobRecord) -> None:
        path = self.jobs_dir / f"{rec.id}.json"
        tmp = path.with_suffix(".tmp")
        tmp.write_text(json.dumps(asdict(rec), sort_keys=True))
        tmp.replace(path)

    def _recover(self) -> None:
        for path in sorted(self.jobs_dir.glob("*.json")):
            try:
                rec = JobRecord(**json.loads(path.read_text()))
            except (ValueError, TypeError):
                log.exception("unreadable job record skipped", extra={"file": path.name})
                continue
            if rec.status in (QUEUED, RUNNING):
                rec.status = FAILED
                rec.finished_at = _now_iso()
                rec.error = {"code": "engine_restarted"}
                self._persist(rec)
            self._seq = max(self._seq, rec.seq)
            self._jobs[rec.id] = rec
            if rec.idempotency_key:
                self._idem[(rec.org_id, rec.idempotency_key)] = rec.id
        # Inputs never survive a restart.
        for child in self.inputs_dir.iterdir():
            shutil.rmtree(child, ignore_errors=True)

    # --- API operations ------------------------------------------------------------------------------------
    def new_input_dir(self) -> tuple[str, Path]:
        job_id = uuid7()
        d = self.inputs_dir / job_id
        d.mkdir(mode=0o700)
        return job_id, d

    def discard_input_dir(self, job_id: str) -> None:
        shutil.rmtree(self.inputs_dir / job_id, ignore_errors=True)

    def submit(
        self,
        *,
        job_id: str,
        org_id: str,
        source: str,
        locale: str,
        inputs: dict[str, Any],
        request_sha256: str,
        idempotency_key: str | None,
    ) -> tuple[JobRecord, bool]:
        """Queue a job whose inputs are already in its input dir. Returns (record, created)."""
        with self._cond:
            if idempotency_key:
                existing_id = self._idem.get((org_id, idempotency_key))
                if existing_id is not None:
                    existing = self._jobs[existing_id]
                    self.discard_input_dir(job_id)
                    if existing.request_sha256 != request_sha256 or existing.source != source:
                        raise EngineError("idempotency_conflict", 409)
                    return existing, False
            if self._paused:
                self.discard_input_dir(job_id)
                raise EngineError("engine_paused", 503)
            active = sum(
                1 for j in self._jobs.values() if j.org_id == org_id and j.status in (QUEUED, RUNNING)
            )
            if active >= self.settings.tenant_max_queued:
                self.discard_input_dir(job_id)
                raise EngineError("tenant_limit_reached", 429)
            self._seq += 1
            rec = JobRecord(
                id=job_id,
                org_id=org_id,
                source=source,
                locale=locale,
                status=QUEUED,
                created_at=_now_iso(),
                request_sha256=request_sha256,
                idempotency_key=idempotency_key,
                inputs=inputs,
                seq=self._seq,
            )
            self._jobs[job_id] = rec
            if idempotency_key:
                self._idem[(org_id, idempotency_key)] = job_id
            self._persist(rec)
            self._cond.notify_all()
            return rec, True

    def get(self, job_id: str, org_id: str) -> JobRecord:
        with self._lock:
            rec = self._jobs.get(job_id)
            if rec is None or rec.org_id != org_id:
                raise EngineError("job_not_found", 404)
            if rec.status == RUNNING:
                p = self.inputs_dir / job_id / "progress.json"
                with contextlib.suppress(OSError, ValueError):
                    rec.progress = json.loads(p.read_text())
            return rec

    def cancel(self, job_id: str, org_id: str) -> JobRecord:
        with self._cond:
            rec = self.get(job_id, org_id)
            if rec.status in FINAL:
                raise EngineError("job_not_cancellable", 409)
            self._cancel_locked(rec)
            return rec

    def _cancel_locked(self, rec: JobRecord) -> None:
        if rec.status == QUEUED:
            self._finish(rec, CANCELLED, error={"code": "cancelled"})
        elif rec.status == RUNNING:
            self._cancel.add(rec.id)
            self._cond.notify_all()

    def cancel_all(self) -> int:
        with self._cond:
            n = 0
            for rec in list(self._jobs.values()):
                if rec.status in (QUEUED, RUNNING):
                    self._cancel_locked(rec)
                    n += 1
            return n

    def set_paused(self, paused: bool) -> None:
        with self._cond:
            self._paused = paused
            tmp = self.state_path.with_suffix(".tmp")
            tmp.write_text(json.dumps({"paused": paused, "changedAt": _now_iso()}))
            tmp.replace(self.state_path)

    @property
    def paused(self) -> bool:
        return self._paused

    def queue_stats(self) -> dict[str, int]:
        with self._lock:
            return {
                "queued": sum(1 for j in self._jobs.values() if j.status == QUEUED),
                "running": sum(1 for j in self._jobs.values() if j.status == RUNNING),
                "workers": len(self._workers),
                "workersReady": sum(1 for w in self._workers if w.ready),
            }

    def read_result(self, rec: JobRecord, name: str) -> bytes:
        if rec.status != SUCCEEDED:
            raise EngineError(
                "job_not_finished" if rec.status in (QUEUED, RUNNING) else "job_not_succeeded", 409
            )
        if rec.result_expired:
            raise EngineError("result_expired", 410)
        if name != RESULT_SUMMARY and name not in {f["name"] for f in rec.files}:
            raise EngineError("file_not_found", 404)
        path = self.results_dir / rec.id / (hashlib.sha256(name.encode()).hexdigest()[:32] + ".enc")
        try:
            blob = path.read_bytes()
        except FileNotFoundError as exc:
            raise EngineError("result_expired", 410) from exc
        return decrypt(self.settings.result_key_bytes, blob, f"{rec.id}/{name}".encode())

    # --- scheduling ------------------------------------------------------------------------------------------
    def _next_job_locked(self) -> JobRecord | None:
        running_per_org: dict[str, int] = {}
        for j in self._jobs.values():
            if j.status == RUNNING:
                running_per_org[j.org_id] = running_per_org.get(j.org_id, 0) + 1
        queued = sorted((j for j in self._jobs.values() if j.status == QUEUED), key=lambda j: j.seq)
        # Fairness: the organisation with the fewest running jobs goes first, then submission order.
        eligible = [j for j in queued if running_per_org.get(j.org_id, 0) < self.settings.tenant_max_running]
        if not eligible:
            return None
        eligible.sort(key=lambda j: (running_per_org.get(j.org_id, 0), j.seq))
        return eligible[0]

    def _finish(self, rec: JobRecord, status: str, *, error: dict[str, Any] | None = None) -> None:
        rec.status = status
        rec.finished_at = _now_iso()
        rec.error = error
        if status == SUCCEEDED:
            rec.progress = {"stage": "done", "fraction": 1.0}
            rec.result_expires_at = time.time() + self.settings.result_ttl_s
        self._persist(rec)
        self.discard_input_dir(rec.id)
        self._cancel.discard(rec.id)
        if self.on_finish is not None:
            try:
                self.on_finish(rec)
            except Exception:
                log.exception("on_finish hook failed")
        self._cond.notify_all()

    def _worker_loop(self, w: _Worker) -> None:
        while True:
            # Wait for the worker to be ready.
            while not w.ready:
                if self._stopping:
                    return
                assert w.conn is not None
                if w.conn.poll(0.5):
                    try:
                        msg = w.conn.recv()
                    except (EOFError, OSError):
                        msg = {"type": "fatal", "error": "worker exited during start-up"}
                    with self._cond:
                        if msg.get("type") == "ready":
                            w.ready = True
                        elif msg.get("type") == "fatal":
                            self._fatal = str(msg.get("error"))
                            log.error("worker start-up failed", extra={"error": self._fatal})
                            self._cond.notify_all()
                            return
                        self._cond.notify_all()
                elif w.proc is not None and not w.proc.is_alive():
                    with self._cond:
                        self._fatal = self._fatal or "worker process exited during start-up"
                        self._cond.notify_all()
                    return
            with self._cond:
                rec = None
                while not self._stopping:
                    rec = self._next_job_locked()
                    if rec is not None:
                        break
                    self._cond.wait(timeout=1.0)
                if self._stopping or rec is None:
                    return
                rec.status = RUNNING
                rec.started_at = _now_iso()
                rec.progress = {"stage": "starting", "fraction": 0.0}
                self._persist(rec)
                w.job_id = rec.id
                spec = {
                    "jobId": rec.id,
                    "source": rec.source,
                    "locale": rec.locale,
                    "inputDir": str(self.inputs_dir / rec.id),
                    "resultDir": str(self.results_dir / rec.id),
                    **rec.inputs,
                }
            assert w.conn is not None
            w.conn.send({"type": "job", "spec": spec})
            deadline = time.monotonic() + self.settings.job_timeout_s
            outcome: dict[str, Any] | None = None
            reason = None
            while True:
                if rec.id in self._cancel:
                    reason = "cancelled"
                    break
                if time.monotonic() > deadline:
                    reason = "timeout"
                    break
                if self._is_stopping():
                    return
                try:
                    if w.conn.poll(0.2):
                        outcome = w.conn.recv()
                        break
                except (EOFError, OSError):
                    reason = "processing_failed"
                    break
                if w.proc is not None and not w.proc.is_alive():
                    reason = "processing_failed"
                    break
            with self._cond:
                if outcome is not None and outcome.get("ok"):
                    rec.files = outcome["files"]
                    rec.usage = outcome.get("usage")
                    self._finish(rec, SUCCEEDED)
                    w.job_id = None
                    continue
                if outcome is not None:
                    err = {k: v for k, v in outcome.items() if k not in ("type", "ok")}
                    self._finish(rec, FAILED, error=err)
                    w.job_id = None
                    continue
                status = CANCELLED if reason == "cancelled" else FAILED
                self._finish(rec, status, error={"code": reason})
                shutil.rmtree(self.results_dir / rec.id, ignore_errors=True)
            # The worker was interrupted mid-job: replace it with a fresh process.
            w.kill()
            w.start()

    def expire_results(self, now: float) -> int:
        """Delete encrypted results past their retention; the job record stays (marked resultExpired)."""
        with self._lock:
            expired = [
                j
                for j in self._jobs.values()
                if j.status == SUCCEEDED and not j.result_expired and (j.result_expires_at or now + 1) <= now
            ]
            for j in expired:
                shutil.rmtree(self.results_dir / j.id, ignore_errors=True)
                j.result_expired = True
                self._persist(j)
            return len(expired)

    def _janitor(self) -> None:
        while not self._stopping:
            self.expire_results(time.time())
            with self._cond:
                self._cond.wait(timeout=30.0)
