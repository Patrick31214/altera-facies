import Foundation
import Core

public struct ScanPackageMetadata: Sendable, Equatable {
    public var createdAt: Date
    public var appVersion: String
    public var deviceModel: String
    public var osVersion: String
    public var mode: ScanMode
    public var subjectRef: String
    public var expressionCheck: ScanManifest.ExpressionCheck?

    public init(createdAt: Date, appVersion: String, deviceModel: String, osVersion: String, mode: ScanMode,
                subjectRef: String, expressionCheck: ScanManifest.ExpressionCheck?) {
        self.createdAt = createdAt
        self.appVersion = appVersion
        self.deviceModel = deviceModel
        self.osVersion = osVersion
        self.mode = mode
        self.subjectRef = subjectRef
        self.expressionCheck = expressionCheck
    }
}

public struct ScanPackageSummary: Sendable, Equatable {
    public var url: URL
    public var byteSize: Int64
    public var frameCount: Int
    public var mode: ScanMode
}

/// Writes `.afscan` packages exactly per contracts.md §5: a ZIP with
/// `manifest.json` and `frames/NNNN_{color.jpg|depth.bin|face.json}`; images
/// stored, JSON and depth deflated; at most 60 frames and 150 MB.
public struct ScanPackageWriter: Sendable {
    public init() {}

    public func write(frames: [CapturedFrame], metadata: ScanPackageMetadata, to url: URL) throws -> ScanPackageSummary {
        let manifest = makeManifest(frames: frames, metadata: metadata)
        let issues = ScanPackageValidator.validate(manifest: manifest, frames: frames)
        if let blocking = issues.first { throw ScanPackageValidator.Failure.invalid(blocking) }

        if FileManager.default.fileExists(atPath: url.path) { try FileManager.default.removeItem(at: url) }
        let encoder = JSONCoding.makeEncoder(sortedKeys: true)
        let zip = try ZipWriter(url: url, modificationDate: metadata.createdAt)
        do {
            try zip.add(name: "manifest.json", data: try encoder.encode(manifest), method: .deflated)
            for (i, frame) in frames.enumerated() {
                let entry = manifest.frames[i]
                try zip.add(name: entry.color, data: frame.color.data, method: .stored)
                if let depthPath = entry.depth, let depth = frame.depth {
                    try zip.add(name: depthPath, data: depth.littleEndianData(), method: .deflated)
                }
                try zip.add(name: entry.face, data: try encoder.encode(frame.face), method: .deflated)
                if Int64(zip.bytesWritten) > ScanPackageFormat.maxBytes {
                    throw ScanPackageValidator.Failure.invalid(.tooLarge(Int64(zip.bytesWritten)))
                }
            }
            try zip.finish()
        } catch {
            try? FileManager.default.removeItem(at: url)
            throw error
        }
        let size = ((try FileManager.default.attributesOfItem(atPath: url.path))[.size] as? NSNumber)?.int64Value ?? 0
        guard size <= ScanPackageFormat.maxBytes else {
            try? FileManager.default.removeItem(at: url)
            throw ScanPackageValidator.Failure.invalid(.tooLarge(size))
        }
        return ScanPackageSummary(url: url, byteSize: size, frameCount: frames.count, mode: metadata.mode)
    }

    func makeManifest(frames: [CapturedFrame], metadata: ScanPackageMetadata) -> ScanManifest {
        ScanManifest(
            format: ScanPackageFormat.format,
            version: ScanPackageFormat.version,
            createdAt: metadata.createdAt,
            app: .init(version: metadata.appVersion),
            device: .init(model: metadata.deviceModel, os: metadata.osVersion),
            mode: metadata.mode,
            subjectRef: metadata.subjectRef,
            expressionCheck: metadata.expressionCheck,
            frames: frames.enumerated().map { i, f in
                ScanManifest.Frame(index: i, timestamp: (f.timestamp * 1000).rounded() / 1000, yawDeg: f.yawDeg, pitchDeg: f.pitchDeg,
                                   color: ScanPackageFormat.colorPath(i, ext: f.color.format.rawValue),
                                   depth: metadata.mode == .truedepth ? ScanPackageFormat.depthPath(i) : nil,
                                   face: ScanPackageFormat.facePath(i))
            })
    }
}
