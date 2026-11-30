# 3D Studio, Face AI and the face engine (Build 3B)

How the 3D modules fit together: the face engine (`services/face-engine`), the API and worker modules, the web
screens (Studio, Face AI, AR mirror, 3D from photos) and the Founder console. Product rules come from
`CLAUDE.md`; formats shared between builds from `docs/brief/contracts.md` (§4 service auth, §5 scan package,
§6 anatomy layers, §7 face sources, §8 hand-offs).

## Pieces

| Piece | Where | What it does |
|---|---|---|
| Face engine | `services/face-engine` (Python, FastAPI) | Photos (1–3) or a TrueDepth `.afscan` → the head on the FLAME 2023 Open topology (`head.glb` with meshopt, landmarks, measurements, regions, quality report, warped anatomy layers). Photo AI and the dynamic-wrinkle scale. Converters for licensed heads and anatomy. HMAC service auth (contracts §4). |
| Engine client | `packages/core/src/face3d/engine-client.ts` | Signs every request (verified against the engine's reference vectors), never repeats a signature, verifies every downloaded file's SHA-256. |
| Reconstruction runner | `packages/core/src/face3d/runner.ts`, worker job `face3d.reconstruction_run` | Submits once per attempt key, follows progress, honours cancel requests, copies the results into encrypted object storage, keeps the summary encrypted per field, meters once in the spend ledger, publishes progress and the final notification. Resumes from the database after any restart. |
| Pack installer | `packages/core/src/domain/face3d-platform.ts` (`runPackInstall`), job `face3d.pack_install` | Pushes a verified licensed pack to the engine; for anatomy, bakes the web AR texture packs of every installed layer. |
| Engine sync | `packages/core/src/face3d/sync.ts`, job `face3d.engine_sync` (every 10 min) | Re-installs packs on an engine that lost them (new container or volume); re-enqueues reconstructions stuck in the queue. |
| Face AI analysis | `packages/core/src/face3d/analysis.ts` | Deterministic proportions, asymmetries and dynamic-wrinkle findings from the engine's outputs; treatment candidates with typical starting ranges; the three nested proposals of screen 3. |
| Data | migration `packages/db/migrations/0300_face3d.sql` | `face_reconstructions`, `face_result_files`, `face_packs` (soft delete, RLS per organisation; the platform's built-in heads are readable by every tenant and writable by nobody but the platform). |
| Founder console | `/founder/motor-3d` | Engine state, pause new requests, stop everything, built-in heads (process, metered), licensed packs (resumable upload, verify, install, retire). |
| Clinical 3D | `packages/core/src/domain/face3d-clinical.ts`, migration 0302 | 3D from 1–3 standardized photos and from TrueDepth scans (consent `face_capture`, the plan's Studio module and monthly allowance, the spend guard), the Studio's data per patient, Beauty Evolution (rigid alignment on stable regions, mm along the normal, ml per region; cached, sealed). |
| Smart Face Map | `packages/core/src/domain/face3d-map.ts` | Planned points per session (family labels T1, F2…; product, lot, units or ml, depth, technique; anchors on the FLAME topology; clinical content sealed). A record draft the professional saves through Build 2's `records.create`; the points that record applied become applied. |
| Face AI and Photo AI | `packages/core/src/domain/face-ai.ts`, `face3d/analysis-run.ts` | Engine photo and wrinkle analyses plus the 3D measurements into the deterministic report (worker job, metered `face_ai.analysis`); the AI explanation on request (platform AI engine, no identifiers sent); a proposal's Beauty Plan draft for Build 2's `beauty_plans.create`; quality checks and alignments of standardized photos. |
| Web | `apps/web/src/features/face3d`, `face-ai`, `ar-mirror`, `face-capture`, `camera`; `packages/face3d` | The WebGL2 viewer and Studio, Face AI, the web AR Live Muscle Mirror (MediaPipe on the device, nothing leaves the phone), guided capture; `@af/face3d` (head GLB reader, alignment, Beauty Evolution, anchors, colour maps) is shared with the API. |

## Configuration

API and worker (`apps/api/.env.example`, `infra/.env.example`):

| Variable | Meaning |
|---|---|
| `FACE_ENGINE_URL` | Base URL of the engine (`http://face-engine:8080` in the compose stack; never exposed by Caddy). |
| `FACE_ENGINE_HMAC_KEY` | The shared key of contracts §4 (≥ 32 bytes), the same value as the engine's. Without it every 3D action answers `face_engine_not_configured`. |
| `FACE_ENGINE_TIMEOUT_MS` | Per-request timeout for ordinary calls (uploads and pack installs use longer ones). |
| `FACE3D_URL_TTL_SECONDS` | Lifetime of the signed URLs of result files (default 600). |

The engine's own settings are in `services/face-engine/.env.example` and its README.

## Money (law 15)

- Nothing starts by itself: a reconstruction runs only from an explicit request (a person's tap, or the Founder
  processing a built-in head).
- Every reconstruction is checked against the kill switch and the limits before it is accepted and again before
  the worker runs it (a blocked run is never retried automatically), and is metered once under
  `face3d.reconstruction` when it succeeds (failures and cancellations are not charged; their CPU time is kept on
  the record).
- The Founder prices the meter in *Gastos*, sets limits there, and has two levers in *Motor 3D*: pause new
  requests and stop everything now.

## Privacy (law 17)

Face models are biometric, sensitive health data:

- result files are stored through the platform's object storage with envelope encryption, served only through
  short-lived signed URLs; the measurement summary is encrypted per field (`face_reconstructions.summary_ct`);
- the engine keeps inputs only for the duration of a job and results only until the worker copied them;
- reads of a reconstruction are audited; exports (`POST /face3d/reconstructions/{id}/export`) and deletion
  requests (`…/delete`, soft delete with a reason, restorable) need a recent step-up;
- job payloads carry ids only.

## Licensed packs: installing them (what Patrick does when the files are bought)

1. Check the licence allows commercial use (the platform refuses any pack whose licence does not declare it).
2. Convert the vendor files with the engine's command line, on a machine with the licensed FLAME 2023 Open file:
   - reference heads: `face-engine convert-head <scan.obj|.glb> --id model_female --licence licence.json --zip model_female.zip`
   - anatomy: `face-engine convert-anatomy <anatomy.glb> --mapping mapping.json --zip anatomy.zip`
   (see `services/face-engine/README.md` for the mapping file and every option).
3. In the Founder console, *Motor 3D → Pacotes licenciados → Enviar pacote*: upload the ZIP (resumable, up to
   1 GB), open it, **Verificar** (checksums,
   safe paths, licence, the head-model template), then **Instalar**.
4. For the built-in heads, press **Processar** (one metered reconstruction each). After a new anatomy pack, the
   console marks the heads processed with the old one; reprocess them to show the new layers.
5. iPhone/iPad AR mirror textures (`arkit_face_v1`) are uploaded the same way as *Camada do espelho AR* packs.
   The web AR mirror's textures (`mediapipe_face_v1`) are baked automatically when an anatomy pack is installed.

Until a pack is installed its layers and models show "Em breve" everywhere; nothing is ever synthesised in their
place.

## Endpoints the iPhone/iPad app calls (contracts §8)

| App endpoint (`apps/ios/.../ClinicalEndpoints.swift`) | Action | Notes |
|---|---|---|
| `GET /anatomy/layer-packs?platform=ios_arkit_face` → `[LayerPackInfo]` | `anatomy.layer_packs.list` | One entry per layer id; `installed` entries carry `downloadURL` (absolute, signed), `sha256`, `byteSize`, `version`, `licence`. |
| `POST /scans/{scanId}/process` → `ScanProcessingJob` | `scans.process` | `scanId` is the `objectId` of the completed `scan_package` upload (Build 2). One reconstruction per scan (a repeated tap answers the same `jobId`); `state` queued · processing · done · failed; `estimatedCost` from the Founder's price of `face3d.reconstruction`. Needs the patient's `face_capture` consent. |
| `GET /sessions/{sessionId}/planned-points` → `[PlannedPoint]` | `treatment_plans.points.list` | The app's fields plus the web's (ignored by the app). `sites` are in ARKit face-anchor space, estimated by placing the head's glabella landmark at the app's own procerus anchor (0, 0.038, 0.06) m; the app binds each to the nearest vertex. Product kinds the app does not know arrive as `other`. |

### Permission ids used by the app

The app hides what the person cannot do using short ids (`apps/ios/.../Permissions.swift`); the server's keys are
in `docs/permissions.md`. For the 3D modules:

| App id | Server permission |
|---|---|
| `scans.capture` | `face3d.scan.capture` |
| `scans.upload` | the platform's `files.scan_package.upload` |
| `ar_mirror.use` | `face3d.ar_mirror.use` |
| `ar_mirror.record_video` | `face3d.ar_mirror.record` |
| `treatment_plans.read` | `face3d.map.read` |
