"""Command line: `speech serve`, `speech openapi`, `speech fetch-model` (image build time only)."""

from __future__ import annotations

import argparse
import json
import logging
import sys
from pathlib import Path
from typing import Any

from speech import __version__


class JsonFormatter(logging.Formatter):
    """Structured logs. Never carries audio or transcript text (callers log sizes and timings only)."""

    RESERVED = set(logging.LogRecord("", 0, "", 0, "", (), None).__dict__) | {"message", "asctime"}

    def format(self, record: logging.LogRecord) -> str:
        payload: dict[str, Any] = {
            "level": record.levelname.lower(),
            "logger": record.name,
            "msg": record.getMessage(),
            "time": self.formatTime(record, "%Y-%m-%dT%H:%M:%S%z"),
        }
        payload.update({k: v for k, v in record.__dict__.items() if k not in self.RESERVED})
        return json.dumps(payload, ensure_ascii=False, default=str)


def setup_logging(level: str) -> None:
    handler = logging.StreamHandler(sys.stdout)
    handler.setFormatter(JsonFormatter())
    logging.basicConfig(level=level.upper(), handlers=[handler], force=True)


def serve(args: argparse.Namespace) -> None:
    import uvicorn

    from speech.app import create_app
    from speech.config import Settings

    settings = Settings()  # pyright: ignore[reportCallIssue] - fields come from the environment
    setup_logging(settings.log_level)
    app = create_app(settings)
    uvicorn.run(
        app,
        host=args.host or settings.host,
        port=args.port or settings.port,
        log_config=None,
        access_log=False,
        proxy_headers=False,
        server_header=False,
    )


class _Idle:
    """A transcriber that is never ready (used only to render the OpenAPI document)."""

    model_name = "openapi"

    def ready(self) -> bool:
        return False

    def transcribe(self, audio: bytes, language: str | None) -> Any:  # noqa: ARG002
        raise RuntimeError("not available")


def openapi(args: argparse.Namespace) -> None:
    from pydantic import SecretStr

    from speech.app import create_app
    from speech.config import Settings

    settings = Settings(hmac_key=SecretStr("o" * 32))
    doc = create_app(settings, _Idle()).openapi()
    text = json.dumps(doc, indent=2, ensure_ascii=False) + "\n"
    if args.output:
        Path(args.output).write_text(text, encoding="utf-8")
    else:
        sys.stdout.write(text)


def fetch_model(args: argparse.Namespace) -> None:
    """Downloads a CTranslate2 Whisper model into a directory (only while building the image, or in CI)."""
    from huggingface_hub import snapshot_download

    dest = Path(args.dest)
    dest.mkdir(parents=True, exist_ok=True)
    snapshot_download(
        repo_id=args.repo,
        revision=args.revision,
        local_dir=str(dest),
        allow_patterns=[
            "config.json",
            "model.bin",
            "tokenizer.json",
            "vocabulary.*",
            "preprocessor_config.json",
        ],
    )
    if not (dest / "model.bin").is_file():
        raise SystemExit(f"model.bin missing in {dest}")
    sys.stdout.write(f"model {args.repo}@{args.revision} -> {dest}\n")


def main(argv: list[str] | None = None) -> None:
    parser = argparse.ArgumentParser(prog="speech", description=f"Speech-to-text service {__version__}")
    sub = parser.add_subparsers(dest="command", required=True)
    p_serve = sub.add_parser("serve", help="Run the HTTP API.")
    p_serve.add_argument("--host", default=None)
    p_serve.add_argument("--port", type=int, default=None)
    p_serve.set_defaults(func=serve)
    p_openapi = sub.add_parser("openapi", help="Print the OpenAPI document.")
    p_openapi.add_argument("--output", default=None)
    p_openapi.set_defaults(func=openapi)
    p_fetch = sub.add_parser("fetch-model", help="Download a converted Whisper model (build time only).")
    p_fetch.add_argument("--repo", default="Systran/faster-whisper-small")
    p_fetch.add_argument("--revision", default="main")
    p_fetch.add_argument("--dest", required=True)
    p_fetch.set_defaults(func=fetch_model)
    args = parser.parse_args(argv)
    args.func(args)


if __name__ == "__main__":
    main()
