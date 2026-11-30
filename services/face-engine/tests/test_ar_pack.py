"""AR layer packs (mediapipe_face_v1): texture placement, depth shading, muscle id map, deterministic bytes."""

from __future__ import annotations

import hashlib
import io
import json
import zipfile
from pathlib import Path

import numpy as np
import pytest
from PIL import Image

from face_engine.anatomy.ar_pack import (
    UV_LAYOUT,
    ArPackCache,
    LayerNotInstalledError,
    ar_pack_bytes,
    bake_ar_layer,
)
from face_engine.anatomy.pack import load_pack
from face_engine.landmarks.canonical import canonical_face

from .anatomy_fixtures import write_pack
from .helpers import model_and_assets

SIZE = 256


@pytest.fixture(scope="module")
def pack(tmp_path_factory: pytest.TempPathFactory):
    model, _ = model_and_assets()
    root = write_pack(tmp_path_factory.mktemp("ar") / "pack")
    return load_pack(root, model_name=model.name, model_sha256=model.sha256)


def _at(img: np.ndarray, landmark: int) -> np.ndarray:
    u, v = canonical_face().uv[landmark]
    n = img.shape[0]
    return img[round((1.0 - v) * n - 0.5), round(u * n - 0.5)]


def test_layers_land_where_the_structures_are(pack) -> None:
    _, assets = model_and_assets()
    muscles = bake_ar_layer(assets, pack, "muscles", SIZE)
    bone = bake_ar_layer(assets, pack, "bone", SIZE)
    assert muscles.texture.shape == (SIZE, SIZE, 4)
    # The fixture's muscle patch lies 3 mm under the forehead; the bone shell 8 mm under forehead, cheeks and chin.
    assert _at(muscles.texture, 151)[3] > 200
    assert tuple(_at(muscles.texture, 151)[:3]) == (0xC6, 0x5A, 0x5C)
    assert _at(muscles.texture, 4)[3] == 0  # nose tip: no muscle in the fixture
    assert _at(bone.texture, 4)[3] == 0
    assert _at(bone.texture, 151)[3] > 0
    assert _at(bone.texture, 205)[3] > 0  # cheek
    # Deeper is more transparent.
    assert _at(bone.texture, 151)[3] < _at(muscles.texture, 151)[3]
    # Arteries: the fixture vessel runs 4 mm deep from the ala (98) to the mouth corner (61).
    arteries = bake_ar_layer(assets, pack, "arteries", SIZE)
    uv = canonical_face().uv
    path = [uv[98] + (uv[61] - uv[98]) * s for s in np.linspace(0.2, 0.8, 7)]
    a = arteries.texture[..., 3]
    vals = [
        a[round((1 - v) * SIZE - 0.5) - 1 : round((1 - v) * SIZE - 0.5) + 2,
          round(u * SIZE - 0.5) - 1 : round(u * SIZE - 0.5) + 2].max()
        for u, v in path
    ]  # fmt: skip
    assert min(vals) > 0
    assert (a > 0).mean() < 0.02


def test_muscle_id_map(pack) -> None:
    _, assets = model_and_assets()
    bake = bake_ar_layer(assets, pack, "muscles", SIZE)
    assert bake.id_map is not None
    assert bake.structures == [
        {
            "id": "test_forehead_patch",
            "label": {"pt-BR": "estrutura de teste", "en": "test structure", "es": "estructura de prueba"},
            "index": 1,
        }
    ]
    assert _at(bake.id_map, 151) == 1
    assert _at(bake.id_map, 4) == 0
    assert np.array_equal(bake.id_map > 0, bake.texture[..., 3] > 0)
    assert bake_ar_layer(assets, pack, "bone", SIZE).id_map is None


def test_zip_content_and_determinism(pack, tmp_path: Path) -> None:
    _, assets = model_and_assets()
    data = ar_pack_bytes(assets, pack, "muscles", SIZE)
    assert data == ar_pack_bytes(assets, pack, "muscles", SIZE)
    zf = zipfile.ZipFile(io.BytesIO(data))
    assert sorted(zf.namelist()) == ["ids.png", "pack.json", "texture.png"]
    doc = json.loads(zf.read("pack.json"))
    assert doc["layerId"] == "muscles"
    assert doc["uvLayout"] == UV_LAYOUT
    assert doc["version"] == "0.0.1+ar1"
    assert doc["texture"] == "texture.png"
    assert doc["textureSHA256"] == hashlib.sha256(zf.read("texture.png")).hexdigest()
    assert doc["idMap"] == "ids.png"
    assert doc["idMapSHA256"] == hashlib.sha256(zf.read("ids.png")).hexdigest()
    assert doc["licence"].endswith("test fixture")
    assert doc["structures"][0]["index"] == 1
    tex = Image.open(io.BytesIO(zf.read("texture.png")))
    assert tex.mode == "RGBA"
    assert tex.size == (SIZE, SIZE)
    bone = json.loads(
        zipfile.ZipFile(io.BytesIO(ar_pack_bytes(assets, pack, "bone", SIZE))).read("pack.json")
    )
    assert "structures" not in bone
    assert "idMap" not in bone
    cache = ArPackCache(tmp_path)
    first = cache.get(assets, pack, "muscles", SIZE)
    assert first == data
    assert cache.path(assets, pack, "muscles", SIZE).is_file()
    assert cache.get(assets, pack, "muscles", SIZE) == data


def test_missing_layer_is_refused(pack, tmp_path: Path) -> None:
    _, assets = model_and_assets()
    with pytest.raises(LayerNotInstalledError):
        bake_ar_layer(assets, pack, "veins", SIZE)
    with pytest.raises(LayerNotInstalledError):
        ArPackCache(tmp_path).get(assets, pack, "nerves", SIZE)
