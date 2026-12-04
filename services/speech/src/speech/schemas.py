"""Response bodies (JSON field names follow the platform API: camelCase)."""

from __future__ import annotations

from pydantic import BaseModel, Field


class Segment(BaseModel):
    id: int
    start: float = Field(description="Seconds from the start of the audio.")
    end: float
    text: str
    avgLogprob: float | None = None
    noSpeechProb: float | None = None


class TranscriptionResult(BaseModel):
    text: str
    language: str = Field(description="ISO 639-1 language of the speech (requested or detected).")
    languageProbability: float | None = None
    durationSeconds: float = Field(description="Duration of the decoded audio.")
    speechSeconds: float | None = Field(None, description="Duration that contained speech (after the VAD).")
    segments: list[Segment]
    model: str
    processingMs: int


class Health(BaseModel):
    status: str
    model: str
    ready: bool
    version: str
