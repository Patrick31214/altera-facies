# Contracts shared between builds

## 1. Brand
- The product name lives in ONE config value: `BRAND_NAME = "Altera Facies"` (a working name; the final name will replace it). Never hard-code the name anywhere else, in any app.
- The logos are in `docs/design/brand/`. Each app copies them into its own assets.

## 2. IDs, time, money
- IDs are UUIDv7 strings.
- Times are ISO 8601 in UTC in every API. Each clinic has an IANA time zone (default `America/Sao_Paulo`).
- Money is an integer number of minor units (the `amountCents` field: cents for BRL, USD and EUR; the exponent comes from ISO 4217) plus an ISO 4217 currency. A clinic's currency comes from its organization's country.
- Countries are ISO 3166-1 alpha-2 codes; languages are BCP 47 tags; phone numbers are stored in E.164.

## 3. API conventions
These apply to `apps/api` and to every client: web, iOS, AI tools.
- **Base:** path `/v1`, JSON. OpenAPI 3.1 is served at `/v1/openapi.json` and generated from the action registry.
- **Auth:**
  - Web uses httpOnly, Secure, SameSite=Strict session cookies, plus the `X-CSRF-Token` header on mutations.
  - Mobile uses `Authorization: Bearer <access token>` (lifetime 15 min). Refresh tokens rotate and are bound to the `X-Device-Id` header (a UUID generated per installation and kept in the Keychain).
- **Tenant context:** headers `X-Org-Id` and `X-Clinic-Id`. They are always validated against the caller's memberships, never trusted alone.
- **Errors:** `{"error": {"code": "permission_denied", "message": "<pt-BR text>", "details": {}, "requestId": "<id>"}}`, with the correct HTTP status. Codes are snake_case and stable.
- **Pagination:** keyset only. Request with `?limit=50&cursor=<opaque>`; responses are `{"items": [...], "nextCursor": "<opaque>" | null}`.
- **Idempotency:** every mutation accepts an `Idempotency-Key` header.
- **AI proposals:**
  1. `POST /v1/ai/proposals` with `{actionId, input, rationale}` creates a proposal and executes nothing.
  2. A permitted human confirms with `POST /v1/ai/proposals/{id}/confirm`, or rejects it.
  3. The backend runs the action only after confirmation, as the confirming human, and audits both steps.

## 4. Service-to-service authentication (api ↔ face-engine)
- Headers: `X-AF-Timestamp`, in unix seconds, and `X-AF-Signature`.
- `X-AF-Signature` is the lowercase hex of HMAC-SHA256(key, `timestamp + "\n" + METHOD + "\n" + path + "\n" + hex(sha256(body))`). The key is in the env var `FACE_ENGINE_HMAC_KEY` on both sides.
- Reject requests older than 300 s and replays (same signature within the window).

## 5. Scan package v1 (`.afscan`)
The iOS app produces it and the face engine consumes it.

The package is a ZIP file. Images are stored uncompressed; JSON and depth files are deflated. Limits: at most 60 frames and 150 MB.

**`manifest.json`**
```json
{
  "format": "afscan",
  "version": 1,
  "createdAt": "2026-11-29T18:02:11Z",
  "app": { "version": "1.0.0 (1)" },
  "device": { "model": "iPhone16,1", "os": "18.1" },
  "mode": "truedepth",
  "subjectRef": "<opaque id, never a name>",
  "expressionCheck": { "neutral": true, "maxBlendShape": 0.12 },
  "frames": [
    { "index": 0, "timestamp": 12.345, "yawDeg": -32.1, "pitchDeg": 2.0,
      "color": "frames/0000_color.jpg", "depth": "frames/0000_depth.bin",
      "face": "frames/0000_face.json" }
  ]
}
```
- `mode` is `"truedepth"` or `"photos"`.

**Colour images:** JPEG (quality ≥ 0.92) or HEIC, sRGB, at the camera's native resolution, with the orientation already applied (pixels upright).

**Depth (truedepth mode):** a little-endian float32 file in metres, row-major, of size `depthWidth × depthHeight`. Pixels with no data are NaN.

**`frames/NNNN_face.json`**
```json
{
  "imageWidth": 1920, "imageHeight": 1440,
  "cameraIntrinsics": [fx, 0, cx, 0, fy, cy, 0, 0, 1],
  "cameraTransform": [16 floats, column-major, ARKit world space],
  "faceTransform": [16 floats, column-major, ARKit world space],
  "faceVertices": [[x, y, z], ...],
  "blendShapes": { "browDownLeft": 0.02, "...": 0.0 },
  "depthWidth": 640, "depthHeight": 480,
  "depthIntrinsics": [fx, 0, cx, 0, fy, cy, 0, 0, 1],
  "lightEstimate": { "ambientIntensity": 1000.0, "ambientColorTemperature": 6500.0 }
}
```
- `cameraIntrinsics` are at the colour image's resolution; `depthIntrinsics` are scaled to the depth resolution.
- `faceVertices` holds the 1220 ARFaceGeometry vertices, in face-anchor space, in metres.
- `blendShapes` holds all 52 ARKit blend shapes.

