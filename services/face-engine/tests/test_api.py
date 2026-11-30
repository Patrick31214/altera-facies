"""HTTP API with a real worker process: HMAC authentication, the job lifecycle, errors in the contract format."""

from __future__ import annotations

import io
import json
import time
import uuid
import zipfile
from collections.abc import Iterator
from pathlib import Path

import numpy as np
import pytest
from fastapi.testclient import TestClient
from PIL import Image

from face_engine.api.app import create_app
from face_engine.api.auth import signature
from face_engine.cli import openapi_document
from face_engine.config import Settings
from face_engine.export.gltf import read_glb
from face_engine.jobs.manager import JobManager

from .conftest import TEST_HMAC_KEY
from .helpers import render_photos, subject

ORG = "0193a1b2-0000-7000-8000-0000000000aa"
OTHER_ORG = "0193a1b2-0000-7000-8000-0000000000bb"
KEY = TEST_HMAC_KEY.encode()
BOUNDARY = "----face-engine-test-boundary"


def multipart(fields: dict[str, str], files: dict[str, tuple[str, bytes, str]]) -> tuple[bytes, str]:
    out = io.BytesIO()
    for name, value in fields.items():
        out.write(
            f'--{BOUNDARY}\r\nContent-Disposition: form-data; name="{name}"\r\n\r\n{value}\r\n'.encode()
        )
    for name, (filename, data, ctype) in files.items():
        out.write(
            f'--{BOUNDARY}\r\nContent-Disposition: form-data; name="{name}"; filename="{filename}"\r\n'
            f"Content-Type: {ctype}\r\n\r\n".encode()
        )
        out.write(data)
        out.write(b"\r\n")
    out.write(f"--{BOUNDARY}--\r\n".encode())
    return out.getvalue(), f"multipart/form-data; boundary={BOUNDARY}"


_ISSUED: set[str] = set()


def signed(
    method: str, path: str, body: bytes = b"", *, ts: int | None = None, extra: dict[str, str] | None = None
):
    """Sign like the platform API must: the contract treats an identical signature inside the window as a replay,
    so a client never sends the same request twice within one second (it waits for the next second)."""
    while True:
        t = str(ts if ts is not None else int(time.time()))
        sig = signature(KEY, t, method, path, body)
        if ts is not None or sig not in _ISSUED:
            break
        time.sleep(0.05)
    _ISSUED.add(sig)
    headers = {"X-AF-Timestamp": t, "X-AF-Signature": sig}
    headers.update(extra or {})
    return headers


@pytest.fixture(scope="module")
def client(tmp_path_factory: pytest.TempPathFactory) -> Iterator[TestClient]:
    root = tmp_path_factory.mktemp("api")
    settings = Settings(  # type: ignore[call-arg]
        data_dir=root / "data",
        temp_dir=root / "tmp",
        workers=1,
        texture_size=512,
        tenant_max_queued=50,
        max_upload_mb=20,
        max_photo_mb=2,
        job_timeout_s=240,
    )
    manager = JobManager(settings, worker_env={"FACE_ENGINE_TEXTURE_SIZE": "512"})
    app = create_app(settings, manager=manager)
    with TestClient(app) as c:
        yield c


def submit(
    client: TestClient,
    fields: dict[str, str],
    files: dict[str, tuple[str, bytes, str]] | None = None,
    *,
    idem: str | None = None,
):
    body, ctype = multipart(fields, files or {})
    extra = {"Content-Type": ctype}
    if idem:
        extra["Idempotency-Key"] = idem
    return client.post(
        "/v1/reconstructions", content=body, headers=signed("POST", "/v1/reconstructions", body, extra=extra)
    )


def get(client: TestClient, path: str, org: str = ORG, lang: str | None = None):
    extra = {"X-Org-Id": org}
    if lang:
        extra["Accept-Language"] = lang
    return client.get(path, headers=signed("GET", path, extra=extra))


