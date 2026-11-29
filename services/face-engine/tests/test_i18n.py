from __future__ import annotations

import json
from importlib import resources

import pytest

from face_engine.i18n import SUPPORTED_LOCALES, negotiate_locale, t


def test_catalogs_have_identical_keys_and_placeholders() -> None:
    import string

    cats = {
        loc: json.loads(
            resources.files("face_engine.i18n").joinpath("catalogs", f"{loc}.json").read_text("utf-8")
        )
        for loc in SUPPORTED_LOCALES
    }
    base = cats["pt-BR"]
    for loc, cat in cats.items():
        assert set(cat) == set(base), loc
        for key, text in cat.items():
            fields = {f for _, f, _, _ in string.Formatter().parse(text) if f}
            base_fields = {f for _, f, _, _ in string.Formatter().parse(base[key]) if f}
            assert fields == base_fields, (loc, key)
            assert text.strip(), (loc, key)


@pytest.mark.parametrize(
    ("header", "expected"),
    [
        (None, "pt-BR"),
        ("en-US,en;q=0.9", "en"),
        ("es", "es"),
        ("fr, de", "pt-BR"),
        ("pt", "pt-BR"),
        ("de;q=1, es;q=0.5", "es"),
    ],
)
def test_negotiate_locale(header: str | None, expected: str) -> None:
    assert negotiate_locale(header) == expected


def test_layer_labels_follow_the_contract() -> None:
    assert t("layer.smas_ligaments") == "SMAS e ligamentos"
    assert t("source.patient_scan") == "3D real · TrueDepth"
    assert t("source.model_female", "en") == "Female model"
