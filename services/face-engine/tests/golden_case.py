"""The fixed input behind the golden outputs (tests/golden/*.json); regenerate with scripts/update_golden.py."""

from __future__ import annotations

import json
from typing import Any

import numpy as np

from face_engine.export.gltf import read_glb
from face_engine.pipeline.outputs import finalize
from face_engine.pipeline.photos import reconstruct_photos

from .helpers import gt_detector_for, model_and_assets, photo_inputs, render_photos, subject


def run_golden_case() -> dict[str, Any]:
    _, assets = model_and_assets()
    photos = render_photos(subject(77, 0.8), landmark_noise_px=1.0, seed=77)
    head = reconstruct_photos(
        assets,
        photo_inputs(photos),
        locale="pt-BR",
        texture_size=512,
        progress=lambda s, f: None,
        detect=gt_detector_for(photos),
    )
    files, _ = finalize(assets, head, anatomy=None)
    gltf, _ = read_glb(files["head.glb"])
    meas = json.loads(files["measurements.json"])
    meas["symmetry"].pop("plane")
    return {
        "measurements": meas,
        "shape": json.loads(files["model_params.json"])["shape"][:12],
        "regions": {
            r["id"]: int((np.frombuffer(files["regions.u8"], dtype=np.uint8) == i).sum())
            for i, r in enumerate(json.loads(files["regions.json"])["regions"])
        },
        "lods": [
            {
                "vertices": gltf["accessors"][m["primitives"][0]["attributes"]["POSITION"]]["count"],
                "indices": gltf["accessors"][m["primitives"][0]["indices"]]["count"],
            }
            for m in gltf["meshes"]
        ],
    }
