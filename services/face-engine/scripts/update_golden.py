"""Regenerate tests/golden/photos_case.json after an intentional change of the pipeline's numerical behaviour."""

from __future__ import annotations

import json
import os
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
os.environ.setdefault("FACE_ENGINE_ENV", "test")

from tests.golden_case import run_golden_case  # noqa: E402

out = ROOT / "tests" / "golden" / "photos_case.json"
out.write_text(
    json.dumps(run_golden_case(), indent=2, sort_keys=True, ensure_ascii=False) + "\n", encoding="utf-8"
)
print(out)
