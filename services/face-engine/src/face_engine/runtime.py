"""Engine runtime: loads the head model and derived assets once per process and runs jobs."""

from __future__ import annotations

import logging
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import numpy as np

from face_engine.anatomy.pack import AnatomyPack, AnatomyPackIncompatibleError, layer_statuses, load_pack
from face_engine.builtin.heads import BUILTIN_IDS, head_status, load_builtin, reconstruct_builtin
from face_engine.config import ModelBackend, Settings
from face_engine.device import Device, detect_device
from face_engine.morphable.assets import ModelAssets, assets_for
from face_engine.morphable.flame import load_flame
from face_engine.morphable.model import MorphableModel
from face_engine.morphable.synthetic import build_synthetic_model
from face_engine.pipeline.outputs import finalize
from face_engine.pipeline.photos import PhotoInput, reconstruct_photos
from face_engine.pipeline.scan import reconstruct_scan
from face_engine.quality.gate import ViewLabel

log = logging.getLogger(__name__)

SOURCES = ("patient_photos", "patient_scan", "model_female", "model_male")
Progress = Callable[[str, float], None]


@dataclass
class EngineContext:
    settings: Settings
    model: MorphableModel
    assets: ModelAssets
    anatomy: AnatomyPack | None
    anatomy_incompatible: bool
    device: Device

    def info(self) -> dict[str, Any]:
        return {
            "model": {
                "name": self.model.name,
                "sha256": self.model.sha256,
                "licence": self.model.licence,
                "attribution": self.model.attribution,
                "uvLayout": self.model.uv.name,
                "nShape": self.model.n_shape,
                "nExpression": self.model.n_expr,
            },
            "device": {"kind": self.device.kind, "name": self.device.name},
            "anatomy": {
                "pack": None if self.anatomy is None else self.anatomy.summary(),
                "layers": layer_statuses(self.anatomy, incompatible=self.anatomy_incompatible),
            },
            "builtinModels": [
                {"id": i, "status": head_status(self.settings.builtin_dir, i)} for i in BUILTIN_IDS
            ],
            "textureSize": self.settings.texture_size,
        }


def load_model(settings: Settings) -> MorphableModel:
    if settings.model_backend is ModelBackend.FLAME:
        return load_flame(
            settings.flame_model_path,
            settings.flame_model_sha256,
            uv_path=settings.flame_uv_path,
            uv_sha256=settings.flame_uv_sha256,
        )
    log.warning("running on the SYNTHETIC development model (not for production)")
    return build_synthetic_model()


def load_context(settings: Settings) -> EngineContext:
    model = load_model(settings)
    assets = assets_for(model)
    incompatible = False
    try:
        anatomy = load_pack(settings.anatomy_dir, model_name=model.name, model_sha256=model.sha256)
    except AnatomyPackIncompatibleError:
        log.exception("installed anatomy pack is incompatible with the head model; layers stay unavailable")
        anatomy = None
        incompatible = True
    device = detect_device(settings.device.value)
    return EngineContext(settings, model, assets, anatomy, incompatible, device)


def warm_up(ctx: EngineContext) -> None:
    """Compile kernels and precompute per-model tables before the first job (keeps job latency low)."""
    from face_engine.landmarks.detector import detector  # noqa: PLC0415
    from face_engine.render.raster import warm_up as raster_warm_up  # noqa: PLC0415

    raster_warm_up()
    size = ctx.settings.texture_size
    ctx.assets.uv_raster(size)
    ctx.assets.uv_raster(max(size // 2, 256))
    detector().detect(np.zeros((64, 64, 3), dtype=np.uint8))


def run_job(
    ctx: EngineContext, spec: dict[str, Any], progress: Progress
) -> tuple[dict[str, bytes], dict[str, Any]]:
    source = spec["source"]
    locale = spec.get("locale", "pt-BR")
    size = ctx.settings.texture_size
    input_dir = Path(spec["inputDir"])
    if source == "patient_photos":
        photos = [
            PhotoInput(ViewLabel(label), (input_dir / name).read_bytes())
            for label, name in sorted(spec["photos"].items())
        ]
        head = reconstruct_photos(ctx.assets, photos, locale=locale, texture_size=size, progress=progress)
    elif source == "patient_scan":
        head = reconstruct_scan(
            ctx.assets,
            input_dir / spec["scan"],
            locale=locale,
            texture_size=size,
            device=ctx.device,
            progress=progress,
        )
    elif source in BUILTIN_IDS:
        progress("builtin", 0.2)
        builtin = load_builtin(ctx.settings.builtin_dir, source, ctx.model)
        head = reconstruct_builtin(ctx.model, builtin, size, locale)
    else:  # pragma: no cover - validated by the API
        raise ValueError(f"unknown source {source}")
    files, summary = finalize(ctx.assets, head, anatomy=ctx.anatomy, progress=progress)
    summary["anatomy"]["layers"] = layer_statuses(
        ctx.anatomy, incompatible=ctx.anatomy_incompatible, locale=locale
    )
    return files, summary
