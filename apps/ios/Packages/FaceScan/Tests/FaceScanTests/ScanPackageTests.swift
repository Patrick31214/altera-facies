import XCTest
@testable import FaceScan
import Core

/// Builds contract-shaped frames without a camera.
enum Fixtures {
    /// A minimal valid baseline JPEG of the given size (SOI, SOF0, EOI) — enough
    /// for the package checks, which read the SOF dimensions.
    static func jpeg(width: Int, height: Int, seed: UInt8 = 0) -> Data {
        var d = Data([0xFF, 0xD8, 0xFF, 0xE0, 0x00, 0x10, 0x4A, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00])
        d += Data([0xFF, 0xC0, 0x00, 0x11, 0x08, UInt8(height >> 8), UInt8(height & 0xFF), UInt8(width >> 8), UInt8(width & 0xFF), 0x03,
                   0x01, 0x22, 0x00, 0x02, 0x11, 0x01, 0x03, 0x11, 0x01])
        d += Data((0..<2048).map { UInt8(truncatingIfNeeded: $0 &* 7 &+ Int(seed)) })
        d += Data([0xFF, 0xD9])
        return d
    }

    static let colorK = Intrinsics(fx: 1590, fy: 1590, cx: 720, cy: 960)

    static func blendShapes(_ max: Float = 0.05) -> [String: Float] {
        Dictionary(uniqueKeysWithValues: ScanPackageFormat.blendShapeNames.enumerated().map { ($1, Float($0 % 5) / 4 * max) })
    }

    static func trueDepthFrame(_ i: Int, yaw: Float, blend: Float = 0.05) -> CapturedFrame {
        let (w, h, dw, dh) = (1440, 1920, 480, 640)
        let depth = DepthMap(width: dw, height: dh, values: (0..<(dw * dh)).map { $0 % 97 == 0 ? .nan : 0.3 + Float($0 % 640) / 64_000 })
        let vertices = (0..<1220).map { v in [Float(v % 40) / 400 - 0.05, Float(v / 40) / 300 - 0.05, 0.02 + Float(v % 7) / 1000] }
        let face = FaceFrameMetadata(imageWidth: w, imageHeight: h, cameraIntrinsics: colorK.rowMajor,
                                     cameraTransform: Matrix4.identity.m, faceTransform: Matrix4.identity.m,
                                     faceVertices: vertices, blendShapes: blendShapes(blend), depthWidth: dw, depthHeight: dh,
                                     depthIntrinsics: colorK.scaled(from: (w, h), to: (dw, dh)).rowMajor,
                                     lightEstimate: .init(ambientIntensity: 1000, ambientColorTemperature: 6500))
        return CapturedFrame(timestamp: 12.345 + Double(i) * 0.4, yawDeg: yaw, pitchDeg: 2, color: EncodedImage(data: jpeg(width: w, height: h, seed: UInt8(i)), format: .jpeg, width: w, height: h),
                             depth: depth, face: face, quality: FrameQuality(sharpness: 120, exposure: 0.5, depthCoverage: 0.9))
    }

    static func photoFrame(_ i: Int, yaw: Float) -> CapturedFrame {
        let (w, h) = (3024, 4032)
        let face = FaceFrameMetadata(imageWidth: w, imageHeight: h,
                                     cameraIntrinsics: Intrinsics.fromEXIF(focalLength35mm: 26, width: w, height: h)!.rowMajor,
                                     cameraTransform: nil, faceTransform: nil, faceVertices: nil, blendShapes: nil,
                                     depthWidth: nil, depthHeight: nil, depthIntrinsics: nil, lightEstimate: nil)
        return CapturedFrame(timestamp: Double(i), yawDeg: yaw, pitchDeg: 0, color: EncodedImage(data: jpeg(width: w, height: h), format: .jpeg, width: w, height: h),
                             depth: nil, face: face)
    }

    static func metadata(_ mode: ScanMode, neutral: Bool = true) -> ScanPackageMetadata {
        ScanPackageMetadata(createdAt: Date(timeIntervalSince1970: 1_795_975_331), appVersion: "1.0.0 (1)", deviceModel: "iPhone16,1", osVersion: "18.1",
                            mode: mode, subjectRef: "subj_9e3779b1",
                            expressionCheck: mode == .truedepth ? .init(neutral: neutral, maxBlendShape: 0.05) : nil)
    }

