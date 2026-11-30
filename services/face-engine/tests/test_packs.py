"""Pack overlay: archive verification, atomic installation, retirement (never deletion) and context reloads."""

from __future__ import annotations

import io
import json
import warnings
import zipfile
from pathlib import Path

import pytest

from face_engine.packs.store import PackInvalidError, PackNotInstalledError, PackStore
from face_engine.packs.verify import KIND_ANATOMY, KIND_BUILTIN

from .anatomy_fixtures import write_pack
from .builtin_fixtures import write_builtin
from .helpers import model_and_assets


def zip_dir(root: Path, *, prefix: str = "", extra: dict[str, bytes] | None = None) -> bytes:
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as zf:
        for p in sorted(root.rglob("*")):
            if p.is_file():
                zf.write(p, prefix + p.relative_to(root).as_posix())
        with warnings.catch_warnings():
            warnings.simplefilter("ignore", UserWarning)  # some tests write a duplicate entry on purpose
            for name, data in (extra or {}).items():
                zf.writestr(name, data)
    return buf.getvalue()


def anatomy_zip(tmp: Path, **kw: object) -> bytes:
    return zip_dir(write_pack(tmp / "anatomy-src", **kw))  # type: ignore[arg-type]


def builtin_zip(tmp: Path, head_id: str = "model_female", **kw: object) -> bytes:
    write_builtin(tmp / "builtin-src", head_id, **kw)  # type: ignore[arg-type]
    return zip_dir(tmp / "builtin-src" / head_id)


def _store(tmp: Path) -> PackStore:
    return PackStore(tmp / "data", tmp / "mounted-anatomy", tmp / "mounted-builtin")


def _archive(tmp: Path, data: bytes, name: str = "upload.zip") -> Path:
    p = tmp / name
    p.write_bytes(data)
    return p


def _codes(res) -> set[str]:
    return {p.code for p in res.problems}


def test_anatomy_archive_verifies(tmp_path: Path) -> None:
    model, _ = model_and_assets()
    res = _store(tmp_path).verify(KIND_ANATOMY, _archive(tmp_path, anatomy_zip(tmp_path)), model)
    assert res.ok, res.problems
    doc = res.to_json("pt-BR")
    assert doc["packId"] == "test-pack"
    assert doc["commercialUse"] is True
    assert doc["template"] == {"model": model.name, "sha256": model.sha256, "matches": True}
    assert doc["layers"] == ["arteries", "bone", "muscles"]
    assert {f["path"] for f in doc["files"]} >= {"pack.json", "anchors.json", "layers/bone.glb"}
    assert all(f["ok"] for f in doc["files"])
    # Nothing was installed by a dry run, and the work area is gone.
    assert not (tmp_path / "data" / "packs" / "anatomy").exists()
    assert list((tmp_path / "data" / "packs" / "staging").iterdir()) == []


def test_a_single_top_folder_is_accepted(tmp_path: Path) -> None:
    model, _ = model_and_assets()
    data = zip_dir(write_pack(tmp_path / "src"), prefix="vendor-pack/")
    assert _store(tmp_path).verify(KIND_ANATOMY, _archive(tmp_path, data), model).ok


@pytest.mark.parametrize(
    ("kwargs", "code"),
    [({"commercial": False}, "licence_not_commercial"), ({"template_sha": "f" * 64}, "template_mismatch")],
)
def test_manifest_refusals(tmp_path: Path, kwargs: dict, code: str) -> None:
    model, _ = model_and_assets()
    res = _store(tmp_path).verify(KIND_ANATOMY, _archive(tmp_path, anatomy_zip(tmp_path, **kwargs)), model)
    assert not res.ok
    assert code in _codes(res)
    msg = next(p for p in res.to_json("en")["problems"] if p["code"] == code)["message"]
    assert msg
    assert "{" not in msg


def test_archive_refusals(tmp_path: Path) -> None:
    model, _ = model_and_assets()
    store = _store(tmp_path)
    src = write_pack(tmp_path / "src")
    tampered = zip_dir(src, extra={"layers/bone.glb": b"x"})
    res = store.verify(KIND_ANATOMY, _archive(tmp_path, tampered, "a.zip"), model)
    assert "zip_unsafe_entry" in _codes(res)  # duplicate entry name
    (src / "layers" / "bone.glb").write_bytes((src / "layers" / "bone.glb").read_bytes() + b"\x00")
    res = store.verify(KIND_ANATOMY, _archive(tmp_path, zip_dir(src), "b.zip"), model)
    assert "checksum_mismatch" in _codes(res)
    escape = zip_dir(write_pack(tmp_path / "src2"), extra={"../evil.txt": b"x"})
    assert "zip_unsafe_entry" in _codes(
        store.verify(KIND_ANATOMY, _archive(tmp_path, escape, "c.zip"), model)
    )
    bomb = zip_dir(write_pack(tmp_path / "src3"), extra={"layers/zeros.bin": b"\x00" * (40 * 1024 * 1024)})
    assert "zip_bomb" in _codes(store.verify(KIND_ANATOMY, _archive(tmp_path, bomb, "d.zip"), model))
    junk = zip_dir(write_pack(tmp_path / "src4"), extra={"notes.txt": b"hello"})
    assert "unlisted_file" in _codes(store.verify(KIND_ANATOMY, _archive(tmp_path, junk, "e.zip"), model))
    not_zip = store.verify(KIND_ANATOMY, _archive(tmp_path, b"not a zip", "f.zip"), model)
    assert _codes(not_zip) == {"zip_invalid"}
    src5 = write_pack(tmp_path / "src5")
    m = json.loads((src5 / "pack.json").read_text())
    m["layers"][0]["id"] = "skin"
    (src5 / "pack.json").write_text(json.dumps(m))
    assert "layer_unknown" in _codes(
        store.verify(KIND_ANATOMY, _archive(tmp_path, zip_dir(src5), "g.zip"), model)
    )


