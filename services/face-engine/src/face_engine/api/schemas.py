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
    sha256: str | None = Field(
        None, description="SHA-256 of the installed pack archive (overlay) or of the mounted pack.json."
    )


class BuiltinModel(Model):
    id: Literal["model_female", "model_male"]
    label: str
    status: Literal["installed", "not_installed"]
    source: Literal["installed", "mounted", "none"] = Field(
        description="installed: uploaded through the admin API (overlay); mounted: FACE_ENGINE_BUILTIN_DIR."
    )
    sha256: str | None = Field(
        description="SHA-256 of the installed archive (overlay) or of the mounted head.json."
    )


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


class PackTemplate(Model):
    model: str | None
    sha256: str | None
    matches: bool


class PackFile(Model):
    path: str
    sha256: str
    size: int
    ok: bool


class PackProblem(Model):
    code: str = Field(description="Stable snake_case problem code.")
    message: str


class PackReport(Model):
    kind: Literal["anatomy", "builtin_head"]
    ok: bool
    packId: str | None = Field(None, description="Anatomy packs only.")
    headId: str | None = Field(None, description="Built-in heads only.")
    packVersion: str | None
    vendor: str | None
    licence: dict[str, Any]
    commercialUse: bool
    template: PackTemplate
    files: list[PackFile]
    layers: list[str]
    problems: list[PackProblem]


class PackInstallResponse(PackReport):
    installed: Literal[True]
    sha256: str = Field(description="SHA-256 of the uploaded archive.")


class PackRetireResponse(Model):
    kind: Literal["anatomy", "builtin_head"]
    headId: str | None = None
    retired: Literal[True]
    retiredAs: str = Field(description="Name of the retired record under <data_dir>/packs/retired/.")
    status: str = Field(
        description="Status after retirement (from the mounted directory, else not_installed)."
    )
