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
| Logo (`App/Resources/Assets.xcassets/Logo.imageset`), app icon rendered from it, `LogoMark` path | `docs/design/brand/` | Owned by the company |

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
| actions/checkout, actions/upload-artifact | MIT |
| `swift` Docker image (Swift toolchain) | Apache License 2.0 with Runtime Library Exception |

## Implemented in-house (no third-party code)

ZIP writer/reader, DEFLATE encoder/decoder, CRC-32, SHA-256 (portable
fallback), HMAC-SHA1/TOTP (development mock only), Base32, UUIDv7, the pt-BR
dictation parser and the blend-shape-to-muscle mapping.

## Anatomy layer packs

None bundled. Licensed anatomy textures/meshes will be delivered as layer packs
(see README) and listed here with their licence when installed.
