"""Worker process: loads the engine once, then runs one job at a time sent over a pipe.

Workers are separate processes so a job can be stopped instantly (cancel, timeout, Founder kill switch) by
terminating its worker, and so CPU-heavy work never blocks the API.
"""

from __future__ import annotations

import hashlib
import json
import logging
import os
import resource
import time
import traceback
from multiprocessing.connection import Connection
from pathlib import Path
from typing import Any

RESULT_SUMMARY = "result.json"


def _cpu_seconds() -> float:
    r = resource.getrusage(resource.RUSAGE_SELF)
    return float(r.ru_utime + r.ru_stime)


def _write_atomic(path: Path, data: bytes) -> None:
    tmp = path.with_name(path.name + ".tmp")
    with tmp.open("wb") as fh:
        fh.write(data)
        fh.flush()
        os.fsync(fh.fileno())
    tmp.replace(path)


def content_type(name: str) -> str:
    if name.endswith(".glb"):
        return "model/gltf-binary"
    if name.endswith(".json"):
        return "application/json"
    if name.endswith(".png"):
        return "image/png"
    return "application/octet-stream"


def worker_main(conn: Connection, env: dict[str, str]) -> None:  # pragma: no cover - runs in a child process
    os.environ.update(env)
    from face_engine.threads import pin_deterministic  # noqa: PLC0415

    # BLAS/OpenMP stay on one thread whatever the operator set (deterministic results); the worker's thread budget
    # goes to the Numba texel kernels, whose output does not depend on the thread count.
    pin_deterministic(numba_threads=int(os.environ.get("FACE_ENGINE_THREADS_PER_WORKER", "2")))
    from face_engine.builtin.heads import BuiltinNotInstalledError  # noqa: PLC0415
    from face_engine.config import Settings  # noqa: PLC0415
    from face_engine.jobs.crypto import encrypt  # noqa: PLC0415
    from face_engine.logging_setup import configure_logging  # noqa: PLC0415
    from face_engine.pipeline.dumps import dumps  # noqa: PLC0415
    from face_engine.pipeline.photos import QualityRejectedError  # noqa: PLC0415
    from face_engine.runtime import load_context, run_job, warm_up  # noqa: PLC0415
    from face_engine.scan.package import ScanPackageError  # noqa: PLC0415

    settings = Settings()
    configure_logging(settings.log_level)
    log = logging.getLogger("face_engine.worker")
    try:
        ctx = load_context(settings)
        warm_up(ctx)
    except Exception as exc:
        conn.send({"type": "fatal", "error": f"{type(exc).__name__}: {exc}"})
        return
    conn.send({"type": "ready", "pid": os.getpid()})
    key = settings.result_key_bytes
    while True:
        try:
            msg = conn.recv()
        except EOFError:
            return
        if msg.get("type") == "stop":
            return
        if msg.get("type") != "job":
            continue
        spec: dict[str, Any] = msg["spec"]
        job_id = spec["jobId"]
        progress_path = Path(spec["inputDir"]) / "progress.json"
        started = time.monotonic()
        cpu0 = _cpu_seconds()

        def progress(stage: str, fraction: float, _path: Path = progress_path) -> None:
            _write_atomic(_path, json.dumps({"stage": stage, "fraction": round(fraction, 3)}).encode())

        try:
            # Packs installed or retired since the last job apply from this job on.
            ctx.refresh_packs()
            files, summary = run_job(ctx, spec, progress)
            out_dir = Path(spec["resultDir"])
            out_dir.mkdir(parents=True, exist_ok=True, mode=0o700)
            manifest = []
            for name in sorted(files):
                data = files[name]
                target = out_dir / (hashlib.sha256(name.encode()).hexdigest()[:32] + ".enc")
                _write_atomic(target, encrypt(key, data, f"{job_id}/{name}".encode()))
                manifest.append(
                    {
                        "name": name,
                        "size": len(data),
                        "sha256": hashlib.sha256(data).hexdigest(),
                        "contentType": content_type(name),
                    }
                )
            usage = {
                "cpuSeconds": round(_cpu_seconds() - cpu0, 3),
                "wallSeconds": round(time.monotonic() - started, 3),
            }
            summary["usage"] = usage
            summary["quality"]["processingMs"] = round((time.monotonic() - started) * 1000.0)
            _write_atomic(
                out_dir / (hashlib.sha256(RESULT_SUMMARY.encode()).hexdigest()[:32] + ".enc"),
                encrypt(key, dumps(summary), f"{job_id}/{RESULT_SUMMARY}".encode()),
            )
            conn.send({"type": "done", "ok": True, "files": manifest, "usage": usage})
        except QualityRejectedError as exc:
            conn.send({"type": "done", "ok": False, "code": "quality_rejected", "details": exc.report})
        except ScanPackageError as exc:
            conn.send(
                {
                    "type": "done",
                    "ok": False,
                    "code": "invalid_scan_package",
                    "reasonKey": exc.key,
                    "params": {k: str(v) for k, v in exc.params.items()},
                }
            )
        except BuiltinNotInstalledError as exc:
            conn.send(
                {
                    "type": "done",
                    "ok": False,
                    "code": "builtin_not_installed",
                    "params": {"modelId": exc.head_id},
                }
            )
        except Exception:
            log.error("job failed", extra={"jobId": job_id, "trace": traceback.format_exc()[-4000:]})
            conn.send({"type": "done", "ok": False, "code": "processing_failed"})
