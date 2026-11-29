"""Response schemas (documented in the OpenAPI export)."""

from __future__ import annotations

from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field

JobStatus = Literal["queued", "running", "succeeded", "failed", "cancelled"]
Source = Literal["patient_photos", "patient_scan", "model_female", "model_male"]


class Model(BaseModel):
    model_config = ConfigDict(populate_by_name=True, extra="forbid")


class ErrorDetail(Model):
    code: str = Field(description="Stable snake_case error code.")
    message: str = Field(description="Human-readable message (pt-BR by default; Accept-Language: en, es).")
    details: dict[str, Any] = Field(default_factory=dict)
    requestId: str


class ErrorResponse(Model):
    error: ErrorDetail


class Progress(Model):
    stage: str
    fraction: float = Field(ge=0.0, le=1.0)


class JobError(Model):
    code: str
    message: str
    details: dict[str, Any] = Field(default_factory=dict)


class FileEntry(Model):
    name: str
    size: int
    sha256: str
    contentType: str
    url: str = Field(description="Path of the file endpoint for this job.")


class Usage(Model):
    cpuSeconds: float
    wallSeconds: float


class JobView(Model):
    jobId: str
    orgId: str
    source: Source
    status: JobStatus
    createdAt: str
    startedAt: str | None
    finishedAt: str | None
    progress: Progress
    error: JobError | None
    usage: Usage | None
    resultExpired: bool
    statusUrl: str
    resultUrl: str


class FilesResponse(Model):
    jobId: str
    files: list[FileEntry]
    result: dict[str, Any] = Field(
        description="Summary: fidelity, accuracy, measurements, quality, anatomy layers."
    )


class LayerStatus(Model):
    id: str
    label: str
    status: Literal["available", "installed", "not_installed", "incompatible"]


class LayersResponse(Model):
    items: list[LayerStatus]
    nextCursor: None = None
    pack: dict[str, Any] | None


class BuiltinModel(Model):
    id: Literal["model_female", "model_male"]
    label: str
    status: Literal["installed", "not_installed"]


class BuiltinModelsResponse(Model):
    items: list[BuiltinModel]
    nextCursor: None = None


class IntakeRequest(Model):
    paused: bool


class IntakeResponse(Model):
    paused: bool


class CancelAllResponse(Model):
    cancelled: int


class EngineInfo(Model):
    version: str
    model: dict[str, Any]
    device: dict[str, Any]
    anatomy: dict[str, Any]
    builtinModels: list[dict[str, Any]]
    textureSize: int
    limits: dict[str, Any]
    intakePaused: bool
    queue: dict[str, int]
