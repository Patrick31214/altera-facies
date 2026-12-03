"""Installable pack overlay under the data directory, taking precedence over the read-only mounts.

Layout (`<data_dir>/packs/`):

    anatomy/current.json                pointer {"dir", "sha256", "installedAt", "packId", "packVersion"}
    anatomy/<version>/pack.json ...     installed anatomy pack versions
    builtin/<headId>/current.json       pointer, as above
    builtin/<headId>/<version>/<headId>/head.json ...
    retired/<timestamp>-<kind>-<id>-<version>/   every replaced or retired pack, with retired.json (never deleted)
    staging/<uuid>/                     uploads being verified (work area)
    .lock                               advisory lock: exclusive while installing or retiring, shared while reading

Installation is atomic: the upload is verified and unpacked in `staging/`, renamed into place, then the pointer
file is replaced with one `os.replace`. Readers (API and job workers) resolve the pointer under a shared lock, so
they see either the old pack or the new one, never a mix. `digest()` changes whenever a pointer changes; workers
compare it before every job and reload the anatomy pack when it differs.
"""

from __future__ import annotations

import contextlib
import fcntl
import hashlib
import json
import os
from collections.abc import Iterator
from dataclasses import dataclass
from datetime import UTC, datetime
from pathlib import Path
from typing import Any, Final

from face_engine.builtin.heads import BUILTIN_IDS
from face_engine.ids import uuid7
from face_engine.morphable.model import MorphableModel
from face_engine.packs.verify import KIND_ANATOMY, KIND_BUILTIN, VerifyResult, discard_staging, verify_archive

POINTER: Final = "current.json"


class PackInvalidError(Exception):
    def __init__(self, result: VerifyResult) -> None:
        super().__init__("pack_invalid")
        self.result = result


class PackNotInstalledError(Exception):
    pass


@dataclass(frozen=True)
class PackLocation:
    root: Path
    """For anatomy: the pack directory. For a built-in head: the directory that holds `<headId>/head.json`."""
    source: str
    """"installed" (overlay), "mounted" (FACE_ENGINE_*_DIR) or "none"."""
    sha256: str | None
    """SHA-256 of the installed ZIP (overlay) or of the manifest file (mounted); None when there is nothing."""