**Photos mode:** 1–3 frames (front, left about 45°, right about 45°) with `"depth": null`. face.json carries the intrinsics when known; otherwise they come from the EXIF focal length. The ARKit fields are omitted when not available.

**Coordinates:** ARKit right-handed, in metres, with column-major 4×4 matrices. The camera looks down −Z.

## 6. Anatomy layers
These ids are shared by the engine, the 3D Studio and the AR mirror.

| id | pt-BR label |
|---|---|
| `skin` | Pele |
| `fat` | Gordura |
| `smas_ligaments` | SMAS e ligamentos |
| `muscles` | Músculos |
| `arteries` | Artérias |
| `veins` | Veias |
| `nerves` | Nervos |
| `bone` | Osso |
| `risk_zones` | Zonas de risco |
| `planned_points` | Pontos planejados |

## 7. Face sources
| id | pt-BR label |
|---|---|
| `patient_scan` | 3D real · TrueDepth |
| `patient_photos` | 3D estimado · fotos |
| `model_female` | Modelo feminino |
| `model_male` | Modelo masculino |

A layer pack that isn't installed is reported as `not_installed` and shown as "Em breve". It is never faked.

## 8. Wave 2: hand-offs between parallel builds
Builds 2, 3B and 4 run at the same time. A part another build needs is published early as a hand-off commit on the producer's branch; the consumer merges it as soon as it appears.

| Hand-off | Producer (branch) | Contents | Consumers |
|---|---|---|---|
| `countries` | Build 4 (`claude/af-b4-network`), first | countries catalog and the Founder's switches; organization and clinic country; money in every ISO 4217 currency; tax-ID, phone and address validation and formatting per country | Build 2 |
| `platform` | Build 2 (`claude/af-b2-clinic`), first | object storage and resumable uploads; realtime (WebSocket); notifications (Web Push, in-app, e-mail) with categories, preferences, quiet hours and deep links; the PWA shell (manifest, service worker, offline outbox, install guide); the AI engine (Claude tool use over the action registry, proposals, streaming, metering and limits) | Builds 3B and 4 |
| `clinical` | Build 2 (`claude/af-b2-clinic`), second | patients, treatment sessions, products and stock lots, record applications, patient photos, Beauty Plan drafts (data model, permissions, actions, API, tests) | Build 3B |
| `payments` | Build 4 (`claude/af-b4-network`), second | the payments layer (provider interface; Stripe, Asaas, Pagar.me and Mercado Pago adapters; routing per country), clinic receiving accounts, patient charges, refunds, webhooks, payouts | Build 2 |

Rules:
- **Publish:** when the part is complete and its tests pass, commit with a subject that starts with `Hand-off <name>:` (for example `Hand-off countries: …`) and push your branch. Keep working on top of it. A later fix to a published part is another commit whose subject starts with `Hand-off <name> (fix):`. Never rebase, amend or force-push anything already pushed.
- **Consume:** while doing work that doesn't need it, check every few minutes with `git fetch origin <producer branch>` and `git log -1 --format=%H --grep='^Hand-off <name>' origin/<producer branch>`. When that commit appears or changes, `git merge` it into your branch (never rebase), resolve conflicts, regenerate generated files and run the tests. If everything else is done and a hand-off is still missing, keep checking every 5 minutes for up to 3 hours, then write it in your report.
- **Migration versions:** Build 4 `0100`–`0199`, Build 2 `0200`–`0299`, Build 3B `0300`–`0399` (dependencies always sort first).
- **Wave 3:** Build 5B uses migration versions `0400`–`0449` and Build 6A `0450`–`0499`. Neither needs a hand-off from the other.
- **Generated files** (`packages/sdk`, `docs/permissions.md`, `docs/actions.md`, `THIRD_PARTY.md`, `pnpm-lock.yaml`): never edit or merge them by hand; after every merge, regenerate them with the scripts.
- **iOS contract:** the iPhone and iPad app already calls the API through `apps/ios/Packages/Networking/Sources/Networking/Endpoints/*.swift`, with the models in `apps/ios/Packages/Core/Sources/Core/Models` and the resumable upload protocol in `apps/ios/Packages/Networking/Sources/Networking/Upload/UploadService.swift`. Implement those endpoints with exactly those paths, methods and payloads, so Build 5B only switches the app from its mock to the real API. Build 2: sessions, patients, consents, uploads, photos, media, record drafts, emergency, stock lots, Copilot. Build 3B: scans, planned points, anatomy layer packs. Read `apps/ios`; never modify it.
