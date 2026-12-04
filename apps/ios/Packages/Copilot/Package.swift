// swift-tools-version: 6.0
import PackageDescription

let package = Package(
    name: "Copilot",
    defaultLocalization: "pt-BR",
    platforms: [.iOS(.v17), .macOS(.v14)],
    products: [
        .library(name: "Copilot", targets: ["Copilot"]),
    ],
    dependencies: [
        .package(path: "../Core"),
        .package(path: "../Networking"),
        .package(path: "../DesignSystem"),
        .package(path: "../VoiceClinic"),
    ],
    targets: [
        .target(
            name: "Copilot",
            dependencies: ["Core", "Networking", "DesignSystem", "VoiceClinic"],
            swiftSettings: [.enableUpcomingFeature("ExistentialAny")]
        ),
        .testTarget(
            name: "CopilotTests",
            dependencies: ["Copilot", "Core", "Networking", "VoiceClinic", .product(name: "NetworkingMock", package: "Networking")],
            swiftSettings: [.enableUpcomingFeature("ExistentialAny")]
        ),
    ],
    swiftLanguageModes: [.v6]
)