    static func tempURL(_ name: String = "scan") -> URL {
        FileManager.default.temporaryDirectory.appendingPathComponent("\(name)-\(UUID().uuidString).afscan")
    }
}

final class ZipTests: XCTestCase {
    func testCRC32KnownValue() {
        XCTAssertEqual(CRC32.checksum(Data("The quick brown fox jumps over the lazy dog".utf8)), 0x414FA339)
        XCTAssertEqual(CRC32.checksum(Data()), 0)
    }

    func testDeflateRoundTripsThroughIndependentInflate() throws {
        let samples: [Data] = [
            Data(),
            Data("a".utf8),
            Data(String(repeating: "manifest frames depth ", count: 3000).utf8),
            Data((0..<200_000).map { UInt8(truncatingIfNeeded: $0 * 31 ^ ($0 >> 7)) }),
            DepthMap(width: 64, height: 48, values: (0..<3072).map { $0 % 13 == 0 ? .nan : Float($0) / 3000 }).littleEndianData(),
        ]
        for s in samples {
            let compressed = Deflate.compress(s)
            XCTAssertEqual(try Inflate.decompress(compressed), s)
            XCTAssertEqual(try Inflate.decompress(PortableDeflate.compress(s)), s)
        }
        let repetitive = samples[2]
        XCTAssertLessThan(Deflate.compress(repetitive).count, repetitive.count / 10)
    }

    func testInflateRejectsGarbage() {
        XCTAssertThrowsError(try Inflate.decompress(Data([0x07, 0xFF, 0xFF])))
        XCTAssertThrowsError(try Inflate.decompress(Data()))
    }

