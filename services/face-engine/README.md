# face-engine

The 3D face engine: 1–3 photos (**estimated**) or an iPhone/iPad TrueDepth scan package (**precise**, with measured
accuracy) become the patient's head on the fixed **FLAME 2023 Open** topology, with a texture, a detail map,
FLAME parameters, 3D landmarks, a measurement report, a quality report and the anatomy layers warped to the head.
The two built-in reference heads produce exactly the same outputs.

Python 3.12 · FastAPI · NumPy/SciPy/Numba (CPU first, optional CUDA via CuPy) · MediaPipe 1.2 Tasks (Apache-2.0) ·
`uv` with a committed lockfile · `mypy --strict` · `ruff`.

- [Run it](#run-it) · [Install FLAME 2023 Open](#install-flame-2023-open) · [API](#api) · [Outputs](#outputs)
- [How it works](#how-it-works) · [Formats](#formats) · [Privacy, limits, cost](#privacy-limits-and-cost)
- [Tests](#tests) · [FLAME in CI](#flame-in-ci) · [Performance](#performance)

## Run it

```bash
cd services/face-engine
uv sync --frozen
cp .env.example .env          # fill the two secrets; see the comments
```

Development without the licensed model (synthetic model with the FLAME structure, never allowed in production):

```bash
FACE_ENGINE_ENV=development FACE_ENGINE_MODEL_BACKEND=synthetic uv run face-engine serve --port 8080
```

Production image (non-root, uid 10001, models mounted read-only):

```bash
docker build -t face-engine services/face-engine
docker run --env-file services/face-engine/.env -p 8080:8080 \
  -v /srv/models:/models:ro -v face-engine-data:/var/lib/face-engine face-engine
```

`/healthz` (liveness), `/readyz` (a warm worker is ready), `/metrics` (Prometheus) need no signature.
Run a single API process per container; jobs run in `FACE_ENGINE_WORKERS` worker processes inside it.

Other commands: `face-engine openapi` (prints the OpenAPI 3.1 document; committed as `openapi.json`),
`face-engine flame-verify <file>`, `face-engine flame-convert <pkl> <npz>`, `face-engine sign METHOD PATH [--body f]`
(prints signature headers for manual calls), `face-engine synth <dir>` (writes demo photos and a demo `.afscan`
rendered from the synthetic model; never patient data).

## Install FLAME 2023 Open

FLAME 2023 Open is the only FLAME release licensed for commercial use (CC-BY-4.0). It needs a free registration,
so it is installed by an operator and never committed:

1. Register at <https://flame.is.tue.mpg.de>, open *Downloads* and download **"FLAME 2023 Open"** (not FLAME 2017,
   2019, 2020 or the non-Open 2023).
2. From the archive, take the model pickle (`flame2023_Open.pkl`) and place it at `/models/flame/flame2023_Open.pkl`
   on the host (mounted read-only at `/models`), or point `FACE_ENGINE_FLAME_MODEL_PATH` at it.
3. Pin it: `docker run --rm -v /srv/models:/models:ro face-engine flame-verify /models/flame/flame2023_Open.pkl`
   prints its SHA-256; put that value in `FACE_ENGINE_FLAME_MODEL_SHA256`. The engine refuses any other file.
4. Optional: if the archive also contains the textured template OBJ, set `FACE_ENGINE_FLAME_UV_PATH` (and its
   SHA-256 in `FACE_ENGINE_FLAME_UV_SHA256`) to use the FLAME UV layout; otherwise the engine builds its own
   deterministic layout for the FLAME topology (`af-spherical-v1`).

MediaPipe runs on its CPU delegate; its runtime library links `libEGL.so.1` and `libGLESv2.so.2` (Debian/Ubuntu
packages `libegl1` and `libgles2`, installed in the image and in CI; no display or GPU is needed).

Without the file the service does not start and says exactly which file is missing and where to get it.
The pickle is read with a restricted unpickler (NumPy, SciPy sparse and inert stand-ins for legacy chumpy arrays
only) **after** the SHA-256 check, so no code inside the file can run.

## API

All endpoints under `/v1` are authenticated service-to-service, exactly as `docs/brief/contracts.md` §4:

```
X-AF-Timestamp: <unix seconds>
X-AF-Signature: hex(HMAC-SHA256(FACE_ENGINE_HMAC_KEY, ts + "\n" + METHOD + "\n" + path + "\n" + hex(sha256(body))))
```

Requests more than 300 s old or ahead, and any signature already seen inside the window (replay), get 401.
Query strings are refused (they are not covered by the signature); nothing in the API uses them.
Errors follow the platform format, with pt-BR messages by default (`Accept-Language: en`/`es` supported):

```json
{"error": {"code": "tenant_limit_reached", "message": "…", "details": {}, "requestId": "…"}}
```

| Method and path | Purpose |
|---|---|
| `POST /v1/reconstructions` | Submit a job (multipart). Fields: `orgId` (UUID), `source` (`patient_photos` · `patient_scan` · `model_female` · `model_male`); files `front` (required for photos), `left`, `right` (≈45°), or `scan` (`.afscan`). Optional `Idempotency-Key`. 202 with the job; 200 with the existing job on an idempotent replay; 409 if the key was used with different content. |
| `GET /v1/reconstructions/{jobId}` | Status: `queued` · `running` · `succeeded` · `failed` · `cancelled`, progress stage, usage (CPU s, wall s), error with pt-BR message and details (for `quality_rejected`: every photo's reasons). Header `X-Org-Id` required; other organisations get 404. |
| `GET /v1/reconstructions/{jobId}/result` | Summary (fidelity, accuracy, measurements, quality, anatomy layer statuses) and the file list with sizes and SHA-256. |
| `GET /v1/reconstructions/{jobId}/files/{name}` | One output file (ETag = SHA-256). |
| `POST /v1/reconstructions/{jobId}/cancel` | Stop a queued or running job (the worker is replaced instantly). |
| `GET /v1/anatomy/layers` | The 10 layer ids of contracts.md §6 with pt-BR labels and status: `available` (skin, planned_points), `installed`, `not_installed`, `incompatible`. |
| `GET /v1/builtin-models` | `model_female`, `model_male`: `installed` / `not_installed`. |
| `GET /v1/engine` | Model, licence and attribution, device, limits, queue, intake state. |
| `POST /v1/admin/intake` `{"paused": true}` | Founder kill switch for new jobs (503 `engine_paused` while paused). The platform API enforces who may call it. |
| `POST /v1/admin/cancel-all` | Stops every queued and running job. |

Job error codes: `quality_rejected`, `invalid_scan_package`, `builtin_not_installed`, `timeout`, `cancelled`,
`engine_restarted`, `processing_failed`. Request error codes: `missing_signature`, `invalid_signature`,
`signature_expired`, `replay_detected`, `query_not_allowed`, `invalid_request`, `payload_too_large` (413, 150 MB),
`tenant_limit_reached` (429), `engine_paused` (503), `idempotency_conflict`, `job_not_found`, `job_not_finished`,
`job_not_succeeded`, `job_not_cancellable`, `result_expired` (410), `file_not_found`.

Client note: because identical requests inside one second have identical signatures, the API must not repeat an
identical request (for example a status poll) within the same second; poll every ≥ 1 s.

## Outputs

| File | Content |
|---|---|
| `head.glb` | glTF 2.0 binary: `EXT_meshopt_compression` geometry, `EXT_texture_webp` textures, levels of detail with `MSFT_lod` (LOD0 = full FLAME topology, LOD1 ≈ 40 %, LOD2 ≈ 12 % of the triangles). LOD0 carries `_MODEL_VERTEX` (FLAME vertex index of every glTF vertex). Precise scans add a tangent-space normal map and tangents. `scenes[0].extras`: source, fidelity, model, accuracy. Metres, +Y up, +Z out of the face. |
| `model_params.json` | FLAME `shape` (300), `expression` and pose (neutral), the fitted expression and jaw before neutralisation, per-view cameras (OpenCV convention), and for scans the per-vertex offsets reference. |
| `vertex_offsets.f32` | Scans and built-ins: (5023, 3) float32 offsets on top of the FLAME shape (the measured detail at vertex level). |
| `displacement.png` | Scans: 16-bit displacement along the normal in the UV layout (`value_m = offsetM + scaleM · pixel`, in `quality.json`). |
| `landmarks.json` | Named anatomical points (`NAMED` in `landmarks/canonical.py`, plus the detected `trichion`) and the 468 MediaPipe points on the head, in metres. |
| `measurements.json` | See below. |
| `asymmetry.f32` | Per-vertex asymmetry (mm, float32, NaN outside the face). |
| `regions.json`, `regions.u8` | Facial regions (every source): `{"version": 1, "regions": [{"id", "label": {"pt-BR", "en", "es"}}], "vertexRegion": "regions.u8"}` and one uint8 per model vertex (index into `regions`, 255 = none: the eyeballs). Ids, in index order: `forehead`, `glabella`, `temple_left/right`, `brow_left/right`, `periorbital_left/right`, `nose`, `cheek_left/right` (malar), `nasolabial_left/right`, `upper_lip`, `lower_lip`, `perioral`, `chin`, `jawline_left/right`, `submental`, `neck`, `scalp_ears` (the rest). Left/right are the subject's own sides. Same map for every head of the model (computed once per model; used for per-region volume change between sessions and heat maps). |
| `quality.json` | Gate results per photo with pt-BR reasons and metrics, fit residuals, texture coverage, scan fusion and registration statistics, measured accuracy, processing time. |
| `anatomy/<layer>.glb`, `anatomy/anchors.json` | Only when a licensed pack is installed: each layer warped to the head, flagged `estimated` with the label key `label.anatomy_estimated`; anchors with surface point and depth. |

Fidelity: `estimated` (photos, label "3D estimado · fotos"), `precise` (TrueDepth, with `accuracyMm`), `reference`
(built-in model). Results are deterministic for the same input (tested byte for byte, `quality.json` aside, which
holds the processing time). Determinism is enforced by `face_engine.threads`: BLAS (OpenBLAS, MKL, BLIS,
Accelerate) and OpenMP are pinned to one thread with dynamic adjustment off, whatever the operator sets; the
worker's `FACE_ENGINE_THREADS_PER_WORKER` budget goes only to the Numba texel kernels, whose output does not depend
on the thread count.

### Measurement report

All in millimetres or degrees, on the neutral head:
- **Facial thirds**: trichion–glabella, glabella–subnasale, subnasale–menton (vertical), with percentages. The
  trichion is the hairline found in the frontal image and cast onto the mesh; when it is not visible the top
  forehead landmark is used and `upperBoundary` says `forehead_landmark`.
- **Bizygomatic** (zygion–zygion) and **bigonial** (gonion–gonion) widths.
- **Eyebrow height** per side (brow apex above the mid-point of the canthi) and the difference.
- **Upper:lower lip** vermilion heights and ratio (reference 1:1.6).
- **Nasolabial angle** from the midsagittal profile, only when a profile was seen (a side photo or a scan).
- **Symmetry index**: the midsagittal plane is fitted to mirror-vertex pairs; index =
  100 · (1 − mean asymmetry / mean distance to the plane), globally and for forehead, brows, eyes, nose, cheeks,
  lips, chin and jaw, plus the per-vertex map.

## How it works

**Quality gate (photos).** Decodes JPEG/PNG/HEIC (EXIF orientation and focal length), detects faces with MediaPipe,
then checks resolution, a single face, the face fully in frame, distance (face size and the iris-based camera
distance), the head pose for the labelled view (front ≤ 12°, sides 25–65° to the correct side, roll ≤ 10°,
pitch ≤ 15°), sharpness, exposure, even lighting and a neutral expression. Every rejection has a pt-BR reason from
the message catalog. The front photo is required; rejected side photos are reported and skipped.

**Multi-view fitting.** Levenberg–Marquardt on robust (Cauchy, IRLS) reprojection errors of the 468 landmarks in
all views, with analytic Jacobians: FLAME identity (up to 100 components), expression and jaw (then neutralised),
one pose per view, the focal length when EXIF is missing, unit-variance priors and a metric depth prior from the
iris diameter (11.7 mm). Coarse to fine; contour landmarks on the far side of a turned head are ignored.

**Texture.** Every texel of the UV layout is projected into each photo (Numba kernel, z-buffer visibility, view
angle and a feathered face-region weight), views are colour-matched to the front photo (robust gain/bias),
combined with multi-band blending, unseen skin takes its mirror texel, and the rest is filled by push-pull towards
the median skin tone.

**TrueDepth.** Strict `.afscan` v1 reader (contracts.md §5) → flying-pixel removal → block-sparse TSDF fusion in
face-anchor space (1 mm voxels; NumPy, or CuPy on a GPU) → marching cubes → rigid initialisation from the ARKit face
geometry → Gauss–Newton shape and pose fit to the fused surface with landmark semantics from the frontal colour
frame → non-rigid per-vertex offsets (Laplacian-regularised, face region only) → displacement and normal maps
from the TSDF zero crossing → texture from up to 8 colour frames → accuracy = RMS distance between the face-region
depth samples and the delivered surface. Frames with strong ARKit blend shapes are dropped; a mostly non-neutral
scan is rejected. A `photos`-mode package goes through the photo pipeline, with front/left/right taken from the
measured head pose.

**Landmark embedding.** No third-party FLAME landmark embedding is used: the Apache-2.0 MediaPipe canonical face is
registered to the model template (similarity ICP, then non-rigid ICP) once per model and each landmark is stored as
a (triangle, barycentric) point valid for every shape.

**Facial regions.** Every template skin vertex gets coordinates in the frame of the MediaPipe canonical face
(through the registered canonical mesh inside the face, through the inverse similarity elsewhere); fixed rules
anchored on canonical landmarks (canthi, brows, alae, lip contours, the face oval and the mandible line) assign one
of the 22 regions, then a two-pass one-ring majority filter removes isolated vertices (`landmarks/regions.py`).

**Anatomy warp.** Each layer point is embedded on the template skin (closest triangle, barycentrics, signed normal
offset). On the patient it follows that triangle; within 6 mm of the skin it keeps its depth exactly (scaled with
the head's overall size), beyond 16 mm it follows a thin-plate-spline volumetric field fitted to the skin
displacement (no folds, affine motion exact), with a smooth blend between; points that would cross the skin are
pushed back below it (angle-weighted pseudo-normals, correct at creases). Until a licensed pack is installed the
layers are `not_installed` — nothing is ever synthesised in their place.

## Formats

### Anatomy pack (`af-anatomy-pack` v1)

Mounted at `FACE_ENGINE_ANATOMY_DIR`:

```
pack.json
layers/<layer id>.glb      one glTF per layer; each node is one structure (node.name = structure id,
                           node.extras.label = {"pt-BR","en","es"}); triangles only; no node transforms;
                           positions in the FLAME 2023 Open template space (neutral shape, zero pose, metres)
anchors.json               {"anchors": [{"id","layer","structure","position":[x,y,z],"label":{...},
                                          "technique","riskLevel"}]}
```

```json
{"format": "af-anatomy-pack", "version": 1, "packId": "…", "packVersion": "…", "vendor": "…",
 "licence": {"id": "…", "commercialUse": true, "attribution": "…"},
 "template": {"model": "flame2023_open", "sha256": "<SHA-256 of the FLAME file>"},
 "units": "m",
 "layers": [{"id": "muscles", "file": "layers/muscles.glb", "sha256": "…"}],
 "anchors": {"file": "anchors.json", "sha256": "…"}}
```

Layer ids are those of contracts.md §6 except `skin` (the reconstructed surface) and `planned_points` (clinic
data, anchored by the engine). Every file is checksum-verified; a pack authored on another template is
`incompatible`; a licence without commercial use is refused.

### Built-in heads (`af-builtin-head` v1)

`FACE_ENGINE_BUILTIN_DIR/<model_female|model_male>/head.json` with `licence` (commercial use), `template`
(`model`, `sha256`, `uvLayout`), `shape` (FLAME coefficients) and checksummed `files`: `albedo` (square
power-of-two PNG in the model UV layout), optional `offsets` ((5023, 3) float32 little-endian) and `normal`.

## Privacy, limits and cost

- Inputs are written to a private temp area (`0700`) and deleted as soon as the job ends, whatever the outcome;
  they never survive a restart.
- Results are encrypted at rest (AES-256-GCM, `FACE_ENGINE_RESULT_KEY`, job id and file name as associated data)
  and deleted after `FACE_ENGINE_RESULT_TTL_S` (the platform API keeps the permanent copy); job records hold no
  health data.
- No network calls at runtime: the MediaPipe Face Landmarker bundle (`face_engine/data/mediapipe/face_landmarker.task`)
  ships inside the package, pinned by SHA-256 and verified before it is loaded; nothing is downloaded.
- Per-organisation limits: `FACE_ENGINE_TENANT_MAX_RUNNING` (fair scheduling between organisations) and
  `FACE_ENGINE_TENANT_MAX_QUEUED` (429 beyond it); job timeout; 150 MB upload limit; zip-bomb and path checks on
  scan packages.
- Nothing starts by itself: a job runs only when the platform submits it. Every job reports its CPU seconds and wall
  time (metered by the API); the Founder can pause intake and stop all jobs.
- CPU-only works everywhere; `FACE_ENGINE_DEVICE=auto` uses a CUDA GPU for the volumetric fusion when the `gpu`
  extra (CuPy) and a device are present.
- Structured JSON logs never contain secrets or patient content.

## Tests

```bash
uv run ruff check src tests scripts && uv run ruff format --check src tests scripts
uv run mypy --strict
uv run pytest -q
```

The suite runs on a synthetic morphable model with exactly the FLAME structure (5 joints, LBS, pose correctives,
identity/expression bases, eyeballs, UVs). Ground truth is rendered: heads with known parameters become JPEG photos
(with EXIF) and `.afscan` packages (depth with noise, ARKit conventions), errors are asserted in millimetres. A
ground-truth landmark detector isolates the reconstruction from MediaPipe's appearance model on rendered faces;
MediaPipe itself is exercised on rendered heads and, for the quality gate, on the real-photo-style faces of the
approved mockups. Golden outputs live in `tests/golden/` (`scripts/update_golden.py` regenerates them after an
intentional change). GLBs produced by the tests are checked by the Khronos validator in CI.

## FLAME in CI

Tests marked `flame` (loader, embedding and the photo and TrueDepth ground-truth checks re-run on FLAME) are
collected only when `FACE_ENGINE_FLAME_MODEL_PATH` points to a file; otherwise they are deselected (not skipped).
To enable them in GitHub Actions, add two repository secrets:

- `FACE_ENGINE_FLAME_MODEL_URL`: a private, authenticated download URL of `flame2023_Open.pkl` (for example a
  pre-signed object-storage URL; the licence does not allow publishing the file);
- `FACE_ENGINE_FLAME_MODEL_SHA256`: its SHA-256.

The `flame-tests` job then downloads it, verifies the digest and runs `pytest -m flame`. Locally:
`FACE_ENGINE_FLAME_MODEL_PATH=/path/flame2023_Open.pkl uv run pytest -m flame`.

## Performance

On 4 vCPU (no GPU), warm worker: three 12 MP photos (4032 × 3024) → all outputs in about 7 s (budget: 20 s;
asserted by `test_three_12mp_photos_finish_well_under_20_seconds`, written to `test-output/timings.json`).
A 9-frame TrueDepth package (640 × 480 depth) takes about 25–35 s, dominated by fusion, registration and the
multi-frame texture.
