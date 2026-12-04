// swift-tools-version: 6.0
import PackageDescription

// The app's real client against the real stack (apps/ios/ContractTests/stack/start.sh), on Linux in
// CI (.github/workflows/ios.yml, job "Contract tests") and on a Mac. Every test talks to the running
// API: the URLSession client, the Keychain-backed session (in memory here), the upload service, the
// outbox, the realtime client and the feature models that sit on them.
let package = Package(
    name: "ContractTests",
    defaultLocalization: "pt-BR",
    platforms: [.iOS(.v17), .macOS(.v14)],
    dependencies: [
        .package(path: "../Packages/Core"),
        .package(path: "../Packages/Networking"),
        .package(path: "../Packages/Auth"),
        .package(path: "../Packages/FaceScan"),
        .package(path: "../Packages/Copilot"),
        .package(path: "../Packages/ARMirror"),
        .package(path: "../Packages/VoiceClinic"),
        .package(path: "../Packages/EmergencyAssist"),
    ],
    targets: [
        .testTarget(
            name: "LiveAPITests",
            dependencies: [
                .product(name: "Core", package: "Core"),
                .product(name: "Networking", package: "Networking"),
                .product(name: "Auth", package: "Auth"),
                .product(name: "FaceScan", package: "FaceScan"),
                .product(name: "Copilot", package: "Copilot"),
                .product(name: "ARMirror", package: "ARMirror"),
                .product(name: "VoiceClinic", package: "VoiceClinic"),
                .product(name: "EmergencyAssist", package: "EmergencyAssist"),
            ],
            swiftSettings: [.enableUpcomingFeature("ExistentialAny")]
        ),
    ],
    swiftLanguageModes: [.v6]
)
