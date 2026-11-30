"""Photo AI (checks, landmarks, alignment, proportions) and the dynamic wrinkle scale."""

from __future__ import annotations

import io
import itertools

import cv2
import numpy as np
import pytest
from PIL import Image

from face_engine.analysis.photo import CHECK_IDS, analyse_photo, canonical_frame_points
from face_engine.analysis.wrinkles import GRADE_THRESHOLDS, WrinklePhotoError, analyse_wrinkles, grade
from face_engine.imaging import ImageDecodeError

from .helpers import GroundTruthDetector, jpeg, real_face_rgb, render_photos, subject
from .wrinkle_fixtures import render_expression, wrinkle_case


@pytest.fixture(scope="module")
def face_jpeg() -> bytes:
    return jpeg(real_face_rgb("man"))


def _checks(result: dict) -> dict[str, dict]:
    return {c["id"]: c for c in result["checks"]}


def test_good_front_photo(face_jpeg: bytes) -> None:
    r = analyse_photo("front", face_jpeg, "pt-BR")
    assert r["passed"] is True, [c for c in r["checks"] if not c["ok"]]
    assert [c["id"] for c in r["checks"]] == list(CHECK_IDS)
    assert r["imageSize"] == [1440, 1920]
    assert len(r["landmarks"]) == 478
    assert abs(r["pose"]["yawDeg"]) < 8
    assert r["scaleMmPerPx"] > 0
    # The similarity maps the eye centres to the canonical eye positions.
    M = np.asarray(r["alignment"]["matrix"]).reshape(2, 3)
    eyes = np.asarray([r["alignment"]["eyeLine"]["right"], r["alignment"]["eyeLine"]["left"]])
    mapped = eyes @ M[:, :2].T + M[:, 2]
    assert np.allclose(mapped, [[352, 540], [672, 540]], atol=25)
    assert r["alignment"]["canonicalSize"] == [1024, 1280]
    p = r["proportions"]
    thirds = p["facialThirds"]
    assert thirds["upperPercent"] + thirds["middlePercent"] + thirds["lowerPercent"] == pytest.approx(
        100, abs=0.2
    )
    assert 25 < thirds["middlePercent"] < 42
    assert 25 < p["intercanthalWidthMm"] < 42
    assert 25 < p["alarWidthMm"] < 50
    assert 0.5 < p["lipRatio"]["lowerPerUpper"] < 3.0
    assert 80 < p["symmetry"]["index2d"] <= 100
    assert abs(p["browHeight"]["differenceMm"]) < 5


def test_canonical_frame_is_upright_and_centred() -> None:
    pts = canonical_frame_points()
    assert pts[10, 1] < pts[152, 1]  # forehead above the chin
    assert pts[33, 0] < pts[263, 0]  # subject's right eye on the image left
    assert pts[4, 0] == pytest.approx(512, abs=1)


def test_failed_checks_have_reasons_in_the_requested_language(face_jpeg: bytes) -> None:
    blurry = jpeg(cv2.GaussianBlur(real_face_rgb("man"), (0, 0), 9))
    r = analyse_photo("front", blurry, "pt-BR")
    assert r["passed"] is False
    sharp = _checks(r)["sharpness"]
    assert sharp["ok"] is False
    assert "foco" in sharp["message"]
    en = analyse_photo("front", blurry, "en")
    assert "focus" in _checks(en)["sharpness"]["message"]
    small = Image.fromarray(real_face_rgb("man")).resize((720, 960))
    buf = io.BytesIO()
    small.save(buf, format="JPEG", quality=95)
    assert _checks(analyse_photo("front", buf.getvalue(), "pt-BR"))["resolution"]["ok"] is False


def test_no_face_and_unreadable() -> None:
    blank = jpeg(np.full((1920, 1440, 3), 180, np.uint8))
    r = analyse_photo("front", blank, "pt-BR")
    assert r["passed"] is False
    assert r["pose"] is None
    assert r["landmarks"] == []
    assert _checks(r)["single_face"]["ok"] is False
    assert _checks(r)["resolution"]["ok"] is True
    with pytest.raises(ImageDecodeError):
        analyse_photo("front", b"not an image", "pt-BR")
    with pytest.raises(ValueError, match="view"):
        analyse_photo("selfie", blank, "pt-BR")


def _gt(view: str) -> tuple[bytes, GroundTruthDetector]:
    rgb, pts = render_expression(view)
    data = jpeg(rgb)
    det = GroundTruthDetector()
    det.register(data, pts)
    return data, det


