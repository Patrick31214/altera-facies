"""Quality gate cases on a real-photo-style face (approved mockup) and synthetic expressions."""

from __future__ import annotations

import cv2
import numpy as np
import pytest

from face_engine.i18n import t
from face_engine.imaging import decode_image
from face_engine.landmarks.detector import detector
from face_engine.quality.gate import (
    ViewLabel,
    evaluate_photo,
    expression_issues,
    expression_metrics,
)

from .helpers import jpeg, model_and_assets, real_face_rgb


def _gate(rgb: np.ndarray, label: ViewLabel = ViewLabel.FRONT, focal: float | None = 26.0):
    img = decode_image(jpeg(rgb, focal_35mm=focal))
    return evaluate_photo(label, img, detector().detect(img.rgb), "pt-BR")


def _codes(q) -> set[str]:
    return {r.code for r in q.rejections}


@pytest.fixture(scope="module")
def face() -> np.ndarray:
    return real_face_rgb("man")


def test_good_photo_passes(face: np.ndarray) -> None:
    q = _gate(face)
    assert q.accepted, q.rejections
    assert abs(q.yaw or 0) < 8
    assert q.to_report()["focalSource"] == "exif"


def test_blurry_photo_is_rejected_with_a_pt_br_reason(face: np.ndarray) -> None:
    q = _gate(cv2.GaussianBlur(face, (0, 0), 9))
    assert "blurry" in _codes(q)
    reason = next(r for r in q.rejections if r.code == "blurry")
    assert reason.message == t("quality.blurry", "pt-BR")
    assert "foco" in reason.message


def test_dark_photo_is_underexposed(face: np.ndarray) -> None:
    q = _gate((face.astype(np.float32) * 0.22).astype(np.uint8))
    assert "underexposed" in _codes(q)


def test_bright_photo_is_overexposed(face: np.ndarray) -> None:
    q = _gate(np.clip(face.astype(np.float32) * 2.2 + 40, 0, 255).astype(np.uint8))
    assert "overexposed" in _codes(q)


def test_side_light_is_uneven(face: np.ndarray) -> None:
    h, w = face.shape[:2]
    # Half of the face in shadow (a lamp on one side), with a soft transition along the midline.
    x = np.arange(w, dtype=np.float32)
    ramp = (0.4 + 0.6 / (1.0 + np.exp(-(x - w / 2) / 25.0)))[None, :, None]
    q = _gate(np.clip(face.astype(np.float32) * ramp, 0, 255).astype(np.uint8))
    assert "uneven_lighting" in _codes(q)


def test_small_face_is_too_far() -> None:
    q = _gate(real_face_rgb("man", height=300, canvas=(1440, 1920)))
    assert "too_far" in _codes(q)


def test_cut_off_face(face: np.ndarray) -> None:
    shifted = np.full_like(face, 200)
    shifted[:, 520:] = face[:, :-520]
    q = _gate(shifted)
    assert "face_cut_off" in _codes(q)


def test_no_face() -> None:
    q = _gate(np.full((1920, 1440, 3), 180, np.uint8))
    assert _codes(q) == {"no_face"}
    assert not q.accepted


def test_two_faces() -> None:
    a = real_face_rgb("man", height=700, canvas=(800, 1920))
    b = real_face_rgb("woman", height=700, canvas=(800, 1920))
    q = _gate(np.concatenate([a, b], axis=1))
    assert "multiple_faces" in _codes(q)


def test_low_resolution(face: np.ndarray) -> None:
    q = _gate(cv2.resize(face, (540, 720), interpolation=cv2.INTER_AREA))
    assert "resolution_too_low" in _codes(q)


def test_unreadable_image() -> None:
    q = evaluate_photo(ViewLabel.FRONT, None, [], "pt-BR")
    assert _codes(q) == {"unreadable_image"}
    assert q.rejections[0].message.startswith("Não foi possível ler a imagem")


def test_tilted_head(face: np.ndarray) -> None:
    h, w = face.shape[:2]
    M = cv2.getRotationMatrix2D((w / 2, h / 2), 18, 1.0)
    q = _gate(cv2.warpAffine(face, M, (w, h), borderValue=(200, 200, 200)))
    assert "head_tilted" in _codes(q)


def test_front_photo_labelled_as_side(face: np.ndarray) -> None:
    q = _gate(face, ViewLabel.LEFT)
    assert "pose_side" in _codes(q)
    assert "lado esquerdo" in next(r.message for r in q.rejections if r.code == "pose_side")


def test_english_messages_are_available(face: np.ndarray) -> None:
    img = decode_image(jpeg(cv2.GaussianBlur(face, (0, 0), 9)))
    q = evaluate_photo(ViewLabel.FRONT, img, detector().detect(img.rgb), "en")
    assert any("out of focus" in r.message for r in q.rejections)


@pytest.mark.parametrize(
    ("components", "amount", "jaw", "issue"),
    [
        ((0,), 3.0, 0.0, "smile"),
        ((5, 6), 2.5, 0.0, "eyes_closed"),
        ((3,), 2.0, 0.0, "brows_raised"),
        ((4,), 2.6, 0.0, "brows_furrowed"),
        ((), 0.0, 0.45, "mouth_open"),
    ],
)
def test_expression_detection(components: tuple[int, ...], amount: float, jaw: float, issue: str) -> None:
    from face_engine.morphable.model import JOINT_JAW, N_JOINTS

    model, assets = model_and_assets()
    neutral = assets.landmarks(model.v_template)
    assert expression_issues(expression_metrics(neutral)) == []
    psi = np.zeros(model.n_expr)
    psi[list(components)] = amount
    pose = np.zeros((N_JOINTS, 3))
    pose[JOINT_JAW, 0] = jaw
    expr = assets.landmarks(model.lbs(np.zeros(model.n_shape), psi, pose))
    assert issue in expression_issues(expression_metrics(expr))


def test_expression_metrics_are_scale_and_rotation_invariant() -> None:
    model, assets = model_and_assets()
    lm = assets.landmarks(model.v_template)
    from face_engine.geometry.rotation import rodrigues

    moved = 3.7 * lm @ rodrigues(np.array([0.3, -0.2, 0.1])).T + 5.0
    a, b = expression_metrics(lm), expression_metrics(moved)
    for k in a:
        assert a[k] == pytest.approx(b[k])
