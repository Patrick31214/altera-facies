// swift-tools-version: 6.0
import PackageDescription

let package = Package(
    name: "Networking",
    defaultLocalization: "pt-BR",
    platforms: [.iOS(.v17), .macOS(.v14)],
    products: [
        .library(name: "Networking", targets: ["Networking"]),
        // The development API (mock server and seed): Debug builds, previews and tests only.
        .library(name: "NetworkingMock", targets: ["NetworkingMock"]),
    ],
    dependencies: [
        .package(path: "../Core"),
    ],
    targets: [
        .target(
            name: "Networking",
            dependencies: ["Core"],
            swiftSettings: [.enableUpcomingFeature("ExistentialAny")]
        ),
        .target(
            name: "NetworkingMock",
            dependencies: ["Networking", "Core"],
            swiftSettings: [.enableUpcomingFeature("ExistentialAny")]
        ),
        .testTarget(
            name: "NetworkingTests",
            dependencies: ["Networking", "NetworkingMock", "Core"],
            swiftSettings: [.enableUpcomingFeature("ExistentialAny")]
        ),
    ],
    swiftLanguageModes: [.v6]
)
