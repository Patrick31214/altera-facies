# iPhone & iPad professional app (builds 5A and 5B)

Native Swift 6 / SwiftUI app for iOS 17+ on iPhone and iPad: 3D face scan
(TrueDepth and standardised photos), AR Live Muscle Mirror, Voice Clinic,
Emergency Assist and Copilot, with forced 2FA sign-in. It talks to the server
only through the `APIClient` protocol. Every build talks to the **real API**
through `URLSessionAPIClient` (build 5B). The development mock of the API, its seed and
the *ambiente de demonstração* label exist only in Debug builds, previews and
tests (see "Configurations").

## Layout

```
apps/ios/
├── project.yml            XcodeGen spec (the .xcodeproj is generated, never committed)
├── Config/                xcconfigs: Brand (the ONE product-name value), Signing, Base, Debug, TestServer, Release
├── App/                   app target: Sources (shell, routing, hosts, push), Resources (assets, icons, privacy manifest,
│                          InfoPlist.strings), Development (Debug only: mock wiring, demo label, simulated camera), Info.plist
├── AppTests/              app unit tests (routing, deep links, restoration, greeting, sign-out, configurations)
├── AppUITests/            UI tests on the mock API (sign-in + 2FA, today, scan, emergency, voice, Copilot, Dynamic Type, accessibility audits)
├── AppLiveUITests/        UI tests on the real API (sign-in + 2FA, Today, scan upload with live 3D status, Emergency, Voice draft, Copilot)
├── ContractTests/         the real client against the real stack (SwiftPM, runs on Linux and macOS); stack/ starts the stack
├── Packages/              one Swift package per module (Swift 6 language mode)
│   ├── Core               models, permissions, pt-BR/en/es message catalog, formatting, logging, deep links,
│   │                      UUIDv7, encrypted local storage, SHA-256, ZIP + DEFLATE, the pt-BR dictation parser
│   ├── DesignSystem       Nacre tokens, Cardo/Inter fonts, Phosphor icons, components (light clinic / dark theatre / emergency)
│   ├── Networking         APIClient protocol, URLSessionAPIClient, endpoints (contracts.md §3), error envelope, step-up,
│   │                      background multi-part uploads with resume, offline outbox, realtime (WebSocket), connectivity;
│   │                      NetworkingMock (Debug only): the complete mock API and its development seed
│   ├── Auth               Keychain, device id, rotating refresh tokens, TOTP / passkey / recovery-code 2FA, enrolment, screens
│   ├── FaceScan           screen 6: guidance engine, ARKit + Vision capture, quality checks, `.afscan` writer and validator
│   ├── ARMirror           screen 7: blend-shape → muscle mapping, expression guide, Metal layer renderer, layer-pack slot, recording
│   ├── VoiceClinic        screen 8: on-device pt-BR speech, structured draft, AI proposal → human confirmation
│   ├── EmergencyAssist    screen 9: incident timeline (offline, encrypted, synced), hyaluronidase stock, referral call
│   └── Copilot            screen 13: chat, voice input, answer cards, proposals that need confirmation
└── scripts/               CI helpers (simulator picker, package test runners, configuration checks, Mac services, icon renderer)
```

Every module keeps its logic platform-independent (and tested on Linux) and
puts UIKit/SwiftUI/ARKit/AVFoundation/Speech/Metal code behind `#if os(iOS)`
and behind protocols (`FaceCaptureSource`, `SpeechRecognizing`,
`ExplanationRecording`, `ConnectivityMonitoring`, `SecretStore`, `APIClient`),
so view models are tested with doubles in the Simulator and on Linux.

## Build and test locally (macOS)

```bash
brew install xcodegen
cd apps/ios
xcodegen generate
open ProfessionalApp.xcodeproj
```

Package logic tests run anywhere Swift 6 runs (including Linux):

```bash
cd apps/ios && ./scripts/test-linux.sh
```

Development sign-in (mock API, Debug only): `marina@aurora.dev` / `Aurora#2026`, then
the TOTP for secret `JBSWY3DPEHPK3PXP` (add it to any authenticator app) or a
recovery code from `Packages/Networking/Sources/NetworkingMock/DevelopmentSeed.swift`.
`recepcao@aurora.dev` / `Recepcao#2026` shows the mandatory 2FA enrolment and a
reception profile without clinical permissions.

## Configurations

`API_BASE_URL` is one value per configuration (`Config/<configuration>.xcconfig`):

| Configuration | API_BASE_URL | Development API | APNs |
|---|---|---|---|
| Debug | `http://localhost:4000` (the local API; plain http only for this Mac) | in UI tests (`-ui-testing`) and previews | development |
| TestServer | the test server, https (empty until set: the build fails) | compiled out | production |
| Release | production, https (empty until set: the build fails) | compiled out | production |