def wait(client: TestClient, job_id: str, timeout: float = 240.0) -> dict:
    deadline = time.time() + timeout
    while time.time() < deadline:
        r = get(client, f"/v1/reconstructions/{job_id}")
        assert r.status_code == 200, r.text
        data = r.json()
        if data["status"] in ("succeeded", "failed", "cancelled"):
            return data
        time.sleep(0.5)
    raise AssertionError("job did not finish")


@pytest.fixture(scope="module")
def photos() -> dict[str, tuple[str, bytes, str]]:
    rendered = render_photos(subject(61, 0.8))
    return {p.label.value: (f"{p.label.value}.jpg", p.data, "image/jpeg") for p in rendered}


def test_openapi_file_is_up_to_date() -> None:
    committed = json.loads((Path(__file__).resolve().parents[1] / "openapi.json").read_text())
    assert committed == openapi_document(), "run: uv run face-engine openapi --output openapi.json"


def test_health_and_readiness_need_no_signature(client: TestClient) -> None:
    assert client.get("/healthz").status_code == 200
    assert client.get("/readyz").json() == {"ready": True}
    assert "face_engine_jobs" in client.get("/metrics").text


def test_missing_signature(client: TestClient) -> None:
    r = client.get("/v1/engine")
    assert r.status_code == 401
    err = r.json()["error"]
    assert err["code"] == "missing_signature"
    assert err["message"] == "Requisição sem assinatura de serviço."
    assert err["requestId"] == r.headers["x-request-id"]


def test_invalid_expired_and_replayed_signatures(client: TestClient) -> None:
    h = signed("GET", "/v1/engine")
    h["X-AF-Signature"] = "0" * 64
    assert client.get("/v1/engine", headers=h).json()["error"]["code"] == "invalid_signature"
    old = signed("GET", "/v1/engine", ts=int(time.time()) - 301)
    assert client.get("/v1/engine", headers=old).json()["error"]["code"] == "signature_expired"
    future = signed("GET", "/v1/engine", ts=int(time.time()) + 301)
    assert client.get("/v1/engine", headers=future).json()["error"]["code"] == "signature_expired"
    once = signed("GET", "/v1/engine")
    assert client.get("/v1/engine", headers=once).status_code == 200
    r = client.get("/v1/engine", headers=once)
    assert r.status_code == 401
    assert r.json()["error"]["code"] == "replay_detected"


def test_signature_covers_the_body_and_method(client: TestClient) -> None:
    body, ctype = multipart({"orgId": ORG, "source": "model_female"}, {})
    h = signed("POST", "/v1/reconstructions", body, extra={"Content-Type": ctype})
    tampered = body.replace(b"model_female", b"model_male__")
    assert (
        client.post("/v1/reconstructions", content=tampered, headers=h).json()["error"]["code"]
        == "invalid_signature"
    )
    h2 = signed("GET", "/v1/reconstructions", body, extra={"Content-Type": ctype})
    assert client.post("/v1/reconstructions", content=body, headers=h2).status_code == 401


def test_query_strings_are_refused(client: TestClient) -> None:
    r = client.get("/v1/engine?x=1", headers=signed("GET", "/v1/engine"))
    assert r.status_code == 400
    assert r.json()["error"]["code"] == "query_not_allowed"


def test_engine_layers_and_builtin_models(client: TestClient) -> None:
    info = client.get("/v1/engine", headers=signed("GET", "/v1/engine")).json()
    assert info["model"]["name"] == "synthetic"
    assert info["device"]["kind"] == "cpu"
    layers = client.get("/v1/anatomy/layers", headers=signed("GET", "/v1/anatomy/layers")).json()
    statuses = {i["id"]: i["status"] for i in layers["items"]}
    assert statuses["skin"] == "available"
    assert statuses["arteries"] == "not_installed"
    assert layers["items"][2]["label"] == "SMAS e ligamentos"
    models = client.get("/v1/builtin-models", headers=signed("GET", "/v1/builtin-models")).json()
    assert {m["id"]: m["status"] for m in models["items"]} == {
        "model_female": "not_installed",
        "model_male": "not_installed",
    }


