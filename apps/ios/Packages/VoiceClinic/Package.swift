// swift-tools-version: 6.0
import PackageDescription

let package = Package(
    name: "VoiceClinic",
    defaultLocalization: "pt-BR",
    platforms: [.iOS(.v17), .macOS(.v14)],
    products: [
        .library(name: "VoiceClinic", targets: ["VoiceClinic"]),
    ],
    dependencies: [
        .package(path: "../Core"),
        .package(path: "../Networking"),
        .package(path: "../DesignSystem"),
    ],
    targets: [
        .target(
            name: "VoiceClinic",
            dependencies: ["Core", "Networking", "DesignSystem"],
            swiftSettings: [.enableUpcomingFeature("ExistentialAny")]
        ),
        .testTarget(
            name: "VoiceClinicTests",
            dependencies: ["VoiceClinic", "Core", "Networking", .product(name: "NetworkingMock", package: "Networking")],
            swiftSettings: [.enableUpcomingFeature("ExistentialAny")]
        ),
    ],
    swiftLanguageModes: [.v6]
)