In an xcconfig `//` starts a comment, so write a URL as `https:/$()/api.example.com`.
A TestServer or Release build with an empty `API_BASE_URL` or `ASSOCIATED_DOMAIN`
stops in the "Check the build configuration" phase with a message that names the
value and the file. The mock (`Packages/Networking/Sources/NetworkingMock`), its
seed, the simulated camera and the label (`App/Development`) are listed in
`AF_DEVELOPMENT_SOURCES` and excluded from TestServer and Release. Two checks prove
it. `scripts/check-development-sources.py` (Linux) checks the lists, the exclusions
and that app code names them only inside `#if DEBUG`.
`scripts/check-configurations.sh` (macOS) builds TestServer and Release, finds
none of them in the products, and finds them in Debug.

## The real API (build 5B)

- **Client.** `URLSessionAPIClient` covers every endpoint of contracts.md §3. It
  sends `X-Client: ios/<version>`, uses TLS only (plain http is accepted only
  for loopback in Debug), maps the error envelope to `APIError`, and sends an
  `Idempotency-Key` on every write; the same key is reused on retries. Safe
  requests and idempotent writes are retried with backoff on network errors,
  408, 429 (waiting at least the envelope's `retryAfterSeconds`) and 5xx. Pagination is keyset (`cursor` /
  `nextCursor`), and cancellation follows Swift tasks.
- **Uploads.** Multi-part uploads run on a background `URLSession` and resume
  after a cut connection or an app relaunch (the journal is encrypted). The app
  then waits for the server's file check (`GET /v1/uploads/{id}/file`); a
  rejected file fails with a clear message.
- **Offline outbox.** Writes made offline (Emergency timeline, drafts) replay in
  order, exactly once, when the connection returns.
- **Sign-in.** E-mail and password, then forced 2FA: TOTP, passkeys
  (`ASAuthorization`) or a recovery code, with enrolment when missing. Refresh
  tokens rotate and are kept in the Keychain. Sensitive actions ask for step-up
  and are retried after it. You can sign out on this device or on all devices.
  An expired session goes to sign-in and comes back to the same screen.
  Passkeys and universal links use one value, `ASSOCIATED_DOMAIN` in
  `Config/Base.xcconfig`; the website serves `/.well-known/apple-app-site-association`
  from `APPLE_TEAM_ID` and `IOS_BUNDLE_IDS` (apps/web).
- **Realtime.** One WebSocket per person serves scan and 3D status, the
  Emergency timeline, Copilot streaming and unread badges. It reconnects with
  backoff and resumes its subscriptions, and each screen re-reads after a
  reconnect, so missed events are never lost.
- **Push (APNs).** The server's APNs provider is configured by `APNS_KEY_P8_BASE64`,
  `APNS_KEY_ID`, `APNS_TEAM_ID` and `APNS_TOPICS`. While they are missing, push is off and
  reported off (Settings → Notificações). Device tokens are stored in the same
  push-subscription model as Web Push. Permission is asked only when the person
  taps the card that offers it, never at launch. Every notification carries the
  link of its exact screen.
- **Universal links.** The website's own paths open the same screen in the app
  (`DeepLinkParser.appPaths` = apps/web `APP_LINK_PATHS`, checked by a web test).
  Without the app they stay on the website.
- **Scan and mirror.** The `.afscan` is validated on the device, uploaded, then
  validated on the server. 3D processing is queued only on an explicit tap, and
  its status is followed live until the result. The AR mirror downloads anatomy
  layer packs from the API, verifies them (SHA-256) and caches them.
- **AI proposals.** Voice Clinic drafts and Copilot actions are proposals. They
  run only when a permitted person confirms them. The server checks permission
  and validity, and a refusal is shown, never hidden.

## Contract tests (the real client against the real stack)

`ContractTests/` is a SwiftPM package. It runs the app's own client and feature
models against the API and worker built from the same commit. The stack is
PostgreSQL 17, Valkey and MinIO, with migrations, the development seed, the face
engine in development mode, and local doubles for Anthropic and APNs.

The tests cover sign-in with every 2FA method, token rotation and reuse
detection, step-up, sign-out, every endpoint, error cases and idempotency. They
also cover an upload resumed after a cut connection, the scan reconstructed by
the face engine, outbox replay, realtime with reconnect, and APNs delivery.

