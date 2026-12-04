# Third-party models, data, assets and software

Everything below allows commercial use. Versions are pinned by `uv.lock`.

## Models, data and assets

| Item | Where it is used | Licence | Notes |
|---|---|---|---|
| **FLAME 2023 Open** head model | the head topology, identity/expression bases and skinning of every reconstruction | **CC-BY-4.0** | Not committed. Downloaded by the operator after the free registration at <https://flame.is.tue.mpg.de> and mounted at `FACE_ENGINE_FLAME_MODEL_PATH`, pinned by SHA-256. Earlier FLAME releases (2017, 2019, 2020, 2023 non-Open) are **not** allowed and are never used. |
| MediaPipe Face Landmarker model bundle (`src/face_engine/data/mediapipe/face_landmarker.task`: face detector, 478-point face mesh with iris, blend shapes) | 468 + 10 iris landmarks on photos and colour frames | Apache-2.0 | Google AI Edge model `face_landmarker/float16/1`, downloaded once from <https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task> and committed unchanged; SHA-256 `64184e229b263107bc2b804c6625db1341ff2bb731874b0bcc2fe6544e0bc9ff`, verified before loading. Model card: <https://ai.google.dev/edge/mediapipe/solutions/vision/face_landmarker>. Copyright The MediaPipe Authors. No download at runtime. The web AR mirror serves the same file. |
| MediaPipe canonical face model (`src/face_engine/data/mediapipe_canonical_face_model.obj`) | registers the landmark set onto the head model; facial regions (`regions.json`); its texture coordinates are the `mediapipe_face_v1` layout of the AR layer packs; synthetic development model | Apache-2.0 | Copied unchanged from `google-ai-edge/mediapipe`, `mediapipe/modules/face_geometry/data/canonical_face_model.obj`. Copyright 2020 The MediaPipe Authors. |
| Approved mockups (`docs/design/*.jpg`) | read by the tests as real-photo-style faces for the quality gate | Proprietary (the product owner's) | Not copied into this service. |
| Licensed anatomy pack | anatomy layers, AR layer packs | Vendor licence (commercial) | Bought later; converted with `face-engine convert-anatomy` (refuses a licence without `commercialUse: true`) and installed at `FACE_ENGINE_ANATOMY_DIR` or through `PUT /v1/admin/anatomy-pack`; the loader and the verifier refuse packs whose licence does not declare commercial use. The vendor's attribution travels in every warped layer (`asset.copyright`) and AR pack (`licence`). |
| Licensed built-in heads (`model_female`, `model_male`) | reference heads | Vendor licence (commercial) | Converted with `face-engine convert-head` (refuses a licence without `commercialUse: true`), installed at `FACE_ENGINE_BUILTIN_DIR` or through `PUT /v1/admin/builtin-heads/{modelId}`. |

### FLAME 2023 Open attribution (CC-BY-4.0)

> This product uses the FLAME 2023 Open head model by the Max Planck Institute for Intelligent Systems
> (Tianye Li, Timo Bolkart, Michael J. Black, Hao Li, Javier Romero), licensed under the Creative Commons
> Attribution 4.0 International licence (<https://creativecommons.org/licenses/by/4.0/>). Changes: the model is
> fitted to each patient's photos or scan; the delivered meshes keep the FLAME topology.
> Reference: T. Li, T. Bolkart, M. J. Black, H. Li and J. Romero, "Learning a model of facial shape and
> expression from 4D scans", ACM Transactions on Graphics (Proc. SIGGRAPH Asia) 36(6), 2017.
> <https://flame.is.tue.mpg.de>

The same attribution is written into every exported GLB (`asset.copyright`) and returned by `GET /v1/engine`.

### Deliberately not used

No code, models or data from DECA, EMOCA, MICA, SMIRK, nvdiffrast, the Basel Face Model, LYHM, ICT-FaceKit, dlib
68-point models, or any published FLAME/MediaPipe landmark embedding (those come from non-commercial projects).
The landmark embedding, fitting, fusion, registration, texturing, rasterisation and anatomy warp are this
service's own code.

## Python runtime packages

| Package | Licence | Package | Licence |
|---|---|---|---|
| fastapi | MIT | numpy | BSD-3-Clause |
| starlette | BSD-3-Clause | scipy | BSD-3-Clause |
| uvicorn | BSD-3-Clause | numba | BSD-2-Clause |
| python-multipart | Apache-2.0 | llvmlite | BSD-2-Clause AND Apache-2.0 WITH LLVM-exception |
| pydantic, pydantic-core, pydantic-settings | MIT | scikit-image | BSD-3-Clause |
| mediapipe 1.3.0 | Apache-2.0 | opencv-contrib-python | Apache-2.0 |
| certifi | MPL-2.0 (unmodified, used as a library) | absl-py, flatbuffers | Apache-2.0 |
| sounddevice (dependency of mediapipe; never used) | MIT | | |
| matplotlib (dependency of mediapipe) | PSF-based matplotlib licence (permissive) | contourpy, cycler, kiwisolver, fonttools, pyparsing | BSD / MIT |
| pillow | MIT-CMU (HPND) | pi-heif | BSD-3-Clause; bundles libheif and libde265 (LGPL-3.0, dynamically linked, decoder only, no GPL encoders) |
| meshoptimizer (Python bindings) | MIT | cryptography | Apache-2.0 OR BSD-3-Clause |
| assimp-py 1.2.0 (FBX reader of the asset converters) | MIT (bindings); bundles the Open Asset Import Library 6.0 (BSD-3-Clause) with poly2tri (BSD-3-Clause), statically linked; manylinux wheels, no system packages | | |
| prometheus-client | Apache-2.0 AND BSD-2-Clause | imageio, tifffile, lazy-loader, networkx | BSD |
| anyio, h11, annotated-types, typing-inspection | MIT | idna, click, python-dotenv, python-dateutil | BSD-3-Clause |
| packaging | Apache-2.0 OR BSD-2-Clause | typing-extensions | PSF-2.0 |
| cffi, pycparser | MIT-0 / BSD-3-Clause | tzdata | Apache-2.0 |
| opentelemetry-api | Apache-2.0 | cupy-cuda12x (optional `gpu` extra) | MIT |

## Development, CI and image

| Tool | Licence |
|---|---|
| uv | Apache-2.0 OR MIT |
| ruff | MIT |
| mypy | MIT |
| pytest, pytest-cov | MIT |
| httpx | BSD-3-Clause |
| pip-audit (CI) | Apache-2.0 |
| Khronos glTF validator `gltf-validator` (CI) | Apache-2.0 |
| `python:3.12-slim-bookworm` base image | PSF-2.0 (Python) + Debian packages (DFSG-free licences); runtime adds `libgl1`, `libglib2.0-0`, `libgomp1`, `libegl1`, `libgles2` (libglvnd: MIT-style; Mesa: MIT) |
