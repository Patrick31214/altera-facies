"""Contract error format: {"error": {"code", "message" (pt-BR by default), "details", "requestId"}}."""

from __future__ import annotations

import json
from typing import Any

MESSAGES: dict[str, dict[str, str]] = {
    "missing_signature": {
        "pt-BR": "Requisição sem assinatura de serviço.",
        "en": "The request has no service signature.",
        "es": "La solicitud no tiene firma de servicio.",
    },
    "invalid_signature": {
        "pt-BR": "Assinatura de serviço inválida.",
        "en": "Invalid service signature.",
        "es": "Firma de servicio inválida.",
    },
    "signature_expired": {
        "pt-BR": "Assinatura de serviço fora da janela de tempo.",
        "en": "The service signature is outside the time window.",
        "es": "La firma de servicio está fuera de la ventana de tiempo.",
    },
    "replay_detected": {
        "pt-BR": "Esta requisição já foi recebida.",
        "en": "This request was already received.",
        "es": "Esta solicitud ya fue recibida.",
    },
    "query_not_allowed": {
        "pt-BR": "Parâmetros na URL não são aceitos (não são cobertos pela assinatura).",
        "en": "URL parameters are not accepted (the signature does not cover them).",
        "es": "No se aceptan parámetros en la URL (la firma no los cubre).",
    },
    "payload_too_large": {
        "pt-BR": "Áudio grande demais (limite de {limitMb} MB).",
        "en": "Audio too large (limit {limitMb} MB).",
        "es": "Audio demasiado grande (límite de {limitMb} MB).",
    },
    "validation_failed": {
        "pt-BR": "Dados inválidos.",
        "en": "Invalid data.",
        "es": "Datos inválidos.",
    },
    "unsupported_language": {
        "pt-BR": "Idioma não suportado.",
        "en": "Unsupported language.",
        "es": "Idioma no soportado.",
    },
    "unsupported_media_type": {
        "pt-BR": "Formato de áudio não suportado.",
        "en": "Unsupported audio format.",
        "es": "Formato de audio no soportado.",
    },
    "audio_empty": {
        "pt-BR": "O áudio está vazio.",
        "en": "The audio is empty.",
        "es": "El audio está vacío.",
    },
    "audio_unreadable": {
        "pt-BR": "Não foi possível ler o áudio.",
        "en": "The audio could not be read.",
        "es": "No se pudo leer el audio.",
    },
    "audio_too_long": {
        "pt-BR": "Áudio longo demais (limite de {limitSeconds} s).",
        "en": "Audio too long (limit {limitSeconds} s).",
        "es": "Audio demasiado largo (límite de {limitSeconds} s).",
    },
    "busy": {
        "pt-BR": "O serviço de transcrição está ocupado. Tente novamente em instantes.",
        "en": "The transcription service is busy. Try again shortly.",
        "es": "El servicio de transcripción está ocupado. Inténtelo de nuevo en instantes.",
    },
    "not_ready": {
        "pt-BR": "O modelo de transcrição ainda não está pronto.",
        "en": "The transcription model is not ready yet.",
        "es": "El modelo de transcripción aún no está listo.",
    },
    "not_found": {
        "pt-BR": "Não encontrado.",
        "en": "Not found.",
        "es": "No encontrado.",
    },
    "internal": {
        "pt-BR": "Erro interno do serviço de transcrição.",
        "en": "Internal error of the transcription service.",
        "es": "Error interno del servicio de transcripción.",
    },
}

LOCALES = ("pt-BR", "en", "es")


def negotiate_locale(accept_language: str | None) -> str:
    """Picks pt-BR, en or es from an Accept-Language header (pt-BR by default)."""
    if not accept_language:
        return "pt-BR"
    for part in accept_language.split(","):
        tag = part.split(";")[0].strip().lower()
        if tag.startswith("pt"):
            return "pt-BR"
        if tag.startswith("en"):
            return "en"
        if tag.startswith("es"):
            return "es"
    return "pt-BR"


def message(code: str, locale: str, **params: object) -> str:
    texts = MESSAGES.get(code) or MESSAGES["internal"]
    text = texts.get(locale, texts["pt-BR"])
    for name, value in params.items():
        text = text.replace("{" + name + "}", str(value))
    return text


def error_payload(
    code: str, locale: str, request_id: str, details: dict[str, Any] | None = None, **params: object
) -> dict[str, Any]:
    return {
        "error": {
            "code": code,
            "message": message(code, locale, **params),
            "details": details or {},
            "requestId": request_id,
        }
    }


def error_body(code: str, locale: str, request_id: str, **params: object) -> bytes:
    return json.dumps(error_payload(code, locale, request_id, None, **params), ensure_ascii=False).encode()


class SpeechError(Exception):
    """An error with a stable code and HTTP status, rendered in the contract format."""

    def __init__(
        self, status: int, code: str, details: dict[str, Any] | None = None, **params: object
    ) -> None:
        super().__init__(code)
        self.status = status
        self.code = code
        self.details = details or {}
        self.params = params
