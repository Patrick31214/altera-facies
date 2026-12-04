"""Runtime configuration, read once from the environment.

Every variable is documented in `.env.example`. Secrets (HMAC key, result key) only ever come from the
environment and are never logged.
"""

from __future__ import annotations

import base64
import binascii
from enum import StrEnum
from functools import lru_cache
from pathlib import Path

from pydantic import Field, SecretStr, field_validator, model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict


class ModelBackend(StrEnum):
    """Which morphable head model the engine runs on."""

    FLAME = "flame"
    """FLAME 2023 Open (CC-BY-4.0). The only backend allowed in production."""
    SYNTHETIC = "synthetic"
    """Small procedural model with the FLAME structure, for development and tests only."""


class Environment(StrEnum):
    PRODUCTION = "production"
    STAGING = "staging"
    DEVELOPMENT = "development"
    TEST = "test"


class DevicePreference(StrEnum):
    AUTO = "auto"
    CPU = "cpu"
    GPU = "gpu"


class ModelSettings(BaseSettings):
    """The head-model part of the configuration: enough for the offline tools (asset converters)."""

    model_config = SettingsConfigDict(env_prefix="FACE_ENGINE_", extra="ignore", frozen=True)

    env: Environment = Environment.PRODUCTION
    model_backend: ModelBackend = ModelBackend.FLAME
    flame_model_path: Path = Path("/models/flame/flame2023_Open.pkl")
    flame_model_sha256: str = ""
    flame_uv_path: Path | None = None
    flame_uv_sha256: str = ""

    @field_validator("flame_model_sha256", "flame_uv_sha256")
    @classmethod
    def _hex_digest(cls, value: str) -> str:
        value = value.strip().lower()
        if value and (len(value) != 64 or any(c not in "0123456789abcdef" for c in value)):
            raise ValueError("SHA-256 values must be 64 hexadecimal characters")
        return value

    @model_validator(mode="after")
    def _production_rules(self) -> ModelSettings:
        if self.env in (Environment.PRODUCTION, Environment.STAGING):
            if self.model_backend is not ModelBackend.FLAME:
                raise ValueError(
                    "FACE_ENGINE_MODEL_BACKEND=synthetic is for development and tests only; "
                    "production and staging run on FLAME 2023 Open"
                )
            if not self.flame_model_sha256:
                raise ValueError("FACE_ENGINE_FLAME_MODEL_SHA256 is required in production and staging")
        return self


class Settings(ModelSettings):
    model_config = SettingsConfigDict(env_prefix="FACE_ENGINE_", extra="ignore", frozen=True)

    hmac_key: SecretStr = Field(..., description="Shared HMAC-SHA256 key (contracts.md section 4).")
    result_key: SecretStr = Field(
        ..., description="Base64 of 32 random bytes; encrypts job results at rest (AES-256-GCM)."
    )

    data_dir: Path = Path("/var/lib/face-engine")
    temp_dir: Path = Path("/tmp/face-engine")  # noqa: S108 - private per-container temp area
    cache_dir: Path = Path("/var/cache/face-engine")
    builtin_dir: Path = Path("/models/builtin")
    anatomy_dir: Path = Path("/models/anatomy")

    workers: int = Field(2, ge=1, le=64)
    threads_per_worker: int = Field(2, ge=1, le=64)
    tenant_max_running: int = Field(1, ge=1, le=64)
    tenant_max_queued: int = Field(20, ge=1, le=10_000)
    job_timeout_s: int = Field(300, ge=10, le=3600)
    result_ttl_s: int = Field(3600, ge=60, le=7 * 24 * 3600)
    max_upload_mb: int = Field(150, ge=1, le=150)
    max_pack_mb: int = Field(512, ge=1, le=2048)
    """Upload limit for pack archives (admin pack endpoints)."""
    max_photo_mb: int = Field(25, ge=1, le=150)
    """Per-photo limit of the synchronous analysis endpoints."""
    tenant_max_sync: int = Field(4, ge=1, le=64)
    """Concurrent synchronous analyses per organisation (429 beyond it)."""
    ar_texture_size: int = Field(1024, ge=256, le=4096)
    signature_window_s: int = Field(300, ge=30, le=300)
    device: DevicePreference = DevicePreference.AUTO
    texture_size: int = Field(2048, ge=256, le=4096)
    log_level: str = "INFO"

    @field_validator("hmac_key")
    @classmethod
    def _hmac_key_strength(cls, value: SecretStr) -> SecretStr:
        if len(value.get_secret_value().encode("utf-8")) < 32:
            raise ValueError("FACE_ENGINE_HMAC_KEY must be at least 32 bytes")
        return value

    @field_validator("result_key")
    @classmethod
    def _result_key_format(cls, value: SecretStr) -> SecretStr:
        try:
            raw = base64.b64decode(value.get_secret_value(), validate=True)
        except (binascii.Error, ValueError) as exc:
            raise ValueError("FACE_ENGINE_RESULT_KEY must be base64") from exc
        if len(raw) != 32:
            raise ValueError("FACE_ENGINE_RESULT_KEY must decode to exactly 32 bytes")
        return value

    @field_validator("texture_size", "ar_texture_size")
    @classmethod
    def _power_of_two(cls, value: int) -> int:
        if value & (value - 1):
            raise ValueError("FACE_ENGINE_TEXTURE_SIZE and FACE_ENGINE_AR_TEXTURE_SIZE must be powers of two")
        return value

    @property
    def result_key_bytes(self) -> bytes:
        return base64.b64decode(self.result_key.get_secret_value())

    @property
    def hmac_key_bytes(self) -> bytes:
        return self.hmac_key.get_secret_value().encode("utf-8")

    @property
    def max_upload_bytes(self) -> int:
        return self.max_upload_mb * 1024 * 1024

    @property
    def max_pack_bytes(self) -> int:
        return self.max_pack_mb * 1024 * 1024

    @property
    def max_photo_bytes(self) -> int:
        return self.max_photo_mb * 1024 * 1024


@lru_cache(maxsize=1)
def get_settings() -> Settings:
    return Settings()  # values come from the environment
