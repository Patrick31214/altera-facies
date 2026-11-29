"""Contract error format: {"error": {"code", "message" (pt-BR by default), "details", "requestId"}}."""

from __future__ import annotations

import json
from typing import Any

from face_engine.i18n import has_key, t


def error_payload(
    code: str,
    locale: str,
    request_id: str,
    *,
    message_key: str | None = None,
    details: dict[str, Any] | None = None,
    **params: object,
) -> dict[str, Any]:
    key = message_key or f"error.{code}"
    if not has_key(key):
        key = "error.internal"
    return {
        "error": {
            "code": code,
            "message": t(key, locale, **params),
            "details": details or {},
            "requestId": request_id,
        }
    }


def error_body(code: str, locale: str, request_id: str, **params: object) -> bytes:
    payload = error_payload(code, locale, request_id, message_key=None, details=None, **params)
    return json.dumps(payload, ensure_ascii=False).encode("utf-8")
