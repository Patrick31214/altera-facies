"""Image decoding: JPEG, PNG and HEIC (decoder only), EXIF orientation and focal length."""

from __future__ import annotations

import io
import warnings
from dataclasses import dataclass

import numpy as np
from PIL import Image, ImageOps, UnidentifiedImageError

from face_engine.types import U8

MAX_PIXELS = 50_000_000
_EXIF_IFD = 0x8769
_FOCAL_35MM_TAG = 0xA405
_FOCAL_TAG = 0x920A

_heif_registered = False


def _register_heif() -> None:
    global _heif_registered  # noqa: PLW0603 - one-time plugin registration
    if not _heif_registered:
        import pi_heif  # noqa: PLC0415 - optional decoder plugin, registered lazily

        pi_heif.register_heif_opener()
        _heif_registered = True


class ImageDecodeError(ValueError):
    pass


@dataclass(frozen=True)
class DecodedImage:
    rgb: U8
    focal_35mm: float | None
    """35 mm-equivalent focal length from EXIF, when present."""

    @property
    def width(self) -> int:
        return int(self.rgb.shape[1])

    @property
    def height(self) -> int:
        return int(self.rgb.shape[0])


def decode_image(data: bytes) -> DecodedImage:
    _register_heif()
    try:
        with warnings.catch_warnings():
            warnings.simplefilter("error", Image.DecompressionBombWarning)
            Image.MAX_IMAGE_PIXELS = MAX_PIXELS
            opened = Image.open(io.BytesIO(data))
            if opened.format not in {"JPEG", "PNG", "HEIF", "MPO"}:
                raise ImageDecodeError(f"unsupported image format {opened.format}")
            focal = _focal_35mm(opened.getexif())
            upright = ImageOps.exif_transpose(opened)
            arr = np.asarray(upright.convert("RGB"), dtype=np.uint8)
    except (
        UnidentifiedImageError,
        OSError,
        Image.DecompressionBombError,
        Image.DecompressionBombWarning,
    ) as exc:
        raise ImageDecodeError(str(exc)) from exc
    return DecodedImage(np.ascontiguousarray(arr), focal)


def _focal_35mm(exif: Image.Exif) -> float | None:
    try:
        sub = exif.get_ifd(_EXIF_IFD)
    except (KeyError, ValueError, TypeError):
        return None
    value = sub.get(_FOCAL_35MM_TAG)
    try:
        f = float(value) if value is not None else None
    except (TypeError, ValueError):
        f = None
    if f is not None and 8.0 <= f <= 300.0:
        return f
    return None
