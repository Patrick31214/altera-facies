import Foundation
import Core
import Networking

/// The asset slot for licensed anatomy layer packs.
///
/// A pack is a ZIP with:
/// - `pack.json` — `{"layerId", "version", "uvLayout": "arkit_face_v1", "texture": "texture.png", "textureSHA256", "licence"}`
/// - the texture (PNG or KTX2), RGBA, in the UV layout of ARKit's face mesh
///   (`ARFaceGeometry.textureCoordinates`), so it maps onto any tracked face.
///
/// Installed packs live in Application Support/AnatomyPacks/<layerId>/. Until
/// a pack is installed its layer shows "Camada anatômica: em breve".
public struct AnatomyPackManifest: Codable, Sendable, Equatable {
    public var layerId: AnatomyLayerID
    public var version: String
    public var uvLayout: String
    public var texture: String
    public var textureSHA256: String
    public var licence: String

    public static let supportedUVLayout = "arkit_face_v1"
}

public struct InstalledPack: Sendable, Equatable {
    public var manifest: AnatomyPackManifest
    public var textureURL: URL
}

public actor AnatomyPackStore {
    public enum Failure: Error, Equatable {
        case notDownloadable
        case invalidPack(String)
    }

    public let directory: URL
    private let api: any APIClient
    private var verified: [AnatomyLayerID: InstalledPack] = [:]
    private var scanned = false

    public init(directory: URL, api: any APIClient) {
        self.directory = directory
        self.api = api
    }

    public static func defaultDirectory() throws -> URL {
        let base = try FileManager.default.url(for: .applicationSupportDirectory, in: .userDomainMask, appropriateFor: nil, create: true)
        return base.appendingPathComponent("AnatomyPacks", isDirectory: true)
    }

    /// Installed and verified packs.
    public func installed() -> [AnatomyLayerID: InstalledPack] {
        if !scanned { rescan() }
        return verified
    }

    public func rescan() {
        scanned = true
        verified = [:]
        for layer in AnatomyLayerID.allCases {
            if let pack = try? verify(directory.appendingPathComponent(layer.rawValue, isDirectory: true), expected: layer) {
                verified[layer] = pack
            }
        }
    }

    private func verify(_ folder: URL, expected: AnatomyLayerID) throws -> InstalledPack {
        let manifestURL = folder.appendingPathComponent("pack.json")
        let manifest = try JSONCoding.makeDecoder().decode(AnatomyPackManifest.self, from: Data(contentsOf: manifestURL))
        guard manifest.layerId == expected else { throw Failure.invalidPack("layer id") }
        guard manifest.uvLayout == AnatomyPackManifest.supportedUVLayout else { throw Failure.invalidPack("uv layout") }
        guard !manifest.texture.contains("/"), !manifest.texture.contains("..") else { throw Failure.invalidPack("texture path") }
        let texture = folder.appendingPathComponent(manifest.texture)
        guard try SHA256Hasher.hex(fileAt: texture) == manifest.textureSHA256.lowercased() else { throw Failure.invalidPack("checksum") }
        return InstalledPack(manifest: manifest, textureURL: texture)
    }

    /// Downloads, verifies and installs a pack the server offers. Explicit
    /// user action only (downloads can be large).
    public func install(_ info: LayerPackInfo) async throws -> InstalledPack {
        guard let url = info.downloadURL else { throw Failure.notDownloadable }
        let tmp = FileManager.default.temporaryDirectory.appendingPathComponent("pack-\(UUID().uuidString).zip")
        defer { try? FileManager.default.removeItem(at: tmp) }
        _ = try await api.download(DownloadRequest(url: url, expectedSHA256: info.sha256, destination: tmp))
        let zip = try ZipReader(url: tmp)
        let manifest = try JSONCoding.makeDecoder().decode(AnatomyPackManifest.self, from: zip.read("pack.json"))
        guard manifest.layerId == info.layerId else { throw Failure.invalidPack("layer id") }
        guard !manifest.texture.contains("/"), !manifest.texture.contains("..") else { throw Failure.invalidPack("texture path") }
        let staging = directory.appendingPathComponent(".staging-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: staging, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: staging) }
        try zip.read("pack.json").write(to: staging.appendingPathComponent("pack.json"))
        try zip.read(manifest.texture).write(to: staging.appendingPathComponent(manifest.texture))
        let pack = try verify(staging, expected: info.layerId)
        let final = directory.appendingPathComponent(info.layerId.rawValue, isDirectory: true)
        if FileManager.default.fileExists(atPath: final.path) {
            _ = try FileManager.default.replaceItemAt(final, withItemAt: staging)
        } else {
            try FileManager.default.moveItem(at: staging, to: final)
        }
        let installed = InstalledPack(manifest: pack.manifest, textureURL: final.appendingPathComponent(manifest.texture))
        verified[info.layerId] = installed
        return installed
    }
}
