"""Verification of pack archives before installation (dry run or install).

A pack archive is a ZIP whose root holds the pack directory exactly as it is mounted (`pack.json` + `layers/` +
`anchors.json` for an anatomy pack, `head.json` + its files for a built-in head); a single top-level folder that
holds it is accepted too. Checks, all reported (never only the first):

- archive safety: readable ZIP, at most MAX_ENTRIES entries, no absolute paths, `..`, backslashes, drive letters,
  symbolic links, encrypted or duplicated entries; per-file and total size limits; compression ratio limit
  (zip bombs); the bytes actually extracted are counted against the declared sizes;
- manifest: format and version, licence with `commercialUse: true`, template model and SHA-256 equal to the active
  head model's (and the UV layout for built-in heads), every listed file present with its SHA-256, no unlisted files;
- content: the extracted pack is loaded with the same loader the engine uses (`load_pack` / `load_builtin`), so a
  pack that verifies is a pack that runs.
"""

from __future__ import annotations

import hashlib
import json
import shutil
import stat
import zipfile
from dataclasses import dataclass, field
from pathlib import Path, PurePosixPath
from typing import Any, Final

from face_engine.anatomy.pack import (
    MAX_PACK_FILE_BYTES,
    PACK_FORMAT,
    PACK_LAYER_IDS,
    PACK_VERSION,
    AnatomyPackError,
    load_pack,
)
from face_engine.builtin.heads import BUILTIN_IDS, BuiltinHeadError, load_builtin
from face_engine.i18n import t
from face_engine.morphable.model import MorphableModel

KIND_ANATOMY: Final = "anatomy"
KIND_BUILTIN: Final = "builtin_head"
KINDS: Final = (KIND_ANATOMY, KIND_BUILTIN)
MAX_ENTRIES: Final = 4096
MAX_TOTAL_BYTES: Final = 2 * 1024 * 1024 * 1024
MAX_RATIO: Final = 200
RATIO_MIN_BYTES: Final = 1024 * 1024
CHUNK: Final = 1024 * 1024
REPORT_KEY: Final = "report"


@dataclass(frozen=True)
class Problem:
    code: str
    params: dict[str, str] = field(default_factory=dict)

    def to_json(self, locale: str) -> dict[str, str]:
        return {"code": self.code, "message": t(f"pack.problem.{self.code}", locale, **self.params)}


@dataclass
class FileCheck:
    path: str
    sha256: str
    size: int
    ok: bool


@dataclass
class VerifyResult:
    kind: str
    ident: str | None = None
    pack_version: str | None = None
    vendor: str | None = None
    licence: dict[str, Any] = field(default_factory=dict)
    template_model: str | None = None
    template_sha256: str | None = None
    template_matches: bool = False
    files: list[FileCheck] = field(default_factory=list)
    layers: list[str] = field(default_factory=list)
    problems: list[Problem] = field(default_factory=list)
    content_dir: Path | None = None
    """Extracted pack directory (the anatomy pack root, or the parent of `<headId>/` for a built-in head)."""

    @property
    def ok(self) -> bool:
        return not self.problems

    def add(self, code: str, **params: object) -> None:
        self.problems.append(Problem(code, {k: str(v) for k, v in params.items()}))

    def to_json(self, locale: str) -> dict[str, Any]:
        out: dict[str, Any] = {"kind": self.kind, "ok": self.ok}
        out["packId" if self.kind == KIND_ANATOMY else "headId"] = self.ident
        out.update(
            {
                "packVersion": self.pack_version,
                "vendor": self.vendor,
                "licence": self.licence,
                "commercialUse": self.licence.get("commercialUse") is True,
                "template": {
                    "model": self.template_model,
                    "sha256": self.template_sha256,
                    "matches": self.template_matches,
                },
                "files": [
                    {"path": f.path, "sha256": f.sha256, "size": f.size, "ok": f.ok}
                    for f in sorted(self.files, key=lambda f: f.path)
                ],
                "layers": sorted(self.layers),
                "problems": [p.to_json(locale) for p in self.problems],
            }
        )
        return out


def _unsafe_name(name: str) -> bool:
    if (
        not name
        or "\x00" in name
        or "\\" in name
        or name.startswith("/")
        or (len(name) > 1 and name[1] == ":")
    ):
        return True
    parts = PurePosixPath(name).parts
    return any(p in ("..", ".") for p in parts)


