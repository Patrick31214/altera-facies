"""Runtime configuration, read once from the environment (every variable is documented in `.env.example`).

The HMAC key only ever comes from the environment and is never logged.
"""

from __future__ import annotations

from enum import StrEnum
from pathlib import Path

from pydantic import Field, SecretStr, field_validator
from pydantic_settings import BaseSettings, SettingsConfigDict


class Environment(StrEnum):
    PRODUCTION = "production"
    STAGING = "staging"
    DEVELOPMENT = "development"
    TEST = "test"


class ComputeType(StrEnum):
    """CTranslate2 compute types that run on CPU."""

    INT8 = "int8"
    INT8_FLOAT32 = "int8_float32"
    FLOAT32 = "float32"


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_prefix="SPEECH_", extra="ignore", frozen=True)

    env: Environment = Environment.PRODUCTION
    hmac_key: SecretStr = Field(..., description="Shared HMAC-SHA256 key (contracts.md section 4).")
    signature_window_s: int = Field(300, ge=30, le=900)

    model_dir: Path = Path("/models/whisper")
    """Directory of a CTranslate2-converted Whisper model (model.bin, config.json, tokenizer.json…)."""
    model_name: str = "whisper-small"
    """Label reported in results and health (the weights are OpenAI Whisper, MIT)."""
    compute_type: ComputeType = ComputeType.INT8
    cpu_threads: int = Field(0, ge=0, le=64)
    """0 = CTranslate2 decides (one per physical core)."""
    max_concurrency: int = Field(1, ge=1, le=16)
    """Transcriptions running at once (each uses `cpu_threads`)."""
    max_waiting: int = Field(8, ge=0, le=256)
    """Requests allowed to wait for a free slot; more are answered 503 busy (the worker retries)."""
    beam_size: int = Field(5, ge=1, le=10)
    vad_filter: bool = True

    max_body_mb: int = Field(64, ge=1, le=512)
    """Largest accepted audio body. The body is kept in memory only, never written to disk."""
    max_audio_seconds: int = Field(1800, ge=10, le=4 * 3600)

    host: str = "0.0.0.0"  # noqa: S104 - listens inside the container; reachable only from the private network
    port: int = 8090
    log_level: str = "info"

    @field_validator("hmac_key")
    @classmethod
    def _key_strength(cls, value: SecretStr) -> SecretStr:
        if len(value.get_secret_value()) < 32:
            raise ValueError("SPEECH_HMAC_KEY must be at least 32 characters")
        return value

    @property
    def max_body_bytes(self) -> int:
        return self.max_body_mb * 1024 * 1024

    @property
    def key_bytes(self) -> bytes:
        return self.hmac_key.get_secret_value().encode()
