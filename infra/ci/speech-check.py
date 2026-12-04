# Build 6A · CI stack job: one short pt-BR transcription by the speech service, signed exactly as the worker signs
# it (contracts.md §4). Runs inside the speech container: python -c "$(cat infra/ci/speech-check.py)" < audio.wav
import hashlib
import hmac
import os
import sys
import time
import urllib.request

body = sys.stdin.buffer.read()
assert body[:4] == b"RIFF", "expected a WAV file on stdin"
ts, path = str(int(time.time())), "/v1/transcriptions/pt-BR"
payload = f"{ts}\nPOST\n{path}\n{hashlib.sha256(body).hexdigest()}".encode()
sig = hmac.new(os.environ["SPEECH_HMAC_KEY"].encode(), payload, hashlib.sha256).hexdigest()
request = urllib.request.Request(
    "http://127.0.0.1:8090" + path,
    data=body,
    method="POST",
    headers={"X-AF-Timestamp": ts, "X-AF-Signature": sig, "Content-Type": "audio/wav"},
)
with urllib.request.urlopen(request, timeout=180) as response:
    print(response.read().decode())
