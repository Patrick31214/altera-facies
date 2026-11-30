"""The real Whisper model, end to end (decode → CTranslate2 int8 on CPU → segments).

Skipped ONLY when the converted model files are absent (point SPEECH_TEST_MODEL_DIR at them; CI downloads
Systran/faster-whisper-tiny). The spoken fixture is synthesised with espeak-ng, which must then be installed:
a missing synthesiser fails the test instead of skipping it.
"""

from __future__ import annotations

import os
import shutil
import subprocess
import unicodedata
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from speech.app import build_transcriber, create_app
from tests.conftest import make_settings, signed_headers, wav_bytes

MODEL_DIR = Path(os.environ.get("SPEECH_TEST_MODEL_DIR", Path(__file__).parent / "models" / "whisper-tiny"))

pytestmark = [
    pytest.mark.model,
    pytest.mark.skipif(
        not (MODEL_DIR / "model.bin").is_file(), reason=f"no Whisper model files in {MODEL_DIR}"
    ),
]


def fold(text: str) -> str:
    return unicodedata.normalize("NFKD", text).encode("ascii", "ignore").decode().lower()


def spoken(text: str, voice: str) -> bytes:
    espeak = shutil.which("espeak-ng")
    assert espeak, "espeak-ng is required to synthesise the spoken fixture (apt-get install espeak-ng)"
    return subprocess.run(
        [espeak, "-v", voice, "-s", "130", "--stdout", text], check=True, capture_output=True
    ).stdout


@pytest.fixture(scope="module")
def client() -> TestClient:
    settings = make_settings(model_dir=MODEL_DIR, model_name="whisper-tiny", max_body_mb=16, beam_size=1)
    return TestClient(create_app(settings, build_transcriber(settings)))


def run(client: TestClient, body: bytes, language: str) -> dict[str, object]:
    path = f"/v1/transcriptions/{language}"
    with client:
        r = client.post(
            path, content=body, headers={"content-type": "audio/wav", **signed_headers("POST", path, body)}
        )
    assert r.status_code == 200, r.text
    return r.json()  # type: ignore[no-any-return]


def test_portuguese_numbers_are_recognised(client: TestClient) -> None:
    out = run(client, spoken("um, dois, três, quatro, cinco, seis.", "pt-br"), "pt-BR")
    text = fold(str(out["text"]))
    words = [("um", "1"), ("dois", "2"), ("tres", "3"), ("quatro", "4"), ("cinco", "5"), ("seis", "6")]
    found = sum(1 for word, digit in words if word in text or digit in text)
    assert found >= 4, out["text"]
    assert out["language"] == "pt"
    segments = out["segments"]
    assert isinstance(segments, list)
    assert segments
    assert all(s["end"] >= s["start"] for s in segments)
    assert float(out["durationSeconds"]) > 1.0  # type: ignore[arg-type]


def test_english_with_language_detection(client: TestClient) -> None:
    out = run(client, spoken("one, two, three, four, five.", "en-us"), "auto")
    text = fold(str(out["text"]))
    found = sum(
        1
        for w, d in [("one", "1"), ("two", "2"), ("three", "3"), ("four", "4"), ("five", "5")]
        if w in text or d in text
    )
    assert found >= 3, out["text"]
    assert out["language"] == "en"


def test_silence_gives_no_text(client: TestClient) -> None:
    out = run(client, wav_bytes(3.0, silent=True), "pt-BR")
    assert out["text"] == ""
    assert out["segments"] == []