```bash
# Linux or macOS; PostgreSQL 17, Valkey and MinIO running (on a Mac: scripts/mac-services.sh start /tmp/af-services)
export DATABASE_ADMIN_URL=postgres://postgres@127.0.0.1:5432/altera REDIS_URL=redis://127.0.0.1:6379 \
  S3_ENDPOINT=http://127.0.0.1:9000 S3_BUCKET=af-ios S3_ACCESS_KEY=minioadmin S3_SECRET_KEY=minioadmin
pnpm install --frozen-lockfile                      # repository root
apps/ios/ContractTests/stack/start.sh               # writes apps/ios/build/stack/stack.env
cd apps/ios/ContractTests && set -a && . ../build/stack/stack.env && set +a && swift test
apps/ios/ContractTests/stack/stop.sh
```

## UI tests on the real API

The scheme `ProfessionalAppLive` (target `ProfessionalAppLiveUITests`, Debug)
launches the app against `LIVE_API_BASE_URL`. It covers sign-in with 2FA, Today
and notifications, a scan upload with live status up to the 3D result,
Emergency Assist, a Voice Clinic draft and a confirmed Copilot proposal. The
Simulator has no TrueDepth camera, so a Debug-only simulated camera replays the
stack's synthetic scan (`SCAN_FIXTURE_DIR`). With the stack running (above):

```bash
cd apps/ios && xcodegen generate
set -a && . build/stack/stack.env && set +a
TEST_RUNNER_LIVE_API_BASE_URL=$LIVE_API_BASE_URL TEST_RUNNER_SCAN_FIXTURE_DIR=$SCAN_FIXTURE_DIR \
  xcodebuild test -project ProfessionalApp.xcodeproj -scheme ProfessionalAppLive \
  -destination 'platform=iOS Simulator,name=iPhone 17 Pro' CODE_SIGNING_ALLOWED=NO
```

## How CI builds it

`.github/workflows/ios.yml` runs on changes under `apps/ios/**`, `apps/api/**`,
`apps/worker/**`, `packages/**`, `services/face-engine/**` and the lockfile:

1. **Logic tests (Linux):** the `swift:6.2-noble` container runs the development-sources check
   and `scripts/test-linux.sh`, which runs every package's tests.
2. **Contract tests (real stack, Linux):** PostgreSQL 17, Valkey and MinIO services, plus
   `ContractTests/stack/start.sh` (API and worker built from the commit, migrations, dev seed,
   face engine in dev mode). Then `swift test` runs in the Swift 6.2 image on the host network.
3. **Packages (iOS Simulator):** `macos-latest` with the newest stable Xcode;
   `scripts/test-packages.sh` builds and tests each package on the newest iPhone simulator.
4. **App:** XcodeGen, then `build-for-testing` with `CODE_SIGNING_ALLOWED=NO`, then unit and mock UI
   tests on the newest iPhone **and** iPad simulators (result bundles with screenshots are uploaded).
5. **Configurations:** `scripts/check-configurations.sh` (above).
6. **UI tests on the real API:** Homebrew PostgreSQL 17, Valkey and MinIO (`scripts/mac-services.sh`),
   the same stack, then `ProfessionalAppLive` on the newest iPhone and iPad simulators.

## App Store readiness

- Privacy manifest `App/Resources/PrivacyInfo.xcprivacy`: no tracking. It lists the data collected
  for app functionality (health, photos and videos, audio, names, e-mail, user and device ids, user
  content) and the required-reason APIs (UserDefaults, file timestamps, system boot time).
- Export compliance: `ITSAppUsesNonExemptEncryption = false`. The app uses only HTTPS and the
  system's cryptography (CryptoKit, Keychain), which is exempt.
- Icons: every size of the iOS set, in any, dark and tinted appearances. They are rendered from
  the vector logo by `node scripts/make-app-icons.mjs` (rerun it when the logo changes).
- Launch screen: `UILaunchScreen` with the brand background colour (no storyboard).
- Accessibility: XCUITest audits (`performAccessibilityAudit`: Dynamic Type, VoiceOver descriptions,
  hit regions) on every main screen, every text style at accessibility sizes, and screenshots at AX XXXL.
- Brand: only `Config/Brand.xcconfig`.

## The brand

The product name is one value: `BRAND_NAME` in `Config/Brand.xcconfig`. Xcode
writes it into Info.plist (`CFBundleDisplayName`, `AFBrandName`) and the app
reads it through `Core.BrandConfig`; target, scheme and module names are
neutral (`ProfessionalApp`). The deep-link scheme is `APP_URL_SCHEME` in the
same file.

## Deep links

