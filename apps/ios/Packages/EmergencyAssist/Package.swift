// swift-tools-version: 6.0
import PackageDescription

let package = Package(
    name: "EmergencyAssist",
    defaultLocalization: "pt-BR",
    platforms: [.iOS(.v17), .macOS(.v14)],
    products: [
        .library(name: "EmergencyAssist", targets: ["EmergencyAssist"]),
    ],
    dependencies: [
        .package(path: "../Core"),
        .package(path: "../Networking"),
        .package(path: "../DesignSystem"),
    ],
    targets: [
        .target(
            name: "EmergencyAssist",
            dependencies: ["Core", "Networking", "DesignSystem"],
            swiftSettings: [.enableUpcomingFeature("ExistentialAny")]
        ),
        .testTarget(
            name: "EmergencyAssistTests",
            dependencies: ["EmergencyAssist", "Core", "Networking", .product(name: "NetworkingMock", package: "Networking")],
            swiftSettings: [.enableUpcomingFeature("ExistentialAny")]
        ),
    ],
    swiftLanguageModes: [.v6]
)
