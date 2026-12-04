// swift-tools-version: 6.0
import PackageDescription

let package = Package(
    name: "Auth",
    defaultLocalization: "pt-BR",
    platforms: [.iOS(.v17), .macOS(.v14)],
    products: [
        .library(name: "Auth", targets: ["Auth"]),
    ],
    dependencies: [
        .package(path: "../Core"),
        .package(path: "../Networking"),
        .package(path: "../DesignSystem"),
    ],
    targets: [
        .target(
            name: "Auth",
            dependencies: ["Core", "Networking", "DesignSystem"],
            swiftSettings: [.enableUpcomingFeature("ExistentialAny")]
        ),
        .testTarget(
            name: "AuthTests",
            dependencies: ["Auth", "Core", "Networking", .product(name: "NetworkingMock", package: "Networking")],
            swiftSettings: [.enableUpcomingFeature("ExistentialAny")]
        ),
    ],
    swiftLanguageModes: [.v6]
)
