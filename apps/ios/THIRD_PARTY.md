# Third-party components (apps/ios)

Every component below allows commercial use. No third-party Swift packages,
models or datasets are used: the app depends only on Apple system frameworks
and on the local packages in `Packages/`.

## Fonts (bundled in `Packages/DesignSystem/Sources/DesignSystem/Resources/Fonts`)

| Asset | Files | Source | Licence |
|---|---|---|---|
| Cardo (titles) | Cardo-Regular.ttf, Cardo-Italic.ttf, Cardo-Bold.ttf | google/fonts (`ofl/cardo`) | SIL Open Font License 1.1 — `OFL-Cardo.txt` (© 2002-2011 David J. Perry) |
| Inter 4.1 (interface) | Inter-Regular/Medium/SemiBold/Bold.ttf | rsms/inter release v4.1 | SIL Open Font License 1.1 — `OFL-Inter.txt` (© 2016 The Inter Project Authors) |
| Inter Display 4.1 (numbers, KPIs) | InterDisplay-Medium/SemiBold/Bold.ttf | rsms/inter release v4.1 (`extras/ttf`) | SIL Open Font License 1.1 — `OFL-Inter.txt` |

The OFL allows embedding the fonts in commercial apps; the fonts are not sold on
their own and keep their names and licence texts.

## Icons (`Packages/DesignSystem/Sources/DesignSystem/Resources/Icons.xcassets`)

| Asset | Source | Licence |
|---|---|---|
| Phosphor Icons, Light weight (81 SVGs, `ph.*`) | phosphor-icons/core (`assets/light`) | MIT — `Phosphor-LICENSE.txt` (© 2023 Phosphor Icons) |

## Brand assets

| Asset | Source | Licence |
|---|---|---|
| Logo (`App/Resources/Assets.xcassets/Logo.imageset`), the app icons rendered from it (every size; any, dark and tinted), `LogoMark` path | `docs/design/brand/` | Owned by the company |

## Apple frameworks

SwiftUI, UIKit, ARKit, SceneKit, Metal, MetalKit, AVFoundation, Vision,
Speech, ReplayKit, CoreImage, ImageIO, Compression, CryptoKit, Security,
AuthenticationServices, BackgroundTasks, Network — Apple SDK licence.

## CI tooling (not shipped)

| Tool | Licence |
|---|---|
| XcodeGen (yonaskolb/XcodeGen) | MIT |
| xcbeautify (cpisciotta/xcbeautify) | MIT |
| maxim-lobanov/setup-xcode GitHub Action | MIT |
| actions/checkout, actions/upload-artifact, actions/setup-node | MIT |
| pnpm/action-setup | MIT |
| astral-sh/setup-uv | MIT (uv: MIT or Apache 2.0) |
| `swift` Docker image (Swift toolchain; also runs the contract tests) | Apache License 2.0 with Runtime Library Exception |
| PostgreSQL 17 (`postgres:17-bookworm` image on Linux, Homebrew `postgresql@17` on macOS) | PostgreSQL License |
| Valkey (`valkey/valkey:8.1-alpine` image, Homebrew `valkey`) | BSD 3-Clause |
| MinIO (`bitnamilegacy/minio` image, Homebrew `minio`): S3-compatible storage for the test stack only, never shipped or modified | GNU AGPL v3 |
| Playwright Chromium (renders the app icons from the SVG logo, `scripts/make-app-icons.mjs`; already a repository dev dependency) | Apache 2.0 (Playwright), BSD 3-Clause (Chromium) |
| Homebrew | BSD 2-Clause |

The contract and live UI tests also run this repository's own API, worker and face engine
(development mode, synthetic head model), and two local doubles for paid outside services
(`ContractTests/doubles/anthropic-double.mjs` and the APNs double in `packages/testing`). All of
them are in-house and none of them ships in the app.

## Implemented in-house (no third-party code)

ZIP writer/reader, DEFLATE encoder/decoder, CRC-32, SHA-256 (portable
fallback), HMAC-SHA1/TOTP (development mock and contract tests only), Base32, UUIDv7, the pt-BR
dictation parser, the blend-shape-to-muscle mapping, the URLSession API client, the background
multi-part uploader, the offline outbox, and the realtime client (WebSocket over `URLSessionWebSocketTask`,
or a minimal RFC 6455 client on Linux for the contract tests).

## Anatomy layer packs

None bundled. Licensed anatomy textures and meshes are uploaded by the Founder as layer packs
(see README). Each pack records its licence (id, attribution and whether commercial use
is allowed; `pack.json` → `licence`). Only packs whose licence allows commercial use may be
installed in production, and each one must be listed here when it is installed. The contract tests install a generated test pack (in-house, no
third-party content).
