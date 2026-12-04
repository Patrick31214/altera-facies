from __future__ import annotations

import hashlib
import hmac
import time

import pytest
from fastapi.testclient import TestClient

from speech.app import create_app
from speech.auth import ReplayCache, signature
from tests.conftest import KEY, FakeTranscriber, make_settings, signed_headers, wav_bytes

PATH = "/v1/transcriptions/pt-BR"


def post(client: TestClient, body: bytes, headers: dict[str, str], path: str = PATH):  # type: ignore[no-untyped-def]
    return client.post(path, content=body, headers={"content-type": "audio/wav", **headers})


def test_reference_signature_matches_the_contract() -> None:
    body = b"audio"
    expected = hmac.new(
        KEY.encode(),
        f"1700000000\nPOST\n{PATH}\n{hashlib.sha256(body).hexdigest()}".encode(),
        hashlib.sha256,
    ).hexdigest()
    assert signature(KEY.encode(), "1700000000", "post", PATH, body) == expected


def test_health_and_ready_need_no_signature(client: TestClient) -> None:
    health = client.get("/health")
    assert health.status_code == 200
    assert health.json() == {"status": "ok", "model": "fake-whisper", "ready": True, "version": "1.0.0"}
    assert health.headers["x-request-id"]
    assert client.get("/ready").status_code == 200


def test_ready_is_503_until_the_model_is_loaded(fake: FakeTranscriber) -> None:
    fake.is_ready = False
    with TestClient(create_app(make_settings(), fake)) as c:
        r = c.get("/ready")
        assert r.status_code == 503
        assert r.json()["ready"] is False


def test_missing_signature(client: TestClient, fake: FakeTranscriber) -> None:
    r = post(client, b"x", {})
    assert r.status_code == 401
    assert r.json()["error"]["code"] == "missing_signature"
    assert r.json()["error"]["message"] == "Requisição sem assinatura de serviço."
    assert fake.calls == []


def test_wrong_key_and_tampered_body_are_refused(client: TestClient, fake: FakeTranscriber) -> None:
    body = wav_bytes(0.5)
    r = post(client, body, signed_headers("POST", PATH, body, key="another-key-0123456789abcdef0123456789"))
    assert r.status_code == 401
    assert r.json()["error"]["code"] == "invalid_signature"
    tampered = post(client, body + b"\0", signed_headers("POST", PATH, body))
    assert tampered.json()["error"]["code"] == "invalid_signature"
    assert fake.calls == []


def test_the_signature_covers_the_path_and_method(client: TestClient) -> None:
    body = wav_bytes(0.5)
    other_path = post(client, body, signed_headers("POST", "/v1/transcriptions/en", body))
    assert other_path.json()["error"]["code"] == "invalid_signature"
    other_method = post(client, body, signed_headers("PUT", PATH, body))
    assert other_method.json()["error"]["code"] == "invalid_signature"


def test_uppercase_hex_is_refused(client: TestClient) -> None:
    body = wav_bytes(0.5)
    headers = signed_headers("POST", PATH, body)
    headers["X-AF-Signature"] = headers["X-AF-Signature"].upper()
    assert post(client, body, headers).json()["error"]["code"] == "invalid_signature"


@pytest.mark.parametrize("offset", [-301, 301, -10_000])
def test_timestamps_outside_the_window_are_refused(client: TestClient, offset: int) -> None:
    body = wav_bytes(0.5)
    r = post(client, body, signed_headers("POST", PATH, body, ts=int(time.time()) + offset))
    assert r.status_code == 401
    assert r.json()["error"]["code"] == "signature_expired"


def test_non_numeric_timestamp(client: TestClient) -> None:
    r = post(client, b"x", {"X-AF-Timestamp": "yesterday", "X-AF-Signature": "ab"})
    assert r.json()["error"]["code"] == "signature_expired"


def test_replays_are_refused(client: TestClient, fake: FakeTranscriber) -> None:
    body = wav_bytes(0.5)
    headers = signed_headers("POST", PATH, body)
    assert post(client, body, headers).status_code == 200
    again = post(client, body, headers)
    assert again.status_code == 401
    assert again.json()["error"]["code"] == "replay_detected"
    assert len(fake.calls) == 1


def test_query_strings_are_refused(client: TestClient) -> None:
    body = wav_bytes(0.5)
    r = post(client, body, signed_headers("POST", PATH, body), path=f"{PATH}?language=en")
    assert r.status_code == 400
    assert r.json()["error"]["code"] == "query_not_allowed"


def test_bodies_over_the_limit_are_refused_before_hashing(client: TestClient) -> None:
    body = b"\0" * (1024 * 1024 + 1)
    r = post(client, body, signed_headers("POST", PATH, body))
    assert r.status_code == 413
    assert r.json()["error"]["code"] == "payload_too_large"
    assert "1 MB" in r.json()["error"]["message"]


def test_messages_follow_accept_language(client: TestClient) -> None:
    r = client.post(PATH, content=b"x", headers={"accept-language": "en-US,en;q=0.9"})
    assert r.json()["error"]["message"] == "The request has no service signature."
    r = client.post(PATH, content=b"x", headers={"accept-language": "es"})
    assert r.json()["error"]["message"] == "La solicitud no tiene firma de servicio."


def test_replay_cache_forgets_after_twice_the_window() -> None:
    cache = ReplayCache(300)
    assert cache.check_and_add("a", 1000.0)
    assert not cache.check_and_add("a", 1100.0)
    assert cache.check_and_add("a", 1000.0 + 601)
    cache.check_and_add("b", 5000.0)
    assert len(cache) == 1  # "a" swept


def test_short_keys_are_rejected() -> None:
    with pytest.raises(ValueError, match="at least 32"):
        make_settings(hmac_key="short")
