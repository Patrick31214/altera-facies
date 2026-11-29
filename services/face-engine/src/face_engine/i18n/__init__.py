"""Message catalogs (pt-BR default, en and es ready).

All user-facing text is looked up here by a stable key; nothing user-facing is hard-coded elsewhere.
"""

from __future__ import annotations

import json
from functools import lru_cache
from importlib import resources
from typing import Final

DEFAULT_LOCALE: Final = "pt-BR"
SUPPORTED_LOCALES: Final = ("pt-BR", "en", "es")


@lru_cache(maxsize=len(SUPPORTED_LOCALES))
def _catalog(locale: str) -> dict[str, str]:
    text = resources.files(__package__).joinpath("catalogs", f"{locale}.json").read_text("utf-8")
    data: dict[str, str] = json.loads(text)
    return data


def negotiate_locale(accept_language: str | None) -> str:
    """Pick the best supported locale from an Accept-Language header (pt-BR when nothing matches)."""
    if not accept_language:
        return DEFAULT_LOCALE
    ranked: list[tuple[float, int, str]] = []
    for position, part in enumerate(accept_language.split(",")):
        pieces = part.strip().split(";")
        tag = pieces[0].strip().lower()
        quality = 1.0
        for param in pieces[1:]:
            name, _, value = param.strip().partition("=")
            if name == "q":
                try:
                    quality = float(value)
                except ValueError:
                    quality = 0.0
        if tag:
            ranked.append((-quality, position, tag))
    for _, _, tag in sorted(ranked):
        for locale in SUPPORTED_LOCALES:
            if tag == locale.lower() or tag.split("-")[0] == locale.lower().split("-")[0]:
                return locale
    return DEFAULT_LOCALE


def t(key: str, locale: str = DEFAULT_LOCALE, /, **params: object) -> str:
    """Translate `key`, formatting named parameters. Unknown locales fall back to pt-BR."""
    catalog = _catalog(locale if locale in SUPPORTED_LOCALES else DEFAULT_LOCALE)
    template = catalog.get(key)
    if template is None:
        template = _catalog(DEFAULT_LOCALE)[key]  # KeyError here is a programming error, caught by tests
    return template.format(**params) if params else template


def has_key(key: str) -> bool:
    return key in _catalog(DEFAULT_LOCALE)