def test_invalid_submissions(client: TestClient, photos) -> None:
    assert (
        submit(client, {"orgId": "not-a-uuid", "source": "model_female"}).json()["error"]["code"]
        == "invalid_request"
    )
    assert submit(client, {"orgId": ORG, "source": "selfie"}).status_code == 400
    no_front = {"left": photos["left"]}
    assert submit(client, {"orgId": ORG, "source": "patient_photos"}, no_front).status_code == 400
    assert submit(client, {"orgId": ORG, "source": "patient_scan"}).status_code == 400
    assert (
        submit(client, {"orgId": ORG, "source": "model_male"}, {"front": photos["front"]}).status_code == 400
    )


def test_payload_too_large(client: TestClient) -> None:
    big = {"scan": ("scan.afscan", b"\x00" * (21 * 1024 * 1024), "application/zip")}
    r = submit(client, {"orgId": ORG, "source": "patient_scan"}, big)
    assert r.status_code == 413
    assert r.json()["error"]["code"] == "payload_too_large"


def test_photo_job_end_to_end(client: TestClient, photos) -> None:
    r = submit(client, {"orgId": ORG, "source": "patient_photos"}, photos, idem="photos-1")
    assert r.status_code == 202, r.text
    job = r.json()
    assert uuid.UUID(job["jobId"]).version == 7
    again = submit(client, {"orgId": ORG, "source": "patient_photos"}, photos, idem="photos-1")
    assert again.status_code == 200
    assert again.json()["jobId"] == job["jobId"]
    conflict = submit(
        client, {"orgId": ORG, "source": "patient_photos"}, {"front": photos["front"]}, idem="photos-1"
    )
    assert conflict.status_code == 409
    assert get(client, f"/v1/reconstructions/{job['jobId']}", org=OTHER_ORG).status_code == 404

    done = wait(client, job["jobId"])
    assert done["status"] == "succeeded", done
    assert done["usage"]["cpuSeconds"] > 0
    res = get(client, f"/v1/reconstructions/{job['jobId']}/result")
    assert res.status_code == 200
    body = res.json()
    names = {f["name"] for f in body["files"]}
    assert {
        "head.glb",
        "model_params.json",
        "landmarks.json",
        "measurements.json",
        "quality.json",
        "regions.json",
        "regions.u8",
    } <= names
    assert body["result"]["fidelity"] == "estimated"
    assert body["result"]["quality"]["processingMs"] > 0
    glb = get(client, f"/v1/reconstructions/{job['jobId']}/files/head.glb")
    assert glb.status_code == 200
    assert glb.headers["content-type"] == "model/gltf-binary"
    gltf, _ = read_glb(glb.content)
    assert gltf["scenes"][0]["extras"]["fidelity"] == "estimated"
    entry = next(f for f in body["files"] if f["name"] == "head.glb")
    import hashlib

    assert hashlib.sha256(glb.content).hexdigest() == entry["sha256"]
    assert get(client, f"/v1/reconstructions/{job['jobId']}/files/nope.bin").status_code == 404
    # Inputs are deleted once the job ends.
    settings = client.app.state.engine.settings  # type: ignore[attr-defined]
    assert not (settings.temp_dir / "inputs" / job["jobId"]).exists()


def test_quality_rejection_is_reported_in_pt_br(client: TestClient) -> None:
    blank = io.BytesIO()
    Image.fromarray(np.full((1920, 1440, 3), 180, np.uint8)).save(blank, format="JPEG")
    r = submit(
        client,
        {"orgId": ORG, "source": "patient_photos"},
        {"front": ("f.jpg", blank.getvalue(), "image/jpeg")},
    )
    done = wait(client, r.json()["jobId"])
    assert done["status"] == "failed"
    assert done["error"]["code"] == "quality_rejected"
    reasons = done["error"]["details"]["photos"][0]["reasons"]
    assert reasons[0]["code"] == "no_face"
    assert reasons[0]["message"].startswith("Nenhum rosto encontrado")
    assert (
        get(client, f"/v1/reconstructions/{r.json()['jobId']}/result").json()["error"]["code"]
        == "job_not_succeeded"
    )


