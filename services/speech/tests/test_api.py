from __future__ import annotations

import json
import threading
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from speech.app import create_app
from speech.cli import main as cli_main
from speech.errors import SpeechError
from speech.transcriber import decode
from tests.conftest import FakeTranscriber, make_settings, signed_headers, wav_bytes


def transcribe(
    client: TestClient, body: bytes, language: str = "pt-BR", content_type: str = "audio/webm", **h: str
):  # type: ignore[no-untyped-def]
    path = f"/v1/transcriptions/{language}"
    return client.post(
        path, content=body, headers={"content-type": content_type, **signed_headers("POST", path, body), **h}
    )


def test_transcribes_and_answers_segments_with_timings(client: TestClient, fake: FakeTranscriber) -> None:
    body = wav_bytes(1.0)
    r = transcribe(client, body, content_type="audio/wav")
    assert r.status_code == 200
    data = r.json()
    assert data["text"] == "Aplicado toxina A, quatro unidades na glabela."
    assert data["language"] == "pt"
    assert data["durationSeconds"] == 4.2
    assert data["speechSeconds"] == 3.9
    assert data["model"] == "fake-whisper"
    assert data["segments"][1] == {
        "id": 1,
        "start": 2.1,
        "end": 4.2,
        "text": "quatro unidades na glabela.",
        "avgLogprob": -0.3,
        "noSpeechProb": 0.02,
    }
    assert isinstance(data["processingMs"], int)
    assert fake.calls == [(len(body), "pt")]


@pytest.mark.parametrize(
    ("language", "whisper"), [("pt-BR", "pt"), ("en", "en"), ("es", "es"), ("auto", None)]
)
def test_platform_locales_map_to_whisper_languages(
    client: TestClient, fake: FakeTranscriber, language: str, whisper: str | None
) -> None:
    assert transcribe(client, b"abc", language=language).status_code == 200
    assert fake.calls[-1] == (3, whisper)


def test_unsupported_language(client: TestClient, fake: FakeTranscriber) -> None:
    r = transcribe(client, b"abc", language="fr")
    assert r.status_code == 422
    assert r.json()["error"]["code"] == "unsupported_language"
    assert fake.calls == []


def test_unsupported_content_type(client: TestClient) -> None:
    r = transcribe(client, b"abc", content_type="application/json")
    assert r.status_code == 415
    assert r.json()["error"]["details"] == {"contentType": "application/json"}


def test_empty_audio(client: TestClient) -> None:
    r = transcribe(client, b"")
    assert r.status_code == 422
    assert r.json()["error"]["code"] == "audio_empty"


def test_errors_of_the_engine_are_reported_in_the_contract_format(
    client: TestClient, fake: FakeTranscriber
) -> None:
    fake.error = SpeechError(422, "audio_too_long", details={"durationSeconds": 2000}, limitSeconds=1800)
    r = transcribe(client, b"abc", **{"accept-language": "en", "x-request-id": "req-1"})
    assert r.status_code == 422
    assert r.json() == {
        "error": {
            "code": "audio_too_long",
            "message": "Audio too long (limit 1800 s).",
            "details": {"durationSeconds": 2000},
            "requestId": "req-1",
        }
    }


def test_not_ready(fake: FakeTranscriber) -> None:
    fake.is_ready = False
    with TestClient(create_app(make_settings(), fake)) as c:
        r = transcribe(c, b"abc")
        assert r.status_code == 503
        assert r.json()["error"]["code"] == "not_ready"


def test_unknown_paths_are_404_in_the_contract_format(client: TestClient) -> None:
    body = b""
    r = client.get("/v1/nothing", headers=signed_headers("GET", "/v1/nothing", body))
    assert r.status_code == 404
    assert r.json()["error"]["code"] == "not_found"


def test_busy_beyond_the_waiting_room(fake: FakeTranscriber) -> None:
    fake.gate = threading.Event()
    with (
        TestClient(create_app(make_settings(max_concurrency=1, max_waiting=0), fake)) as c,
        ThreadPoolExecutor(2) as pool,
    ):
        first = pool.submit(transcribe, c, b"one")
        for _ in range(200):
            if fake.calls:
                break
            threading.Event().wait(0.01)
        second = transcribe(c, b"two")
        fake.gate.set()
        assert first.result().status_code == 200
    assert second.status_code == 503
    assert second.json()["error"]["code"] == "busy"


def test_decoding_happens_in_memory() -> None:
    samples = decode(wav_bytes(1.5), max_seconds=60)
    assert abs(len(samples) / 16_000 - 1.5) < 0.05
    with pytest.raises(SpeechError) as unreadable:
        decode(b"this is not audio at all" * 10, max_seconds=60)
    assert unreadable.value.code == "audio_unreadable"
    with pytest.raises(SpeechError) as empty:
        decode(b"", max_seconds=60)
    assert empty.value.code == "audio_empty"
    with pytest.raises(SpeechError) as long:
        decode(wav_bytes(3.0, silent=True), max_seconds=2)
    assert long.value.code == "audio_too_long"
    assert long.value.params == {"limitSeconds": 2}


def test_the_committed_openapi_document_is_up_to_date(tmp_path: Path) -> None:
    out = tmp_path / "openapi.json"
    cli_main(["openapi", "--output", str(out)])
    committed = Path(__file__).resolve().parents[1] / "openapi.json"
    assert json.loads(out.read_text()) == json.loads(committed.read_text())