def _check_archive(zf: zipfile.ZipFile, res: VerifyResult) -> list[zipfile.ZipInfo]:
    infos = zf.infolist()
    if len(infos) > MAX_ENTRIES:
        res.add("zip_too_many_entries", limit=MAX_ENTRIES)
        return []
    seen: set[str] = set()
    total = 0
    files: list[zipfile.ZipInfo] = []
    for info in infos:
        name = info.filename
        mode = (info.external_attr >> 16) & 0xFFFF
        if _unsafe_name(name) or stat.S_ISLNK(mode) or info.flag_bits & 0x1:
            res.add("zip_unsafe_entry", path=name)
            continue
        if name in seen:
            res.add("zip_unsafe_entry", path=name)
            continue
        seen.add(name)
        if info.is_dir():
            continue
        if info.file_size > MAX_PACK_FILE_BYTES:
            res.add("zip_file_too_large", path=name, limitMb=MAX_PACK_FILE_BYTES // (1024 * 1024))
            continue
        if info.file_size > RATIO_MIN_BYTES and info.file_size > MAX_RATIO * max(info.compress_size, 1):
            res.add("zip_bomb", path=name)
            continue
        total += info.file_size
        files.append(info)
    if total > MAX_TOTAL_BYTES:
        res.add("zip_too_large", limitMb=MAX_TOTAL_BYTES // (1024 * 1024))
    return files


def _strip_prefix(names: list[str], manifest: str) -> str:
    """'' when the manifest is at the root, else the single top-level folder that holds it."""
    if manifest in names:
        return ""
    tops = {n.split("/", 1)[0] for n in names}
    if len(tops) == 1:
        top = next(iter(tops))
        if f"{top}/{manifest}" in names:
            return top + "/"
    return ""


def _extract(
    zf: zipfile.ZipFile, infos: list[zipfile.ZipInfo], prefix: str, target: Path, res: VerifyResult
) -> dict[str, FileCheck]:
    out: dict[str, FileCheck] = {}
    for info in infos:
        rel = info.filename[len(prefix) :] if info.filename.startswith(prefix) else None
        if rel is None:
            res.add("unlisted_file", path=info.filename)
            continue
        dest = target / rel
        dest.parent.mkdir(parents=True, exist_ok=True)
        h = hashlib.sha256()
        size = 0
        with zf.open(info) as src, dest.open("wb") as fh:
            while chunk := src.read(CHUNK):
                size += len(chunk)
                if size > info.file_size:
                    res.add("zip_bomb", path=info.filename)
                    break
                h.update(chunk)
                fh.write(chunk)
        out[rel] = FileCheck(rel, h.hexdigest(), size, True)
    return out


def _listed(res: VerifyResult, files: dict[str, FileCheck], entry: Any, what: str) -> str | None:
    if not isinstance(entry, dict) or not isinstance(entry.get("file"), str):
        res.add("manifest_invalid", detail=f"{what}: missing file entry")
        return None
    rel = str(entry["file"])
    check = files.get(rel)
    if check is None or _unsafe_name(rel):
        res.add("file_missing", path=rel)
        return None
    if check.sha256 != str(entry.get("sha256", "")).lower():
        check.ok = False
        res.add("checksum_mismatch", path=rel)
    return rel


def _template(res: VerifyResult, doc: dict[str, Any], model: MorphableModel) -> None:
    tpl = doc.get("template") if isinstance(doc.get("template"), dict) else {}
    assert isinstance(tpl, dict)
    res.template_model = None if tpl.get("model") is None else str(tpl.get("model"))
    res.template_sha256 = None if tpl.get("sha256") is None else str(tpl.get("sha256")).lower()
    res.template_matches = res.template_model == model.name and res.template_sha256 == model.sha256
    if not res.template_matches:
        res.add("template_mismatch", model=model.name, sha256=model.sha256)


def _licence(res: VerifyResult, doc: dict[str, Any]) -> None:
    lic = doc.get("licence")
    res.licence = dict(lic) if isinstance(lic, dict) else {}
    if res.licence.get("commercialUse") is not True:
        res.add("licence_not_commercial")


def _verify_anatomy(
    res: VerifyResult, root: Path, files: dict[str, FileCheck], model: MorphableModel
) -> None:
    try:
        doc = json.loads((root / "pack.json").read_text("utf-8"))
    except (OSError, ValueError) as exc:
        res.add("manifest_invalid", detail=str(exc)[:200])
        return
    if not isinstance(doc, dict):
        res.add("manifest_invalid", detail="pack.json is not an object")
        return
    if doc.get("format") != PACK_FORMAT or doc.get("version") != PACK_VERSION:
        res.add("format_unsupported", expected=f"{PACK_FORMAT} v{PACK_VERSION}")
    res.ident = None if doc.get("packId") is None else str(doc.get("packId"))
    res.pack_version = None if doc.get("packVersion") is None else str(doc.get("packVersion"))
    res.vendor = None if doc.get("vendor") is None else str(doc.get("vendor"))
    if not res.ident or not res.pack_version or not res.vendor:
        res.add("manifest_invalid", detail="packId, packVersion and vendor are required")
    _licence(res, doc)
    _template(res, doc, model)
    if doc.get("units", "m") != "m":
        res.add("manifest_invalid", detail="units must be m")
    listed = {"pack.json"}
    layers = doc.get("layers") if isinstance(doc.get("layers"), list) else []
    assert isinstance(layers, list)
    if not layers:
        res.add("manifest_invalid", detail="no layers")
    for entry in layers:
        layer_id = entry.get("id") if isinstance(entry, dict) else None
        if layer_id not in PACK_LAYER_IDS:
            res.add("layer_unknown", layer=layer_id)
            continue
        if layer_id in res.layers:
            res.add("manifest_invalid", detail=f"duplicate layer {layer_id}")
        res.layers.append(str(layer_id))
        rel = _listed(res, files, entry, f"layer {layer_id}")
        if rel:
            listed.add(rel)
    for key in ("anchors", REPORT_KEY):
        if doc.get(key):
            rel = _listed(res, files, doc[key], key)
            if rel:
                listed.add(rel)
    for rel, check in files.items():
        if rel not in listed:
            check.ok = False
            res.add("unlisted_file", path=rel)
    if res.ok:
        try:
            load_pack(root, model_name=model.name, model_sha256=model.sha256)
        except (AnatomyPackError, ValueError, KeyError, IndexError, TypeError) as exc:
            res.add("content_invalid", detail=str(exc)[:300])


def _verify_builtin(
    res: VerifyResult, parent: Path, files: dict[str, FileCheck], model: MorphableModel, head_id: str | None
) -> None:
    try:
        doc = json.loads((parent / "_head" / "head.json").read_text("utf-8"))
    except (OSError, ValueError) as exc:
        res.add("manifest_invalid", detail=str(exc)[:200])
        return
    if not isinstance(doc, dict):
        res.add("manifest_invalid", detail="head.json is not an object")
        return
    if doc.get("format") != "af-builtin-head" or doc.get("version") != 1:
        res.add("format_unsupported", expected="af-builtin-head v1")
    res.ident = None if doc.get("id") is None else str(doc.get("id"))
    if res.ident not in BUILTIN_IDS:
        res.add("head_id_unknown", headId=res.ident)
    elif head_id is not None and res.ident != head_id:
        res.add("head_id_mismatch", expected=head_id, found=res.ident)
    res.pack_version = None if doc.get("headVersion") is None else str(doc.get("headVersion"))
    res.vendor = None if doc.get("vendor") is None else str(doc.get("vendor"))
    _licence(res, doc)
    _template(res, doc, model)
    tpl = doc.get("template") if isinstance(doc.get("template"), dict) else {}
    assert isinstance(tpl, dict)
    if tpl.get("uvLayout") != model.uv.name:
        res.add("uv_layout_mismatch", expected=model.uv.name)
    listed = {"head.json"}
    entries = doc.get("files") if isinstance(doc.get("files"), dict) else {}
    assert isinstance(entries, dict)
    if not entries.get("albedo"):
        res.add("manifest_invalid", detail="files.albedo is required")
    for key in ("albedo", "offsets", "normal"):
        if entries.get(key):
            rel = _listed(res, files, entries[key], key)
            if rel:
                listed.add(rel)
    if doc.get(REPORT_KEY):
        rel = _listed(res, files, doc[REPORT_KEY], REPORT_KEY)
        if rel:
            listed.add(rel)
    for rel, check in files.items():
        if rel not in listed:
            check.ok = False
            res.add("unlisted_file", path=rel)
    if res.ok and res.ident in BUILTIN_IDS:
        assert res.ident is not None
        final = parent / res.ident
        (parent / "_head").rename(final)
        try:
            load_builtin(parent, res.ident, model)
        except (BuiltinHeadError, ValueError, OSError) as exc:
            res.add("content_invalid", detail=str(exc)[:300])


def verify_archive(
    kind: str, archive: Path, staging: Path, model: MorphableModel, *, head_id: str | None = None
) -> VerifyResult:
    """Check `archive` and extract it under `staging` (created, must not exist)."""
    res = VerifyResult(kind)
    if kind not in KINDS:
        res.add("kind_unknown", kind=kind)
        return res
    staging.mkdir(parents=True, mode=0o700)
    manifest = "pack.json" if kind == KIND_ANATOMY else "head.json"
    try:
        with zipfile.ZipFile(archive) as zf:
            infos = _check_archive(zf, res)
            if not res.ok:
                return res
            prefix = _strip_prefix([i.filename for i in infos], manifest)
            if not any(i.filename == prefix + manifest for i in infos):
                res.add("manifest_missing", file=manifest)
                return res
            content = staging / ("pack" if kind == KIND_ANATOMY else "_head")
            content.mkdir()
            files = _extract(zf, infos, prefix, content, res)
    except (zipfile.BadZipFile, OSError, EOFError, NotImplementedError) as exc:
        res.add("zip_invalid", detail=str(exc)[:200])
        return res
    res.files = list(files.values())
    if res.problems:
        return res
    if kind == KIND_ANATOMY:
        _verify_anatomy(res, content, files, model)
        res.content_dir = content
    else:
        _verify_builtin(res, staging, files, model, head_id)
        res.content_dir = staging
    return res


def discard_staging(staging: Path) -> None:
    """Remove a staging work area (an unpacked upload, never an installed or retired pack)."""
    shutil.rmtree(staging, ignore_errors=True)