def test_builtin_model_not_installed(client: TestClient) -> None:
    r = submit(client, {"orgId": ORG, "source": "model_male"})
    done = wait(client, r.json()["jobId"])
    assert done["error"]["code"] == "builtin_not_installed"
    assert "model_male" in done["error"]["message"]
    en = get(client, f"/v1/reconstructions/{r.json()['jobId']}", lang="en").json()
    assert "not installed" in en["error"]["message"]


def test_cancel_a_running_job(client: TestClient) -> None:
    from face_engine.render.afscan_synth import make_scan_package

    from .helpers import model_and_assets, texture

    _, assets = model_and_assets()
    data = make_scan_package(assets, subject(62, 0.6).vertices, texture())
    r = submit(
        client, {"orgId": ORG, "source": "patient_scan"}, {"scan": ("s.afscan", data, "application/zip")}
    )
    job_id = r.json()["jobId"]
    deadline = time.time() + 60
    while (
        get(client, f"/v1/reconstructions/{job_id}").json()["status"] != "running" and time.time() < deadline
    ):
        time.sleep(0.2)
    c = client.post(
        f"/v1/reconstructions/{job_id}/cancel",
        headers=signed("POST", f"/v1/reconstructions/{job_id}/cancel", extra={"X-Org-Id": ORG}),
    )
    assert c.status_code == 200
    done = wait(client, job_id)
    assert done["status"] == "cancelled"
    assert done["error"]["code"] == "cancelled"
    # The worker was replaced and keeps serving.
    r2 = submit(client, {"orgId": ORG, "source": "model_female"})
    assert wait(client, r2.json()["jobId"])["status"] == "failed"


def test_founder_controls(client: TestClient) -> None:
    body = json.dumps({"paused": True}).encode()
    r = client.post(
        "/v1/admin/intake",
        content=body,
        headers=signed("POST", "/v1/admin/intake", body, extra={"Content-Type": "application/json"}),
    )
    assert r.json() == {"paused": True}
    blocked = submit(client, {"orgId": ORG, "source": "model_female"})
    assert blocked.status_code == 503
    assert blocked.json()["error"]["code"] == "engine_paused"
    body = json.dumps({"paused": False}).encode()
    client.post(
        "/v1/admin/intake",
        content=body,
        headers=signed("POST", "/v1/admin/intake", body, extra={"Content-Type": "application/json"}),
    )
    r = client.post("/v1/admin/cancel-all", headers=signed("POST", "/v1/admin/cancel-all"))
    assert r.status_code == 200
    assert "cancelled" in r.json()


def _admin(
    client: TestClient, method: str, path: str, body: bytes = b"", extra: dict[str, str] | None = None
):
    headers = signed(method, path, body, extra={"Content-Type": "application/zip", **(extra or {})})
    return client.request(method, path, content=body, headers=headers)


def test_pack_uploads_have_their_own_size_limit(client: TestClient) -> None:
    # The fixture allows 20 MB uploads; pack archives may be up to 512 MB.
    r = _admin(
        client, "POST", "/v1/admin/packs/verify", b"\x00" * (21 * 1024 * 1024), {"X-Pack-Kind": "anatomy"}
    )
    assert r.status_code == 200, r.text
    assert r.json()["ok"] is False
    assert r.json()["problems"][0]["code"] == "zip_invalid"
    bad_kind = _admin(client, "POST", "/v1/admin/packs/verify", b"x", {"X-Pack-Kind": "fonts"})
    assert bad_kind.json()["error"]["code"] == "invalid_request"


