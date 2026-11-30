# iPhone & iPad professional app (build 5A)

Native Swift 6 / SwiftUI app for iOS 17+ on iPhone and iPad: 3D face scan
(TrueDepth and standardised photos), AR Live Muscle Mirror, Voice Clinic,
Emergency Assist and Copilot, with forced 2FA sign-in. It talks to the server
only through the `APIClient` protocol; this build ships the complete
development mock of that API (the real URLSession client is build 5B), and the
app labels it as a *demonstration environment* while it is active.

## Layout

```
apps/ios/
├── project.yml            XcodeGen spec (the .xcodeproj is generated, never committed)
├── Config/                xcconfigs: Brand (the ONE product-name value), Signing, Base, Debug, Release
├── App/                   app target: Sources (shell, routing, hosts), Resources (assets, icon, privacy manifest, InfoPlist.strings), Info.plist
├── AppTests/              app unit tests (routing, deep links, restoration, greeting, sign-out)
├── AppUITests/            UI tests on the Simulator (sign-in + 2FA, today, scan, emergency, voice, Copilot, Dynamic Type, accessibility audit)
├── Packages/              one Swift package per module (Swift 6 language mode)
│   ├── Core               models, permissions, pt-BR/en/es message catalog, formatting, logging, deep links,
│   │                      UUIDv7, encrypted local storage, SHA-256, ZIP + DEFLATE, the pt-BR dictation parser
│   ├── DesignSystem       Nacre tokens, Cardo/Inter fonts, Phosphor icons, components (light clinic / dark theatre / emergency)
│   ├── Networking         APIClient protocol, endpoints (contracts.md §3), error envelope, request builder,
│   │                      multi-part uploads with resume, offline outbox, connectivity, the complete mock API
│   ├── Auth               Keychain, device id, rotating refresh tokens, TOTP / passkey / recovery-code 2FA, enrolment, screens
│   ├── FaceScan           screen 6: guidance engine, ARKit + Vision capture, quality checks, `.afscan` writer and validator
│   ├── ARMirror           screen 7: blend-shape → muscle mapping, expression guide, Metal layer renderer, layer-pack slot, recording
│   ├── VoiceClinic        screen 8: on-device pt-BR speech, structured draft, AI proposal → human confirmation
│   ├── EmergencyAssist    screen 9: incident timeline (offline, encrypted, synced), hyaluronidase stock, referral call
│   └── Copilot            screen 13: chat, voice input, answer cards, proposals that need confirmation
└── scripts/               CI helpers (simulator picker, package test runners)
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

Development sign-in (mock API only): `marina@aurora.dev` / `Aurora#2026`, then
the TOTP for secret `JBSWY3DPEHPK3PXP` (add it to any authenticator app) or a
recovery code from `Packages/Networking/Sources/Networking/Mock/DevelopmentSeed.swift`.
`recepcao@aurora.dev` / `Recepcao#2026` shows the mandatory 2FA enrolment and a
reception profile without clinical permissions.

## How CI builds it

`.github/workflows/ios.yml` runs on changes under `apps/ios/**`:

1. **Logic tests (Linux)** — `swift:6.2-noble` container, `scripts/test-linux.sh` runs every package's tests.
2. **Packages (iOS Simulator)** — `macos-latest` with the newest stable Xcode (`maxim-lobanov/setup-xcode`,
   `latest-stable`); `scripts/test-packages.sh` builds and tests each package with `xcodebuild` on the newest
   iPhone simulator (picked by `scripts/select-simulator.py`, so new Xcode versions need no edits).
3. **App** — installs XcodeGen, runs `xcodegen generate`, `xcodebuild build-for-testing` with
   `CODE_SIGNING_ALLOWED=NO`, then `test-without-building` for unit and UI tests on the newest iPhone **and**
   iPad simulators. Result bundles (with UI-test screenshots of the main screens) are uploaded as artifacts.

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
`uploads`, `settings`, `privacy`. Universal links use the same paths under
`https://<host>/app/…` once the associated domain exists. Every overlay has its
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

The licensed anatomy textures arrive later. The renderer draws each layer as a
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

## Adding code signing (when the Apple Developer account exists)

1. In `Config/Signing.xcconfig` set `DEVELOPMENT_TEAM` (Team ID) and
   `BUNDLE_ID_PREFIX` (reverse-DNS of the company); register the App ID with the
   capabilities: Associated Domains (`webcredentials:<domain>` for passkeys,
   `applinks:<domain>` for universal links) and Background Modes (processing).
2. Add an entitlements file (`App/ProfessionalApp.entitlements`) with those
   associated domains and set `CODE_SIGN_ENTITLEMENTS` in `project.yml`.
3. For CI distribution, store an App Store Connect API key as repository
   secrets and add a release job: `xcodebuild archive` (Release) +
   `xcodebuild -exportArchive` with `-allowProvisioningUpdates` and the API key
   flags (`-authenticationKeyPath`, `-authenticationKeyID`,
   `-authenticationKeyIssuerID`), then upload with `xcrun altool` / Transporter.
   The simulator jobs keep `CODE_SIGNING_ALLOWED=NO`.

## Third-party components

See `THIRD_PARTY.md`.
