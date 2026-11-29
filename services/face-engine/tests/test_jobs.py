"""Job manager logic without worker processes: limits, fairness, idempotency, recovery, retention, encryption."""

from __future__ import annotations

import json
import time
from pathlib import Path

import pytest
from cryptography.exceptions import InvalidTag

from face_engine.config import Settings
from face_engine.jobs.crypto import decrypt, encrypt
from face_engine.jobs.manager import EngineError, JobManager

ORG_A = "0193a1b2-0000-7000-8000-00000000000a"
ORG_B = "0193a1b2-0000-7000-8000-00000000000b"


def _manager(tmp_path: Path, **overrides: object) -> JobManager:
    s = Settings(data_dir=tmp_path / "data", temp_dir=tmp_path / "tmp", **overrides)  # type: ignore[arg-type]
    m = JobManager(s)
    for d in (m.jobs_dir, m.results_dir, m.inputs_dir):
        d.mkdir(parents=True, exist_ok=True)
    return m


def _submit(m: JobManager, org: str, key: str | None = None, digest: str = "d") -> str:
    job_id, _ = m.new_input_dir()
    rec, _ = m.submit(
        job_id=job_id,
        org_id=org,
        source="model_female",
        locale="pt-BR",
        inputs={},
        request_sha256=digest,
        idempotency_key=key,
    )
    return rec.id


def test_tenant_queue_limit(tmp_path: Path) -> None:
    m = _manager(tmp_path, tenant_max_queued=2)
    _submit(m, ORG_A)
    _submit(m, ORG_A)
    with pytest.raises(EngineError) as exc:
        _submit(m, ORG_A)
    assert exc.value.code == "tenant_limit_reached"
    assert exc.value.status == 429
    _submit(m, ORG_B)  # another organisation is not affected


def test_fair_scheduling_alternates_between_organisations(tmp_path: Path) -> None:
    m = _manager(tmp_path, tenant_max_running=1, tenant_max_queued=10)
    a1, a2, b1 = _submit(m, ORG_A), _submit(m, ORG_A), _submit(m, ORG_B)
    first = m._next_job_locked()
    assert first is not None
    assert first.id == a1
    first.status = "running"
    second = m._next_job_locked()
    assert second is not None
    assert second.id == b1  # ORG_A already runs its maximum
    second.status = "running"
    assert m._next_job_locked() is None
    assert a2


def test_idempotency(tmp_path: Path) -> None:
    m = _manager(tmp_path)
    a = _submit(m, ORG_A, key="k1", digest="x")
    assert _submit(m, ORG_A, key="k1", digest="x") == a
    assert _submit(m, ORG_B, key="k1", digest="x") != a  # keys are scoped per organisation
    with pytest.raises(EngineError) as exc:
        _submit(m, ORG_A, key="k1", digest="y")
    assert exc.value.code == "idempotency_conflict"


def test_other_organisations_cannot_see_a_job(tmp_path: Path) -> None:
    m = _manager(tmp_path)
    job = _submit(m, ORG_A)
    assert m.get(job, ORG_A).id == job
    with pytest.raises(EngineError) as exc:
        m.get(job, ORG_B)
    assert exc.value.code == "job_not_found"


def test_paused_intake(tmp_path: Path) -> None:
    m = _manager(tmp_path)
    m.set_paused(True)
    with pytest.raises(EngineError) as exc:
        _submit(m, ORG_A)
    assert exc.value.code == "engine_paused"
    assert not any(m.inputs_dir.iterdir())  # the rejected upload was deleted
    m.set_paused(False)
    _submit(m, ORG_A)


def test_cancel_queued_and_cancel_all(tmp_path: Path) -> None:
    m = _manager(tmp_path)
    a = _submit(m, ORG_A)
    b = _submit(m, ORG_B)
    assert m.cancel(a, ORG_A).status == "cancelled"
    assert not (m.inputs_dir / a).exists()
    with pytest.raises(EngineError) as exc:
        m.cancel(a, ORG_A)
    assert exc.value.code == "job_not_cancellable"
    assert m.cancel_all() == 1
    assert m.get(b, ORG_B).status == "cancelled"


def test_restart_recovery_fails_unfinished_jobs_and_deletes_inputs(tmp_path: Path) -> None:
    m = _manager(tmp_path)
    a = _submit(m, ORG_A)
    (m.inputs_dir / a / "front.bin").write_bytes(b"photo")
    m2 = _manager(tmp_path)
    m2._recover()
    rec = m2.get(a, ORG_A)
    assert rec.status == "failed"
    assert rec.error == {"code": "engine_restarted"}
    assert not (m2.inputs_dir / a).exists()


def test_results_expire(tmp_path: Path) -> None:
    m = _manager(tmp_path)
    a = _submit(m, ORG_A)
    rec = m.get(a, ORG_A)
    (m.results_dir / a).mkdir(parents=True)
    rec.files = [{"name": "head.glb", "size": 1, "sha256": "x", "contentType": "model/gltf-binary"}]
    with m._cond:
        m._finish(rec, "succeeded")
    rec.result_expires_at = time.time() - 1
    assert m.expire_results(time.time()) == 1
    assert rec.result_expired
    assert not (m.results_dir / a).exists()
    with pytest.raises(EngineError) as exc:
        m.read_result(rec, "head.glb")
    assert exc.value.code == "result_expired"
    assert json.loads((m.jobs_dir / f"{a}.json").read_text())["result_expired"] is True


def test_result_encryption_is_authenticated() -> None:
    key = bytes(range(32))
    blob = encrypt(key, b"health data", b"job/file")
    assert b"health data" not in blob
    assert decrypt(key, blob, b"job/file") == b"health data"
    with pytest.raises(InvalidTag):
        decrypt(key, blob, b"job/other")
    with pytest.raises(InvalidTag):
        decrypt(key, blob[:-1] + bytes([blob[-1] ^ 1]), b"job/file")