def test_builtin_archive_verifies_and_checks_the_id(tmp_path: Path) -> None:
    model, _ = model_and_assets()
    store = _store(tmp_path)
    archive = _archive(tmp_path, builtin_zip(tmp_path))
    res = store.verify(KIND_BUILTIN, archive, model)
    assert res.ok, res.problems
    assert res.to_json("pt-BR")["headId"] == "model_female"
    with pytest.raises(PackInvalidError) as exc:
        store.install(KIND_BUILTIN, archive, model, head_id="model_male")
    assert "head_id_mismatch" in _codes(exc.value.result)


def test_install_replace_and_retire_keep_every_version(tmp_path: Path) -> None:
    model, _ = model_and_assets()
    store = _store(tmp_path)
    assert store.anatomy_location().source == "none"
    d0 = store.digest()
    res, sha = store.install(KIND_ANATOMY, _archive(tmp_path, anatomy_zip(tmp_path)), model)
    assert res.ok
    loc = store.anatomy_location()
    assert loc.source == "installed"
    assert loc.sha256 == sha
    assert (loc.root / "pack.json").is_file()
    d1 = store.digest()
    assert d1 != d0
    # A second version replaces the first, which moves to retired/ with a record.
    src = write_pack(tmp_path / "v2")
    m = json.loads((src / "pack.json").read_text())
    m["packVersion"] = "0.0.2"
    (src / "pack.json").write_text(json.dumps(m))
    _, sha2 = store.install(KIND_ANATOMY, _archive(tmp_path, zip_dir(src), "v2.zip"), model)
    assert store.anatomy_location().sha256 == sha2
    retired = sorted((tmp_path / "data" / "packs" / "retired").iterdir())
    assert len(retired) == 1
    assert (retired[0] / "pack.json").is_file()
    assert json.loads((retired[0] / "retired.json").read_text())["reason"] == "replaced"
    assert store.digest() not in (d0, d1)
    # Retire: the mounted pack (here: none) applies again; the retired version is kept.
    store.retire(KIND_ANATOMY)
    assert store.anatomy_location().source == "none"
    assert len(list((tmp_path / "data" / "packs" / "retired").iterdir())) == 2
    with pytest.raises(PackNotInstalledError):
        store.retire(KIND_ANATOMY)
    # The overlay takes precedence over a mounted pack, which comes back after retirement.
    write_pack(tmp_path / "mounted-anatomy")
    assert store.anatomy_location().source == "mounted"
    store.install(KIND_ANATOMY, _archive(tmp_path, anatomy_zip(tmp_path / "x"), "x.zip"), model)
    assert store.anatomy_location().source == "installed"
    store.retire(KIND_ANATOMY)
    assert store.anatomy_location().source == "mounted"


def test_builtin_install_and_context_reload(tmp_path: Path) -> None:
    from face_engine.config import Settings
    from face_engine.runtime import load_context

    settings = Settings(  # type: ignore[call-arg]
        data_dir=tmp_path / "data", anatomy_dir=tmp_path / "ma", builtin_dir=tmp_path / "mb"
    )
    ctx = load_context(settings)
    assert ctx.anatomy is None
    assert {m["id"]: m["status"] for m in ctx.builtin_models()}["model_male"] == "not_installed"
    model = ctx.model
    ctx.store.install(KIND_ANATOMY, _archive(tmp_path, anatomy_zip(tmp_path)), model)
    ctx.store.install(
        KIND_BUILTIN,
        _archive(tmp_path, builtin_zip(tmp_path, "model_male"), "m.zip"),
        model,
        head_id="model_male",
    )
    assert ctx.refresh_packs() is True
    assert ctx.anatomy is not None
    assert ctx.info()["anatomy"]["source"] == "installed"
    male = next(m for m in ctx.builtin_models() if m["id"] == "model_male")
    assert male["status"] == "installed"
    assert male["source"] == "installed"
    assert ctx.refresh_packs() is False
