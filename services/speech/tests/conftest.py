from __future__ import annotations

import io
import math
import struct
import threading
import time
import wave
from collections.abc import Iterator
from dataclasses import dataclass, field

import pytest
from fastapi.testclient import TestClient
from pydantic import SecretStr

from speech.app import create_app
from speech.auth import signature
from speech.config import Settings
from speech.errors import SpeechError
from speech.transcriber import SegmentOut, Transcription

KEY = "test-key-0123456789abcdef0123456789abcdef"


@dataclass
class FakeTranscriber:
    """Records calls and answers a fixed transcript (or raises / blocks when told to)."""

    model_name: str = "fake-whisper"
    is_ready: bool = True
    calls: list[tuple[int, str | None]] = field(default_factory=list)
    error: SpeechError | None = None
    gate: threading.Event | None = None

    def ready(self) -> bool:
        return self.is_ready

    def transcribe(self, audio: bytes, language: str | None) -> Transcription:
        self.calls.append((len(audio), language))
        if self.gate is not None:
            self.gate.wait(5)
        if self.error is not None:
            raise self.error
        return Transcription(
            text="Aplicado toxina A, quatro unidades na glabela.",
            language=language or "pt",
            language_probability=0.98,
            duration_seconds=4.2,
            speech_seconds=3.9,
            segments=[
                SegmentOut(0, 0.0, 2.1, "Aplicado toxina A,", -0.2, 0.01),
                SegmentOut(1, 2.1, 4.2, "quatro unidades na glabela.", -0.3, 0.02),
            ],
        )


def make_settings(**overrides: object) -> Settings:
    base: dict[str, object] = {"hmac_key": SecretStr(KEY), "env": "test", "max_body_mb": 1}
    base.update(overrides)
    return Settings(**base)  # type: ignore[arg-type]


@pytest.fixture
def fake() -> FakeTranscriber:
    return FakeTranscriber()


@pytest.fixture
def client(fake: FakeTranscriber) -> Iterator[TestClient]:
    with TestClient(create_app(make_settings(), fake)) as c:
        yield c


def signed_headers(
    method: str, path: str, body: bytes, *, ts: int | None = None, key: str = KEY
) -> dict[str, str]:
    stamp = str(int(time.time()) if ts is None else ts)
    return {
        "X-AF-Timestamp": stamp,
        "X-AF-Signature": signature(key.encode(), stamp, method, path, body),
    }


def wav_bytes(seconds: float, *, frequency: float = 440.0, rate: int = 16_000, silent: bool = False) -> bytes:
    """A mono 16-bit PCM WAV made in memory (a tone, or silence)."""
    frames = int(seconds * rate)
    buf = io.BytesIO()
    with wave.open(buf, "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(rate)
        amp = 0 if silent else 8000
        w.writeframes(
            b"".join(
                struct.pack("<h", int(amp * math.sin(2 * math.pi * frequency * i / rate)))
                for i in range(frames)
            )
        )
    return buf.getvalue()
