"""At-rest encryption of job results (AES-256-GCM, random nonce, the job id and file name as associated data)."""

from __future__ import annotations

import os

from cryptography.hazmat.primitives.ciphers.aead import AESGCM

MAGIC = b"AFE1"


def encrypt(key: bytes, data: bytes, aad: bytes) -> bytes:
    nonce = os.urandom(12)
    return MAGIC + nonce + AESGCM(key).encrypt(nonce, data, aad)


def decrypt(key: bytes, blob: bytes, aad: bytes) -> bytes:
    if blob[:4] != MAGIC or len(blob) < 4 + 12 + 16:
        raise ValueError("not an encrypted result file")
    return AESGCM(key).decrypt(blob[4:16], blob[16:], aad)
