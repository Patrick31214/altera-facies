#!/usr/bin/env python3
"""Proves, without Xcode, that the development API stays out of TestServer and Release builds.

The mock server, its development seed, the Simulator camera and the "ambiente de demonstração"
label live in two folders. This check fails when:
  - a file in those folders is missing from AF_DEVELOPMENT_SOURCES (Config/Base.xcconfig);
  - TestServer or Release does not exclude AF_DEVELOPMENT_SOURCES;
  - TestServer or Release defines DEBUG, or fills API_BASE_URL with plain http;
  - app code names a development type outside an `#if DEBUG` block.
The macOS job (scripts/check-configurations.sh) then builds both configurations and searches the
products for those types.
"""
from __future__ import annotations

import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DEVELOPMENT_DIRS = [ROOT / "Packages/Networking/Sources/NetworkingMock", ROOT / "App/Development"]
DEVELOPMENT_TYPES = ["DevelopmentAPI", "MockAPIClient", "DevelopmentSeed", "SimulatedCaptureSource", "NetworkingMock"]
APP_SOURCES = ROOT / "App/Sources"


def xcconfig(name: str) -> dict[str, str]:
    values: dict[str, str] = {}
    for raw in (ROOT / "Config" / name).read_text(encoding="utf-8").splitlines():
        line = raw.split("//", 1)[0].strip()
        if line.startswith("#include") or "=" not in line:
            continue
        key, value = line.split("=", 1)
        values[key.strip()] = value.strip()
    return values


def debug_only_violations(path: Path) -> list[str]:
    """Lines naming a development type that are not inside `#if DEBUG` (nesting-aware)."""
    stack: list[bool] = []  # True while the enclosing branch is DEBUG-only
    problems: list[str] = []
    for number, raw in enumerate(path.read_text(encoding="utf-8").splitlines(), 1):
        line = raw.strip()
        if line.startswith("#if"):
            condition = line[3:].strip()
            stack.append(condition == "DEBUG" or condition.startswith("DEBUG &&") or condition.endswith("&& DEBUG"))
            continue
        if line.startswith("#elseif") or line.startswith("#else"):
            if stack:
                stack[-1] = False
            continue
        if line.startswith("#endif"):
            if stack:
                stack.pop()
            continue
        code = line.split("//", 1)[0]
        if any(re.search(rf"\b{t}\b", code) for t in DEVELOPMENT_TYPES) and not any(stack):
            problems.append(f"{path.relative_to(ROOT)}:{number}: {line}")
    return problems


def main() -> int:
    errors: list[str] = []
    base = xcconfig("Base.xcconfig")
    listed = set(base.get("AF_DEVELOPMENT_SOURCES", "").split())
    for directory in DEVELOPMENT_DIRS:
        for f in sorted(p for p in directory.iterdir() if p.is_file()):
            if f.name not in listed:
                errors.append(f"{f.relative_to(ROOT)} is development-only but missing from AF_DEVELOPMENT_SOURCES")
    for f in listed:
        if not any((d / f).exists() for d in DEVELOPMENT_DIRS):
            errors.append(f"AF_DEVELOPMENT_SOURCES lists {f}, which is not in a development folder")

    for name in ("TestServer.xcconfig", "Release.xcconfig"):
        values = xcconfig(name)
        if values.get("EXCLUDED_SOURCE_FILE_NAMES") != "$(AF_DEVELOPMENT_SOURCES)":
            errors.append(f"{name} must set EXCLUDED_SOURCE_FILE_NAMES = $(AF_DEVELOPMENT_SOURCES)")
        if "DEBUG" in values.get("SWIFT_ACTIVE_COMPILATION_CONDITIONS", "").split():
            errors.append(f"{name} must not define DEBUG")
        if values.get("AF_ALLOWS_LOOPBACK_HTTP", "NO") != "NO" and "AF_ALLOWS_LOOPBACK_HTTP" in values:
            errors.append(f"{name} must not allow plain http")
        url = values.get("API_BASE_URL", "")
        if url and not url.startswith("https:"):
            errors.append(f"{name}: API_BASE_URL must use https (got {url})")
    if "DEBUG" not in xcconfig("Debug.xcconfig").get("SWIFT_ACTIVE_COMPILATION_CONDITIONS", "").split():
        errors.append("Debug.xcconfig must define DEBUG")

    for swift in sorted(APP_SOURCES.rglob("*.swift")):
        errors.extend(f"{p}  (development type outside #if DEBUG)" for p in debug_only_violations(swift))

    for e in errors:
        print(f"error: {e}", file=sys.stderr)
    if errors:
        return 1
    print(f"development sources ({len(listed)} files) are Debug-only; TestServer and Release exclude them")
    return 0


if __name__ == "__main__":
    sys.exit(main())
