// swift-tools-version: 6.0
import PackageDescription

let package = Package(
    name: "ARMirror",
    defaultLocalization: "pt-BR",
    platforms: [.iOS(.v17), .macOS(.v14)],
    products: [
        .library(name: "ARMirror", targets: ["ARMirror"]),
    ],
    dependencies: [
        .package(path: "../Core"),
        .package(path: "../Networking"),
        .package(path: "../DesignSystem"),
    ],
    targets: [
        .target(
            name: "ARMirror",
            dependencies: ["Core", "Networking", "DesignSystem"],
            swiftSettings: [.enableUpcomingFeature("ExistentialAny")]
        ),
        .testTarget(
            name: "ARMirrorTests",
            dependencies: ["ARMirror", "Core", "Networking", .product(name: "NetworkingMock", package: "Networking")],
            swiftSettings: [.enableUpcomingFeature("ExistentialAny")]
        ),
    ],
    swiftLanguageModes: [.v6]
)