def test_install_packs_over_the_api_and_jobs_use_them(client: TestClient, tmp_path: Path) -> None:
    import hashlib

    from .test_packs import anatomy_zip, builtin_zip

    anatomy = anatomy_zip(tmp_path)
    r = _admin(client, "POST", "/v1/admin/packs/verify", anatomy, {"X-Pack-Kind": "anatomy"})
    assert r.status_code == 200
    assert r.json()["ok"] is True
    rejected = _admin(client, "PUT", "/v1/admin/anatomy-pack", anatomy_zip(tmp_path / "nc", commercial=False))
    assert rejected.status_code == 409
    err = rejected.json()["error"]
    assert err["code"] == "pack_invalid"
    assert err["details"]["problems"][0]["code"] == "licence_not_commercial"

    r = _admin(client, "PUT", "/v1/admin/anatomy-pack", anatomy)
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["installed"] is True
    assert body["sha256"] == hashlib.sha256(anatomy).hexdigest()
    layers = client.get("/v1/anatomy/layers", headers=signed("GET", "/v1/anatomy/layers")).json()
    assert {i["id"]: i["status"] for i in layers["items"]}["muscles"] == "installed"
    assert layers["sha256"] == body["sha256"]
    info = client.get("/v1/engine", headers=signed("GET", "/v1/engine")).json()
    assert info["anatomy"]["sha256"] == body["sha256"]
    assert info["anatomy"]["source"] == "installed"

    wrong = _admin(client, "PUT", "/v1/admin/builtin-heads/model_male", builtin_zip(tmp_path, "model_female"))
    assert wrong.status_code == 409
    head = builtin_zip(tmp_path / "f", "model_female")
    r = _admin(client, "PUT", "/v1/admin/builtin-heads/model_female", head)
    assert r.status_code == 200, r.text
    models = client.get("/v1/builtin-models", headers=signed("GET", "/v1/builtin-models")).json()
    female = next(m for m in models["items"] if m["id"] == "model_female")
    assert female["status"] == "installed"
    assert female["sha256"] == hashlib.sha256(head).hexdigest()

    # A job submitted afterwards runs on the new packs (the worker reloads them).
    job = submit(client, {"orgId": ORG, "source": "model_female"}).json()
    done = wait(client, job["jobId"])
    assert done["status"] == "succeeded", done
    names = {f["name"] for f in get(client, f"/v1/reconstructions/{job['jobId']}/result").json()["files"]}
    assert {"anatomy/muscles.glb", "anatomy/anchors.json", "regions.u8"} <= names

    # AR layer pack for the web mirror: a ZIP with an ETag, 404 for a layer the pack does not have.
    ar_path = "/v1/anatomy/ar-packs/mediapipe_face_v1/muscles"
    ar = client.get(ar_path, headers=signed("GET", ar_path))
    assert ar.status_code == 200, ar.text
    assert ar.headers["content-type"] == "application/zip"
    assert ar.headers["etag"] == f'"{hashlib.sha256(ar.content).hexdigest()}"'
    assert json.loads(zipfile.ZipFile(io.BytesIO(ar.content)).read("pack.json"))["layerId"] == "muscles"
    cached = client.get(ar_path, headers=signed("GET", ar_path, extra={"If-None-Match": ar.headers["etag"]}))
    assert cached.status_code == 304
    veins = "/v1/anatomy/ar-packs/mediapipe_face_v1/veins"
    missing = client.get(veins, headers=signed("GET", veins))
    assert missing.status_code == 404
    assert missing.json()["error"]["code"] == "layer_not_installed"

    r = client.post("/v1/admin/anatomy-pack/retire", headers=signed("POST", "/v1/admin/anatomy-pack/retire"))
    assert r.status_code == 200
    assert r.json()["status"] == "not_installed"
    again = client.post(
        "/v1/admin/anatomy-pack/retire", headers=signed("POST", "/v1/admin/anatomy-pack/retire")
    )
    assert again.status_code == 404
    assert again.json()["error"]["code"] == "pack_not_installed"
    path = "/v1/admin/builtin-heads/model_female/retire"
    r = client.post(path, headers=signed("POST", path))
    assert r.json() == {
        "kind": "builtin_head",
        "headId": "model_female",
        "retired": True,
        "retiredAs": r.json()["retiredAs"],
        "status": "not_installed",
    }
    layers = client.get("/v1/anatomy/layers", headers=signed("GET", "/v1/anatomy/layers")).json()
    assert {i["id"]: i["status"] for i in layers["items"]}["muscles"] == "not_installed"
    job = submit(client, {"orgId": ORG, "source": "model_female"}).json()
    assert wait(client, job["jobId"])["error"]["code"] == "builtin_not_installed"