@pytest.mark.parametrize("view", ["frown", "raise_brows", "smile", "squint"])
def test_expression_views_require_the_expression(view: str) -> None:
    data, det = _gt(view)
    r = analyse_photo(view, data, "pt-BR", detect=det)
    assert _checks(r)["expression"]["ok"] is True, _checks(r)["expression"]
    assert r["proportions"] is None
    neutral, ndet = _gt("neutral")
    missing = _checks(analyse_photo(view, neutral, "pt-BR", detect=ndet))["expression"]
    assert missing["ok"] is False
    assert "não foi detectada" in missing["message"]
    # The same expression photo fails the neutral check of a front photo (a squint is only narrowed eyes, which
    # the reconstruction gate accepts; it rejects closed eyes).
    if view != "squint":
        assert _checks(analyse_photo("front", data, "pt-BR", detect=det))["expression"]["ok"] is False


def test_side_view() -> None:
    from face_engine.quality.gate import ViewLabel

    photo = render_photos(subject(66, 0.6), views=((ViewLabel.LEFT, -40.0),))[0]
    det = GroundTruthDetector()
    det.register(photo.data, photo.points)
    r = analyse_photo("left", photo.data, "pt-BR", detect=det)
    c = _checks(r)
    assert c["angle"]["ok"] is True
    assert r["pose"]["yawDeg"] < -25
    assert c["evenness"]["ok"] is True
    assert c["evenness"]["value"] is None
    assert r["proportions"] is None
    wrong = _checks(analyse_photo("right", photo.data, "pt-BR", detect=det))["angle"]
    assert wrong["ok"] is False


def test_wrinkle_grades_follow_crease_strength() -> None:
    results = {}
    for s in (0.0, 0.3, 0.6, 1.0):
        photos, det = wrinkle_case(s)
        results[s] = {r["id"]: r for r in analyse_wrinkles(photos, "pt-BR", detect=det)["regions"]}
    for region in ("glabella", "forehead", "periorbital_left", "periorbital_right"):
        grades = [results[s][region]["grade"] for s in (0.0, 0.3, 0.6, 1.0)]
        scores = [results[s][region]["score"] for s in (0.0, 0.3, 0.6, 1.0)]
        assert grades == sorted(grades), (region, grades)
        assert all(b > a for a, b in itertools.pairwise(scores)), (region, scores)
        assert grades[0] == 0, region
        assert grades[-1] >= 3, (region, grades)
        assert results[1.0][region]["confidence"] == "ok", results[1.0][region]["reasons"]
    assert results[1.0]["glabella"]["view"] == "frown"
    assert results[1.0]["forehead"]["view"] == "raise_brows"
    assert results[1.0]["periorbital_left"]["view"] == "squint"


def test_wrinkle_output_is_deterministic_and_reports_gaps() -> None:
    photos, det = wrinkle_case(0.6)
    a = analyse_wrinkles(photos, "pt-BR", detect=det)
    assert a == analyse_wrinkles(photos, "pt-BR", detect=det)
    assert a["method"] == "ridge-energy-v1"
    assert a["scale"] == "0 none … 4 severe"
    assert a["estimate"] is True
    only_frown = analyse_wrinkles(
        {"neutral": photos["neutral"], "frown": photos["frown"]}, "pt-BR", detect=det
    )
    assert [r["id"] for r in only_frown["regions"]] == ["glabella"]
    assert {s["id"] for s in only_frown["skipped"]} == {"forehead", "periorbital_left", "periorbital_right"}
    # An "expression" photo that does not show the expression lowers the confidence.
    weak = analyse_wrinkles({"neutral": photos["neutral"], "frown": photos["neutral"]}, "pt-BR", detect=det)
    assert weak["regions"][0]["confidence"] == "low"
    assert weak["regions"][0]["reasons"][0]["code"] == "expression_not_detected"
    assert weak["regions"][0]["grade"] == 0


def test_wrinkle_refusals() -> None:
    photos, det = wrinkle_case(0.0)
    with pytest.raises(ValueError, match="expression"):
        analyse_wrinkles({"neutral": photos["neutral"]}, "pt-BR", detect=det)
    with pytest.raises(WrinklePhotoError) as exc:
        analyse_wrinkles({"neutral": b"junk", "frown": photos["frown"]}, "pt-BR", detect=det)
    assert (exc.value.photo, exc.value.reason) == ("neutral", "unreadable")
    blank = jpeg(np.full((1920, 1440, 3), 180, np.uint8))
    with pytest.raises(WrinklePhotoError) as exc:
        analyse_wrinkles({"neutral": photos["neutral"], "frown": blank}, "pt-BR", detect=det)
    assert (exc.value.photo, exc.value.reason) == ("frown", "no_face")


def test_grade_thresholds() -> None:
    assert grade(0.0) == 0
    assert [grade(t) for t in GRADE_THRESHOLDS] == [1, 2, 3, 4]
    assert grade(-5.0) == 0
    assert grade(1e6) == 4
