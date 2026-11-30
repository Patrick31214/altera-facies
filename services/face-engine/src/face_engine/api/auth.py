"""Service-to-service authentication (contracts.md section 4), as a pure ASGI middleware.

Every request under /v1 must carry:
    X-AF-Timestamp: unix seconds
    X-AF-Signature: lowercase hex HMAC-SHA256(FACE_ENGINE_HMAC_KEY,
                    timestamp + "\\n" + METHOD + "\\n" + path + "\\n" + hex(sha256(body)))

Requests older (or further in the future) than the window are rejected, and so is any signature already seen
inside the window (replay). URL query strings are refused because they are not covered by the signature.
The body is streamed to a spooled temporary file (in the engine's private temp area) while it is hashed, with a
hard size limit, then replayed to the application.
"""

from __future__ import annotations

import hashlib
import hmac
import tempfile
import threading
import time
from collections.abc import Awaitable, Callable, MutableMapping
from typing import Any

from face_engine.api.errors import error_body
from face_engine.i18n import negotiate_locale

Scope = MutableMapping[str, Any]
Message = MutableMapping[str, Any]
Receive = Callable[[], Awaitable[Message]]
Send = Callable[[Message], Awaitable[None]]
ASGIApp = Callable[[Scope, Receive, Send], Awaitable[None]]

PROTECTED_PREFIX = "/v1/"
SPOOL_MEMORY_BYTES = 1024 * 1024
CHUNK = 1024 * 1024


def signature(key: bytes, timestamp: str, method: str, path: str, body: bytes) -> str:
    """Reference implementation of the signature (also used by clients and tests)."""
    message = f"{timestamp}\n{method.upper()}\n{path}\n{hashlib.sha256(body).hexdigest()}".encode()
    return hmac.new(key, message, hashlib.sha256).hexdigest()


class ReplayCache:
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
            exp = self._seen.get(sig)
            if exp is not None and exp > now:
                return False
            self._seen[sig] = now + 2 * self.window_s
            return True


class HmacAuthMiddleware:
    def __init__(
        self,
        app: ASGIApp,
        *,
        key: bytes,
        window_s: int,
        max_body_bytes: int,
        spool_dir: str | None,
        clock: Callable[[], float] = time.time,
        body_limit: Callable[[str, str], int] | None = None,
    ) -> None:
        self.app = app
        self.key = key
        self.window_s = window_s
        self.max_body = max_body_bytes
        self.spool_dir = spool_dir
        self.clock = clock
        self.body_limit = body_limit
        """Per-request limit by (METHOD, path), e.g. larger for pack uploads; `max_body_bytes` otherwise."""
        self.replay = ReplayCache(window_s)

    async def _reject(self, send: Send, scope: Scope, status: int, code: str, **params: object) -> None:
        headers = {k.decode("latin1").lower(): v.decode("latin1") for k, v in scope.get("headers", [])}
        locale = negotiate_locale(headers.get("accept-language"))
        request_id = scope.get("state", {}).get("request_id", "")
        body = error_body(code, locale, request_id, **params)
        await send(
            {
                "type": "http.response.start",
                "status": status,
                "headers": [(b"content-type", b"application/json"), (b"x-request-id", request_id.encode())],
            }
        )
        await send({"type": "http.response.body", "body": body})

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http" or not str(scope.get("path", "")).startswith(PROTECTED_PREFIX):
            await self.app(scope, receive, send)
            return
        headers = {k.decode("latin1").lower(): v.decode("latin1") for k, v in scope.get("headers", [])}
        if scope.get("query_string"):
            await self._reject(send, scope, 400, "query_not_allowed")
            return
        ts = headers.get("x-af-timestamp", "")
        sig = headers.get("x-af-signature", "")
        if not ts or not sig:
            await self._reject(send, scope, 401, "missing_signature")
            return
        try:
            ts_value = int(ts)
        except ValueError:
            await self._reject(send, scope, 401, "signature_expired")
            return
        now = self.clock()
        if abs(now - ts_value) > self.window_s:
            await self._reject(send, scope, 401, "signature_expired")
            return
        limit = (
            self.body_limit(str(scope["method"]).upper(), str(scope["path"]))
            if self.body_limit
            else self.max_body
        )
        declared = headers.get("content-length")
        if declared is not None and declared.isdigit() and int(declared) > limit:
            await self._reject(send, scope, 413, "payload_too_large", limitMb=limit // (1024 * 1024))
            return
        spool = tempfile.SpooledTemporaryFile(max_size=SPOOL_MEMORY_BYTES, dir=self.spool_dir)  # noqa: SIM115
        try:
            digest = hashlib.sha256()
            size = 0
            more = True
            while more:
                message = await receive()
                if message["type"] == "http.disconnect":
                    return
                chunk = message.get("body", b"")
                size += len(chunk)
                if size > limit:
                    await self._reject(send, scope, 413, "payload_too_large", limitMb=limit // (1024 * 1024))
                    return
                digest.update(chunk)
                spool.write(chunk)
                more = bool(message.get("more_body", False))
            message_bytes = f"{ts}\n{scope['method'].upper()}\n{scope['path']}\n{digest.hexdigest()}".encode()
            expected = hmac.new(self.key, message_bytes, hashlib.sha256).hexdigest()
            if not hmac.compare_digest(expected, sig.lower()) or sig != sig.lower():
                await self._reject(send, scope, 401, "invalid_signature")
                return
            if not self.replay.check_and_add(sig, now):
                await self._reject(send, scope, 401, "replay_detected")
                return
            spool.seek(0)
            done = False

            async def replay_receive() -> Message:
                nonlocal done
                if done:
                    return await receive()
                data = spool.read(CHUNK)
                if len(data) < CHUNK:
                    done = True
                return {"type": "http.request", "body": data, "more_body": not done}

            await self.app(scope, replay_receive, send)
        finally:
            spool.close()
