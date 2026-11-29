"""A built-in head asset made from the synthetic model (tests only; the licensed heads come later)."""

from __future__ import annotations

import hashlib
import io
import json
from pathlib import Path

import numpy as np
from PIL import Image

from .helpers import model_and_assets, subject, texture


def write_builtin(
    root: Path, head_id: str = "model_female", *, template_sha: str | None = None
) -> np.ndarray:
    model, _ = model_and_assets()
    d = root / head_id
    d.mkdir(parents=True, exist_ok=True)
    subj = subject(51 if head_id == "model_female" else 52, 0.6)
    offsets = np.zeros((model.n_vertices, 3), dtype="<f4")
    offsets[:, 2] = 0.0005 * np.sin(model.v_template[:, 1] * 80.0)
    buf = io.BytesIO()
    Image.fromarray(texture(512)).save(buf, format="PNG")
    albedo = buf.getvalue()
    (d / "albedo.png").write_bytes(albedo)
    (d / "offsets.f32").write_bytes(offsets.tobytes())
    doc = {
        "format": "af-builtin-head",
        "version": 1,
        "id": head_id,
        "licence": {"id": "test", "commercialUse": True, "attribution": "test fixture"},
        "template": {"model": model.name, "sha256": template_sha or model.sha256, "uvLayout": model.uv.name},
        "shape": [float(x) for x in subj.betas[:20]],
        "files": {
            "albedo": {"file": "albedo.png", "sha256": hashlib.sha256(albedo).hexdigest()},
            "offsets": {"file": "offsets.f32", "sha256": hashlib.sha256(offsets.tobytes()).hexdigest()},
        },
    }
    (d / "head.json").write_text(json.dumps(doc))
    betas = np.zeros(model.n_shape)
    betas[:20] = subj.betas[:20]
    return np.asarray(model.shaped(betas) + offsets.astype(np.float64))