`<scheme>://today`, `tab/<today|scan|mirror|voice|copilot>`, `session/<id>`,
`scan?session=<id>&mode=truedepth|photos`, `mirror?session=<id>&layer=muscles|vessels|nerves|points|before_after`,
`voice?session=<id>`, `emergency?session=<id>&incident=<id>`, `copilot?q=<text>`,
`uploads`, `settings`, `privacy`. Universal links are the website's own paths on
`ASSOCIATED_DOMAIN` (`/inicio`, `/agenda`, `/sessoes/<id>`, `/emergencia`,
`/emergencia/intercorrencias/<id>`, `/copilot`, `/voz`, `/espelho-ar`,
`/estudio-3d/<patient>?reconstrucao=<id>`, `/notificacoes`, `/conta/notificacoes`). Every overlay has its
URL; the current one is kept in scene storage and restored on relaunch (camera
and emergency screens never reopen by themselves).

## Scan package

`FaceScan` writes `.afscan` exactly per `docs/brief/contracts.md` §5 and
validates the written file before upload (ZIP methods, paths, manifest and
face.json fields, 1220 vertices, 52 blend shapes, depth size, intrinsics scaled
to depth, JPEG dimensions = upright image, ≤ 60 frames, ≤ 150 MB). Choices the
contract leaves open, documented in code and in the build report:

- Colour images are made upright; `cameraIntrinsics`, `cameraTransform` and the
  depth map are rotated with them, so any vertex reprojects correctly into the
  stored image (tested).
- `yawDeg` is positive when the nose points to camera +X (the subject turns to
  their own left); `pitchDeg` positive when the nose points up.
- Photos mode keeps ARKit fields when the device has TrueDepth (they are only
  omitted when unavailable), with `depth: null`.
- Upload content type: `application/vnd.afscan+zip`.

## Anatomy layer packs (asset slot)

The licensed anatomy textures are installed by the Founder (`/founder/face-packs`,
uploaded, verified and installed on the server). The renderer draws each layer as a
texture in ARKit's face UV layout on the tracked mesh with per-layer opacity.
A pack is a ZIP with `pack.json` (`layerId`, `version`, `uvLayout:
"arkit_face_v1"`, `texture`, `textureSHA256`, `licence`) and the texture; the
server lists packs at `GET /v1/anatomy/layer-packs` and `AnatomyPackStore`
downloads, verifies (SHA-256) and installs them under Application
Support/AnatomyPacks/<layerId>/. Until a pack is installed the layer shows
"Camada anatômica: em breve" — anatomy is never faked. A developer-only UV
diagnostic pattern (DEBUG builds, Settings → Desenvolvedor) verifies mapping.

## Face data (Apple rules, LGPD)

Face data is used only for the clinical features, never for advertising, and
never leaves the device without the professional's explicit "Enviar" with the
patient's consent recorded (the server checks consent too). Clinical drafts,
incident timelines and the upload journal are encrypted with AES-GCM using a
Keychain key on top of iOS file protection; speech recognition is forced
on-device. `App/Resources/PrivacyInfo.xcprivacy` declares the data and the
required-reason APIs.

## Nothing that costs money starts by itself

AI structuring (Voice Clinic), Copilot questions, 3D processing and sending
media are explicit taps; proposals from the AI run only after a permitted human
confirms them (`POST /v1/ai/proposals/{id}/confirm`).

## Adding code signing and the server values (when the Apple Developer account exists)

1. `Config/Signing.xcconfig`: set `DEVELOPMENT_TEAM` (Team ID) and `BUNDLE_ID_PREFIX`
   (reverse-DNS of the company). Register the App ID `<prefix>.app` with the Associated
   Domains and Push Notifications capabilities.
2. `Config/Base.xcconfig`: set `ASSOCIATED_DOMAIN` to the website's domain. `Config/TestServer.xcconfig`
   and `Config/Release.xcconfig`: set `API_BASE_URL` (`https:/$()/…`).
3. Website (apps/web): set `APPLE_TEAM_ID` and `IOS_BUNDLE_IDS=<prefix>.app` so
   `/.well-known/apple-app-site-association` is served.
4. API and worker: create an APNs auth key (.p8) in the developer account. Set `APNS_KEY_P8_BASE64`,
   `APNS_KEY_ID`, `APNS_TEAM_ID` and `APNS_TOPICS=<prefix>.app` as secrets (never in git). Push turns
   on by itself once they are present.
5. For distribution from CI, store an App Store Connect API key as repository secrets and add a
   release job: `xcodebuild archive` (TestServer or Release), then `xcodebuild -exportArchive` with
   `-allowProvisioningUpdates` and the API key flags, then upload. The simulator jobs keep
   `CODE_SIGNING_ALLOWED=NO`.

## Third-party components

See `THIRD_PARTY.md`.
