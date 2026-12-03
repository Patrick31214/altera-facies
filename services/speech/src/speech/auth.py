"""Service-to-service authentication (contracts.md section 4), as a pure ASGI middleware.

Every request under /v1 must carry:
    X-AF-Timestamp: unix seconds
    X-AF-Signature: lowercase hex HMAC-SHA256(SPEECH_HMAC_KEY,
                    timestamp + "\\n" + METHOD + "\\n" + path + "\\n" + hex(sha256(body)))

Requests older (or further in the future) than the window are rejected, and so is any signature already
seen inside the window (replay). URL query strings are refused because the signature does not cover them:
everything the service needs is in the signed path and body.

The audio body is collected in memory only (with a hard size limit): it is never written to disk.
"""

from __future__ import annotations

import hashlib
import hmac
import threading
import time
import uuid
from collections.abc import Awaitable, Callable, MutableMapping
from typing import Any

from speech.errors import error_body, negotiate_locale

Scope = MutableMapping[str, Any]
Message = MutableMapping[str, Any]
Receive = Callable[[], Awaitable[Message]]
Send = Callable[[Message], Awaitable[None]]
ASGIApp = Callable[[Scope, Receive, Send], Awaitable[None]]

PROTECTED_PREFIX = "/v1/"


def signature(key: bytes, timestamp: str, method: str, path: str, body: bytes) -> str:
    """Reference implementation of the signature (also used by clients and tests)."""
    payload = f"{timestamp}\n{method.upper()}\n{path}\n{hashlib.sha256(body).hexdigest()}".encode()
    return hmac.new(key, payload, hashlib.sha256).hexdigest()


class ReplayCache:
    """Signatures seen inside the window (kept for twice the window, swept lazily)."""

    def __init__(self, window_s: int) -> None:
        self.window_s = window_s
        self._seen: dict[str, float] = {}
        self._lock = threading.Lock()
        self._last_sweep = 0.0

    def check_and_add(self, sig: str, now: float) -> bool:
        """True if the signature is new (and records it); False if it is a replay."""
        with self._lock:
            if now - self._last_sweep > 5.0:
                self._seen = {k: v for k, v in self._seen.items() if v > now}
                self._last_sweep = now
            expires = self._seen.get(sig)
            if expires is not None and expires > now:
                return False
            self._seen[sig] = now + 2 * self.window_s
            return True

    def __len__(self) -> int:
        return len(self._seen)


class HmacAuthMiddleware:
    def __init__(
        self,
        app: ASGIApp,
        *,
        key: bytes,
        window_s: int,
        max_body_bytes: int,
        clock: Callable[[], float] = time.time,
    ) -> None:
        self.app = app
        self.key = key
        self.window_s = window_s
        self.max_body = max_body_bytes
        self.clock = clock
        self.replay = ReplayCache(window_s)

    async def _reject(self, send: Send, scope: Scope, status: int, code: str, **params: object) -> None:
        headers = _headers(scope)
        locale = negotiate_locale(headers.get("accept-language"))
        request_id = scope["state"]["request_id"]
        await send(
            {
                "type": "http.response.start",
                "status": status,
                "headers": [(b"content-type", b"application/json"), (b"x-request-id", request_id.encode())],
            }
        )
        await send({"type": "http.response.body", "body": error_body(code, locale, request_id, **params)})

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
        headers = _headers(scope)
        state = scope.setdefault("state", {})
        incoming = headers.get("x-request-id", "")
        state["request_id"] = (
            incoming if 0 < len(incoming) <= 100 and incoming.isprintable() else uuid.uuid4().hex
        )
        rid = state["request_id"].encode()
        downstream = send

        async def send_with_id(message: Message) -> None:
            if message["type"] == "http.response.start":
                pairs = list(message.get("headers", []))
                if not any(k.lower() == b"x-request-id" for k, _ in pairs):
                    pairs.append((b"x-request-id", rid))
                message["headers"] = pairs
            await downstream(message)

        send = send_with_id
        if not str(scope.get("path", "")).startswith(PROTECTED_PREFIX):
            await self.app(scope, receive, send)
            return
        if scope.get("query_string"):
            await self._reject(send, scope, 400, "query_not_allowed")
            return
        ts = headers.get("x-af-timestamp", "")
        sig = headers.get("x-af-signature", "")
        if not ts or not sig:
            await self._reject(send, scope, 401, "missing_signature")
            return
        if not ts.isdigit():
            await self._reject(send, scope, 401, "signature_expired")
            return
        now = self.clock()
        if abs(now - int(ts)) > self.window_s:
            await self._reject(send, scope, 401, "signature_expired")
            return
        limit_mb = self.max_body // (1024 * 1024)
        declared = headers.get("content-length")
        if declared is not None and declared.isdigit() and int(declared) > self.max_body:
            await self._reject(send, scope, 413, "payload_too_large", limitMb=limit_mb)
            return
        body = bytearray()
        digest = hashlib.sha256()
        more = True
        while more:
            message = await receive()
            if message["type"] == "http.disconnect":
                return
            chunk = message.get("body", b"")
            if len(body) + len(chunk) > self.max_body:
                await self._reject(send, scope, 413, "payload_too_large", limitMb=limit_mb)
                return
            digest.update(chunk)
            body.extend(chunk)
            more = bool(message.get("more_body", False))
        signed = f"{ts}\n{scope['method'].upper()}\n{scope['path']}\n{digest.hexdigest()}".encode()
        expected = hmac.new(self.key, signed, hashlib.sha256).hexdigest()
        if sig != sig.lower() or not hmac.compare_digest(expected, sig):
            await self._reject(send, scope, 401, "invalid_signature")
            return
        if not self.replay.check_and_add(sig, now):
            await self._reject(send, scope, 401, "replay_detected")
            return
        state["body"] = bytes(body)
        body.clear()
        sent = False

        async def replay_receive() -> Message:
            nonlocal sent
            if sent:
                return await receive()
            sent = True
            return {"type": "http.request", "body": state["body"], "more_body": False}

        try:
            await self.app(scope, replay_receive, send)
        finally:
            # Drop the audio as soon as the request is answered.
            state.pop("body", None)


def _headers(scope: Scope) -> dict[str, str]:
    return {k.decode("latin1").lower(): v.decode("latin1") for k, v in scope.get("headers", [])}