def _post_multipart(
    client: TestClient, path: str, fields: dict[str, str], files: dict, lang: str | None = None
):
    body, ctype = multipart(fields, files)
    extra = {"Content-Type": ctype}
    if lang:
        extra["Accept-Language"] = lang
    return client.post(path, content=body, headers=signed("POST", path, body, extra=extra))


def test_photo_analysis_endpoint(client: TestClient) -> None:
    from .helpers import jpeg, real_face_rgb

    face = jpeg(real_face_rgb("man"))
    r = _post_multipart(
        client,
        "/v1/photo-analysis",
        {"orgId": ORG, "view": "front"},
        {"photo": ("f.jpg", face, "image/jpeg")},
        "en",
    )
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["view"] == "front"
    assert body["passed"] is True
    assert len(body["checks"]) == 12
    assert body["checks"][0]["message"] == "Good light."
    assert len(body["landmarks"]) == 478
    assert body["proportions"]["facialThirds"]["upperBoundary"] in ("hairline_detected", "forehead_landmark")
    bad_view = _post_multipart(
        client,
        "/v1/photo-analysis",
        {"orgId": ORG, "view": "selfie"},
        {"photo": ("f.jpg", face, "image/jpeg")},
    )
    assert bad_view.status_code == 400
    junk = _post_multipart(
        client,
        "/v1/photo-analysis",
        {"orgId": ORG, "view": "front"},
        {"photo": ("f.jpg", b"junk", "image/jpeg")},
    )
    assert junk.status_code == 400
    assert junk.json()["error"]["code"] == "photo_unreadable"
    big = _post_multipart(
        client,
        "/v1/photo-analysis",
        {"orgId": ORG, "view": "front"},
        {"photo": ("f.jpg", b"\xff" * (3 * 1024 * 1024), "image/jpeg")},
    )
    assert big.status_code == 413
    assert big.json()["error"]["code"] == "photo_too_large"
    assert big.json()["error"]["details"] == {"photo": "photo"}


def test_wrinkle_analysis_endpoint(client: TestClient) -> None:
    from .wrinkle_fixtures import wrinkle_case

    photos, _ = wrinkle_case(0.8)
    files = {k: (f"{k}.jpg", v, "image/jpeg") for k, v in photos.items()}
    r = _post_multipart(client, "/v1/wrinkle-analysis", {"orgId": ORG}, files)
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["method"] == "ridge-energy-v1"
    assert {x["id"] for x in body["regions"]} == {
        "glabella",
        "forehead",
        "periorbital_left",
        "periorbital_right",
    }
    assert all(0 <= x["grade"] <= 4 for x in body["regions"])
    assert body["label"].startswith("Estimativa")
    only_neutral = _post_multipart(
        client, "/v1/wrinkle-analysis", {"orgId": ORG}, {"neutral": files["neutral"]}
    )
    assert only_neutral.status_code == 400
    blank = io.BytesIO()
    Image.fromarray(np.full((1920, 1440, 3), 180, np.uint8)).save(blank, format="JPEG")
    no_face = _post_multipart(
        client,
        "/v1/wrinkle-analysis",
        {"orgId": ORG},
        {"neutral": files["neutral"], "frown": ("b.jpg", blank.getvalue(), "image/jpeg")},
    )
    assert no_face.status_code == 422
    assert no_face.json()["error"]["code"] == "face_not_found"
    assert no_face.json()["error"]["details"] == {"photo": "frown"}
