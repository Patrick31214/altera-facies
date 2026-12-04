"""Whisper inference behind a small protocol (tests use a fake).

The audio is decoded from memory (PyAV through faster-whisper) into a 16 kHz mono float32 array; nothing is
written to disk. The model is loaded from a local directory only (`local_files_only`): the service never
downloads anything at runtime.
"""

from __future__ import annotations

import io
import logging
import threading
import time
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Protocol

from speech.errors import SpeechError

log = logging.getLogger("speech.transcriber")

SAMPLE_RATE = 16_000

# Whisper language codes for the platform locales ("auto" lets the model detect it).
LANGUAGES: dict[str, str | None] = {"pt-BR": "pt", "pt": "pt", "en": "en", "es": "es", "auto": None}

# Vocabulary hints for facial-aesthetics dictation (no patient data): they bias the decoder towards the
# terms professionals actually say, which Whisper otherwise often misspells.
DOMAIN_PROMPTS: dict[str | None, str] = {
    "pt": (
        "Prontuário de harmonização orofacial. Toxina botulínica, ácido hialurônico, bioestimulador, "
        "hialuronidase, glabela, corrugador, prócero, frontal, pés de galinha, sulco nasogeniano, "
        "lábio superior, mento, mandíbula, masseter, lote, unidades, mililitros, intercorrências, retorno."
    ),
    "en": (
        "Facial aesthetics clinical record. Botulinum toxin, hyaluronic acid filler, biostimulator, "
        "hyaluronidase, glabella, corrugator, procerus, frontalis, crow's feet, nasolabial fold, upper lip, "
        "chin, jawline, masseter, lot, units, millilitres, complications, follow-up."
    ),
    "es": (
        "Historia clínica de medicina estética facial. Toxina botulínica, ácido hialurónico, bioestimulador, "
        "hialuronidasa, glabela, corrugador, prócer, frontal, patas de gallo, surco nasogeniano, labio "
        "superior, mentón, mandíbula, masetero, lote, unidades, mililitros, complicaciones, retorno."
    ),
    None: "",
}


@dataclass(frozen=True)
class SegmentOut:
    id: int
    start: float
    end: float
    text: str
    avg_logprob: float | None = None
    no_speech_prob: float | None = None


@dataclass(frozen=True)
class Transcription:
    text: str
    language: str
    language_probability: float | None
    duration_seconds: float
    speech_seconds: float | None
    segments: list[SegmentOut] = field(default_factory=list)


class Transcriber(Protocol):
    model_name: str

    def ready(self) -> bool: ...

    def transcribe(self, audio: bytes, language: str | None) -> Transcription: ...


def decode(audio: bytes, max_seconds: int) -> Any:
    """Decodes any container/codec PyAV supports (WebM/Opus, Ogg, MP4/AAC, WAV, MP3) from memory."""
    if not audio:
        raise SpeechError(422, "audio_empty")
    from faster_whisper.audio import decode_audio

    try:
        samples = decode_audio(io.BytesIO(audio), sampling_rate=SAMPLE_RATE)
    except Exception as error:  # PyAV raises many specific types; the type alone is logged, never the audio.
        log.info("audio not decodable", extra={"error_type": type(error).__name__})
        raise SpeechError(422, "audio_unreadable") from error
    seconds = len(samples) / SAMPLE_RATE
    if seconds <= 0.05:
        raise SpeechError(422, "audio_empty")
    if seconds > max_seconds:
        raise SpeechError(
            422, "audio_too_long", details={"durationSeconds": round(seconds, 2)}, limitSeconds=max_seconds
        )
    return samples


class WhisperTranscriber:
    """faster-whisper (CTranslate2) on CPU. Thread-safe: CTranslate2 serialises per model replica."""

    def __init__(
        self,
        model_dir: Path,
        *,
        model_name: str,
        compute_type: str,
        cpu_threads: int,
        workers: int,
        beam_size: int,
        vad_filter: bool,
        max_audio_seconds: int,
    ) -> None:
        self.model_dir = model_dir
        self.model_name = model_name
        self.compute_type = compute_type
        self.cpu_threads = cpu_threads
        self.workers = workers
        self.beam_size = beam_size
        self.vad_filter = vad_filter
        self.max_audio_seconds = max_audio_seconds
        self._model: Any = None
        self._lock = threading.Lock()

    def load(self) -> None:
        """Loads the model from the local directory (fails clearly when the files are missing)."""
        if not (self.model_dir / "model.bin").is_file():
            raise FileNotFoundError(
                f"Whisper model not found in {self.model_dir} (expected model.bin): bake it into the image "
                "(see Dockerfile) or mount it read-only."
            )
        from faster_whisper import WhisperModel

        started = time.monotonic()
        with self._lock:
            self._model = WhisperModel(
                str(self.model_dir),
                device="cpu",
                compute_type=self.compute_type,
                cpu_threads=self.cpu_threads,
                num_workers=self.workers,
                local_files_only=True,
            )
        log.info(
            "model loaded", extra={"model": self.model_name, "ms": int((time.monotonic() - started) * 1000)}
        )

    def ready(self) -> bool:
        return self._model is not None

    def transcribe(self, audio: bytes, language: str | None) -> Transcription:
        if self._model is None:
            raise SpeechError(503, "not_ready")
        samples = decode(audio, self.max_audio_seconds)
        segments, info = self._model.transcribe(
            samples,
            language=language,
            task="transcribe",
            beam_size=self.beam_size,
            vad_filter=self.vad_filter,
            condition_on_previous_text=False,
            initial_prompt=DOMAIN_PROMPTS.get(language) or None,
            without_timestamps=False,
        )
        out: list[SegmentOut] = []
        for index, seg in enumerate(segments):
            text = str(seg.text).strip()
            if not text:
                continue
            out.append(
                SegmentOut(
                    id=index,
                    start=round(float(seg.start), 2),
                    end=round(float(seg.end), 2),
                    text=text,
                    avg_logprob=_maybe_float(getattr(seg, "avg_logprob", None)),
                    no_speech_prob=_maybe_float(getattr(seg, "no_speech_prob", None)),
                )
            )
        duration = float(getattr(info, "duration", len(samples) / SAMPLE_RATE))
        after_vad = getattr(info, "duration_after_vad", None)
        return Transcription(
            text=" ".join(s.text for s in out).strip(),
            language=str(info.language),
            language_probability=_maybe_float(getattr(info, "language_probability", None)),
            duration_seconds=round(duration, 2),
            speech_seconds=round(float(after_vad), 2) if after_vad is not None else None,
            segments=out,
        )


def _maybe_float(value: object) -> float | None:
    if value is None:
        return None
    try:
        return round(float(value), 4)  # type: ignore[arg-type]
    except (TypeError, ValueError):
        return None