    func testZipWriterReaderRoundTrip() throws {
        let url = Fixtures.tempURL("zip")
        defer { try? FileManager.default.removeItem(at: url) }
        let zip = try ZipWriter(url: url)
        try zip.add(name: "a.json", data: Data(#"{"x":1}"#.utf8), method: .deflated)
        try zip.add(name: "frames/0000_color.jpg", data: Fixtures.jpeg(width: 4, height: 3), method: .stored)
        XCTAssertThrowsError(try zip.add(name: "../evil", data: Data(), method: .stored))
        XCTAssertThrowsError(try zip.add(name: "a.json", data: Data(), method: .stored))
        try zip.finish()
        let reader = try ZipReader(url: url)
        XCTAssertEqual(reader.entries.map(\.name), ["a.json", "frames/0000_color.jpg"])
        XCTAssertEqual(reader.entries.map(\.method), [8, 0])
        XCTAssertEqual(reader.entries.map(\.flags), [0x0800, 0x0800])
        XCTAssertEqual(try reader.read("a.json"), Data(#"{"x":1}"#.utf8))
        XCTAssertEqual(try reader.read("frames/0000_color.jpg"), Fixtures.jpeg(width: 4, height: 3))
    }

    func testCorruptionIsDetected() throws {
        let url = Fixtures.tempURL("zip")
        defer { try? FileManager.default.removeItem(at: url) }
        let zip = try ZipWriter(url: url)
        try zip.add(name: "x.bin", data: Data(repeating: 7, count: 100), method: .stored)
        try zip.finish()
        var bytes = try Data(contentsOf: url)
        bytes[40] ^= 0xFF
        XCTAssertThrowsError(try ZipReader(data: bytes).read("x.bin")) {
            XCTAssertEqual($0 as? ZipReader.Failure, .crcMismatch("x.bin"))
        }
    }
}

final class ScanPackageWriterTests: XCTestCase {
    func testTrueDepthPackageMatchesContract() throws {
        let frames = (0..<19).map { Fixtures.trueDepthFrame($0, yaw: -45 + Float($0) * 5) }
        let url = Fixtures.tempURL()
        defer { try? FileManager.default.removeItem(at: url) }
        let summary = try ScanPackageWriter().write(frames: frames, metadata: Fixtures.metadata(.truedepth), to: url)
        XCTAssertEqual(summary.frameCount, 19)
        XCTAssertLessThanOrEqual(summary.byteSize, ScanPackageFormat.maxBytes)
        XCTAssertEqual(ScanPackageValidator.validate(fileAt: url), [])

        let zip = try ZipReader(url: url)
        XCTAssertEqual(zip.entries.first?.name, "manifest.json")
        XCTAssertEqual(zip.entry("frames/0000_color.jpg")?.method, 0, "images are stored uncompressed")
        XCTAssertEqual(zip.entry("frames/0000_depth.bin")?.method, 8, "depth is deflated")
        XCTAssertEqual(zip.entry("frames/0000_face.json")?.method, 8, "JSON is deflated")
        XCTAssertEqual(zip.entry("frames/0018_depth.bin")?.uncompressedSize, 480 * 640 * 4)

        // manifest.json, key by key.
        let manifest = try JSONSerialization.jsonObject(with: try zip.read("manifest.json")) as! [String: Any]
        XCTAssertEqual(manifest["format"] as? String, "afscan")
        XCTAssertEqual(manifest["version"] as? Int, 1)
        XCTAssertEqual(manifest["createdAt"] as? String, "2026-11-29T18:02:11Z")
        XCTAssertEqual((manifest["app"] as? [String: Any])?["version"] as? String, "1.0.0 (1)")
        XCTAssertEqual((manifest["device"] as? [String: Any])?["model"] as? String, "iPhone16,1")
        XCTAssertEqual((manifest["device"] as? [String: Any])?["os"] as? String, "18.1")
        XCTAssertEqual(manifest["mode"] as? String, "truedepth")
        XCTAssertEqual(manifest["subjectRef"] as? String, "subj_9e3779b1")
        let expression = manifest["expressionCheck"] as? [String: Any]
        XCTAssertEqual(expression?["neutral"] as? Bool, true)
        XCTAssertNotNil(expression?["maxBlendShape"] as? Double)
        let frame0 = (manifest["frames"] as! [[String: Any]])[0]
        XCTAssertEqual(Set(frame0.keys), ["index", "timestamp", "yawDeg", "pitchDeg", "color", "depth", "face"])
        XCTAssertEqual(frame0["color"] as? String, "frames/0000_color.jpg")
        XCTAssertEqual(frame0["depth"] as? String, "frames/0000_depth.bin")
        XCTAssertEqual(frame0["face"] as? String, "frames/0000_face.json")
        XCTAssertEqual(frame0["timestamp"] as? Double ?? 0, 12.345, accuracy: 1e-9)

        // face.json, key by key.
        let face = try JSONSerialization.jsonObject(with: try zip.read("frames/0000_face.json")) as! [String: Any]
        XCTAssertEqual(Set(face.keys), ["imageWidth", "imageHeight", "cameraIntrinsics", "cameraTransform", "faceTransform", "faceVertices",
                                        "blendShapes", "depthWidth", "depthHeight", "depthIntrinsics", "lightEstimate"])
        XCTAssertEqual((face["cameraIntrinsics"] as? [Double])?.count, 9)
        XCTAssertEqual((face["cameraTransform"] as? [Double])?.count, 16)
        XCTAssertEqual((face["faceVertices"] as? [[Double]])?.count, 1220)
        XCTAssertEqual((face["blendShapes"] as? [String: Double])?.count, 52)
        XCTAssertEqual(face["depthWidth"] as? Int, 480)
        let k = face["depthIntrinsics"] as! [Double]
        XCTAssertEqual(k[0], 1590.0 / 3, accuracy: 0.01)
        XCTAssertEqual(Set((face["lightEstimate"] as! [String: Any]).keys), ["ambientIntensity", "ambientColorTemperature"])

        // depth.bin: little-endian float32 metres with NaN holes.
        let depth = DepthMap.fromLittleEndian(try zip.read("frames/0000_depth.bin"), width: 480, height: 640)!
        XCTAssertTrue(depth.values[0].isNaN)
        XCTAssertEqual(depth.values[1], 0.3 + 1 / 64_000, accuracy: 1e-7)
    }

    func testPhotosPackageHasNullDepthAndNoARKitFields() throws {
        let frames = [Fixtures.photoFrame(0, yaw: 0), Fixtures.photoFrame(1, yaw: -44), Fixtures.photoFrame(2, yaw: 46)]
        let url = Fixtures.tempURL()
        defer { try? FileManager.default.removeItem(at: url) }
        _ = try ScanPackageWriter().write(frames: frames, metadata: Fixtures.metadata(.photos), to: url)
        XCTAssertEqual(ScanPackageValidator.validate(fileAt: url), [])
        let zip = try ZipReader(url: url)
        let raw = String(decoding: try zip.read("manifest.json"), as: UTF8.self)
        XCTAssertTrue(raw.contains(#""depth":null"#), "depth must be an explicit null")
        XCTAssertFalse(raw.contains("expressionCheck"))
        XCTAssertNil(zip.entry("frames/0000_depth.bin"))
        let face = try JSONSerialization.jsonObject(with: try zip.read("frames/0001_face.json")) as! [String: Any]
        XCTAssertEqual(Set(face.keys), ["imageWidth", "imageHeight", "cameraIntrinsics"])
    }

    func testWriterRejectsContractViolations() {
        let url = Fixtures.tempURL()
        // Too many frames.
        XCTAssertThrowsError(try ScanPackageWriter().write(frames: (0..<61).map { Fixtures.trueDepthFrame($0, yaw: 0) }, metadata: Fixtures.metadata(.truedepth), to: url))
        // Photos mode allows at most 3 frames.
        XCTAssertThrowsError(try ScanPackageWriter().write(frames: (0..<4).map { Fixtures.photoFrame($0, yaw: 0) }, metadata: Fixtures.metadata(.photos), to: url))
        // A name is not an opaque subject reference.
        var named = Fixtures.metadata(.photos)
        named.subjectRef = "Helena Duarte"
        XCTAssertThrowsError(try ScanPackageWriter().write(frames: [Fixtures.photoFrame(0, yaw: 0)], metadata: named, to: url)) {
            XCTAssertEqual($0 as? ScanPackageValidator.Failure, .invalid(.subjectRef))
        }
        // Missing blend shapes in truedepth mode.
        var broken = Fixtures.trueDepthFrame(0, yaw: 0)
        broken.face.blendShapes?.removeValue(forKey: "tongueOut")
        XCTAssertThrowsError(try ScanPackageWriter().write(frames: [broken], metadata: Fixtures.metadata(.truedepth), to: url))
        // Image not upright as declared.
        var rotated = Fixtures.trueDepthFrame(0, yaw: 0)
        rotated.color = EncodedImage(data: Fixtures.jpeg(width: 1920, height: 1440), format: .jpeg, width: 1920, height: 1440)
        XCTAssertThrowsError(try ScanPackageWriter().write(frames: [rotated], metadata: Fixtures.metadata(.truedepth), to: url))
        XCTAssertFalse(FileManager.default.fileExists(atPath: url.path))
    }

    func testValidatorFlagsTamperedPackage() throws {
        let url = Fixtures.tempURL()
        defer { try? FileManager.default.removeItem(at: url) }
        // Write a package by hand with a deflated image and a stray file.
        let zip = try ZipWriter(url: url)
        let writer = ScanPackageWriter()
        let frame = Fixtures.photoFrame(0, yaw: 0)
        let manifest = writer.makeManifest(frames: [frame], metadata: Fixtures.metadata(.photos))
        try zip.add(name: "manifest.json", data: try JSONCoding.makeEncoder().encode(manifest), method: .deflated)
        try zip.add(name: "frames/0000_color.jpg", data: frame.color.data, method: .deflated)
        try zip.add(name: "frames/0000_face.json", data: try JSONCoding.makeEncoder().encode(frame.face), method: .deflated)
        try zip.add(name: "notes.txt", data: Data("x".utf8), method: .stored)
        try zip.finish()
        let issues = ScanPackageValidator.validate(fileAt: url)
        XCTAssertTrue(issues.contains(.wrongMethod("frames/0000_color.jpg", expected: 0)))
        XCTAssertTrue(issues.contains(.path("notes.txt")))
    }

    func testJPEGDimensionParsing() {
        XCTAssertTrue(ScanPackageValidator.jpegDimensions(Fixtures.jpeg(width: 1440, height: 1920))! == (1440, 1920))
        XCTAssertNil(ScanPackageValidator.jpegDimensions(Data([0x00, 0x01])))
    }
}