def _sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as fh:
        for chunk in iter(lambda: fh.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def _now() -> datetime:
    return datetime.now(UTC)


def _stamp(now: datetime) -> str:
    return now.strftime("%Y%m%dT%H%M%S%fZ")


class PackStore:
    def __init__(self, data_dir: Path, anatomy_dir: Path, builtin_dir: Path) -> None:
        self.root = data_dir / "packs"
        self.anatomy_dir = anatomy_dir
        self.builtin_dir = builtin_dir

    # --- locking ---------------------------------------------------------------------------------------------
    @contextlib.contextmanager
    def _lock(self, exclusive: bool) -> Iterator[None]:
        self.root.mkdir(parents=True, exist_ok=True, mode=0o700)
        fd = os.open(self.root / ".lock", os.O_RDWR | os.O_CREAT, 0o600)
        try:
            fcntl.flock(fd, fcntl.LOCK_EX if exclusive else fcntl.LOCK_SH)
            yield
        finally:
            fcntl.flock(fd, fcntl.LOCK_UN)
            os.close(fd)

    def reading(self) -> contextlib.AbstractContextManager[None]:
        """Hold while resolving and loading a pack so an install cannot move it mid-read."""
        return self._lock(exclusive=False)

    # --- pointers --------------------------------------------------------------------------------------------
    def _kind_dir(self, kind: str, head_id: str | None) -> Path:
        if kind == KIND_ANATOMY:
            return self.root / "anatomy"
        if head_id not in BUILTIN_IDS:
            raise ValueError(f"unknown built-in head {head_id}")
        assert head_id is not None
        return self.root / "builtin" / head_id

    def _pointer(self, kind: str, head_id: str | None) -> dict[str, Any] | None:
        path = self._kind_dir(kind, head_id) / POINTER
        try:
            doc = json.loads(path.read_text("utf-8"))
        except FileNotFoundError:
            return None
        return doc if isinstance(doc, dict) and isinstance(doc.get("dir"), str) else None

    def digest(self) -> str:
        """Changes whenever an installed pack changes (cheap: reads the small pointer files)."""
        h = hashlib.sha256()
        with self.reading():
            for kind, head_id in [(KIND_ANATOMY, None), *((KIND_BUILTIN, i) for i in BUILTIN_IDS)]:
                p = self._kind_dir(kind, head_id) / POINTER
                h.update(f"{kind}:{head_id}:".encode())
                with contextlib.suppress(FileNotFoundError):
                    h.update(p.read_bytes())
                h.update(b"\n")
        return h.hexdigest()

    def anatomy_location(self) -> PackLocation:
        ptr = self._pointer(KIND_ANATOMY, None)
        if ptr is not None:
            root = self._kind_dir(KIND_ANATOMY, None) / ptr["dir"]
            if (root / "pack.json").is_file():
                return PackLocation(root, "installed", str(ptr.get("sha256")))
        manifest = self.anatomy_dir / "pack.json"
        if manifest.is_file():
            return PackLocation(self.anatomy_dir, "mounted", _sha256_file(manifest))
        return PackLocation(self.anatomy_dir, "none", None)

    def builtin_location(self, head_id: str) -> PackLocation:
        ptr = self._pointer(KIND_BUILTIN, head_id)
        if ptr is not None:
            root = self._kind_dir(KIND_BUILTIN, head_id) / ptr["dir"]
            if (root / head_id / "head.json").is_file():
                return PackLocation(root, "installed", str(ptr.get("sha256")))
        manifest = self.builtin_dir / head_id / "head.json"
        if manifest.is_file():
            return PackLocation(self.builtin_dir, "mounted", _sha256_file(manifest))
        return PackLocation(self.builtin_dir, "none", None)

    # --- verification and installation -----------------------------------------------------------------------
    def new_staging(self) -> Path:
        d = self.root / "staging"
        d.mkdir(parents=True, exist_ok=True, mode=0o700)
        return d / uuid7()

    def verify(
        self, kind: str, archive: Path, model: MorphableModel, *, head_id: str | None = None
    ) -> VerifyResult:
        """Dry run: nothing is installed."""
        staging = self.new_staging()
        try:
            return verify_archive(kind, archive, staging, model, head_id=head_id)
        finally:
            discard_staging(staging)

    def install(
        self, kind: str, archive: Path, model: MorphableModel, *, head_id: str | None = None
    ) -> tuple[VerifyResult, str]:
        """Verify and install atomically; returns (report, sha256 of the archive). Raises PackInvalidError."""
        sha = _sha256_file(archive)
        staging = self.new_staging()
        try:
            res = verify_archive(kind, archive, staging, model, head_id=head_id)
            if not res.ok or res.content_dir is None:
                raise PackInvalidError(res)
            ident = res.ident or "pack"
            with self._lock(exclusive=True):
                now = _now()
                base = self._kind_dir(kind, head_id if kind == KIND_BUILTIN else None)
                base.mkdir(parents=True, exist_ok=True, mode=0o700)
                version = f"{_stamp(now)}-{sha[:12]}"
                res.content_dir.rename(base / version)
                previous = self._pointer(kind, head_id if kind == KIND_BUILTIN else None)
                pointer = {
                    "dir": version,
                    "sha256": sha,
                    "installedAt": now.isoformat().replace("+00:00", "Z"),
                    "kind": kind,
                    "id": ident,
                    "packVersion": res.pack_version,
                }
                tmp = base / (POINTER + ".tmp")
                tmp.write_text(json.dumps(pointer, sort_keys=True), "utf-8")
                tmp.replace(base / POINTER)
                if previous is not None:
                    self._retire_version(kind, base, previous, now, reason="replaced")
            return res, sha
        finally:
            discard_staging(staging)

    def _retire_version(
        self, kind: str, base: Path, pointer: dict[str, Any], now: datetime, *, reason: str
    ) -> str:
        retired = self.root / "retired"
        retired.mkdir(parents=True, exist_ok=True, mode=0o700)
        name = f"{_stamp(now)}-{kind}-{pointer.get('id', 'pack')}-{pointer['dir']}"
        src = base / str(pointer["dir"])
        dest = retired / name
        if src.exists():
            src.rename(dest)
        else:
            dest.mkdir()
        record = {**pointer, "retiredAt": now.isoformat().replace("+00:00", "Z"), "reason": reason}
        (dest / "retired.json").write_text(json.dumps(record, sort_keys=True), "utf-8")
        return name

    def retire(self, kind: str, *, head_id: str | None = None) -> str:
        """Move the installed overlay pack to `retired/`; returns its retired name. Raises PackNotInstalledError."""
        key = head_id if kind == KIND_BUILTIN else None
        with self._lock(exclusive=True):
            pointer = self._pointer(kind, key)
            if pointer is None:
                raise PackNotInstalledError(kind)
            base = self._kind_dir(kind, key)
            name = self._retire_version(kind, base, pointer, _now(), reason="retired")
            # The pointer itself moves into the retired record (kept, never deleted).
            (base / POINTER).replace(self.root / "retired" / name / POINTER)
            return name
