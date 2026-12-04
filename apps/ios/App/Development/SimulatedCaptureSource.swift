#if DEBUG
import Foundation
import UIKit
import Core
import FaceScan

/// The Simulator has no TrueDepth camera: for the UI tests against the real API (Debug builds
/// only, `-ui-simulated-camera`), this source plays a guided head sweep and produces frames in
/// the contract's shape (real JPEGs, float32 depth, the ARKit face mesh and blend shapes), so the
/// whole path — guidance, quality report, package, upload, server validation and 3D processing —
/// runs end to end. Excluded from TestServer and Release builds with the other development files.
final class SimulatedCaptureSource: FaceCaptureSource, @unchecked Sendable {
    private let yaw = LockIsolated<Float>(0)
    private let pitch = LockIsolated<Float>(0)
    private let stopped = LockIsolated(false)

    var capabilities: FaceCaptureCapabilities {
        FaceCaptureCapabilities(supportsTrueDepth: true, providesBlendShapes: true, providesLightEstimate: true)
    }

    func start(mode: ScanMode) async throws { stopped.withLock { $0 = false } }
    func stop() { stopped.withLock { $0 = true } }

    /// Left to right, then up and down at three angles, at the display's pace.
    func samples() -> AsyncStream<FaceTrackingSample> {
        let script = Self.sweep()
        let index = LockIsolated(0)
        return AsyncStream(unfolding: { [self] in
            guard !self.stopped.current else { return nil }
            let i = index.withLock { v -> Int in defer { v += 1 }; return v }
            guard i < script.count else { return nil }
            try? await Task.sleep(nanoseconds: 4_000_000)
            self.yaw.withLock { $0 = script[i].pose.yawDeg }
            self.pitch.withLock { $0 = script[i].pose.pitchDeg }
            return script[i]
        })
    }

    func capture(mode: ScanMode) async throws -> CapturedFrame {
        let yaw = self.yaw.current, pitch = self.pitch.current
        if mode == .truedepth, let frame = Self.fixture?.nearest(yaw: yaw, pitch: pitch) {
            // The face engine's own synthetic head, rendered by the stack: a face its detector finds.
            return CapturedFrame(timestamp: ProcessInfo.processInfo.systemUptime, yawDeg: frame.yaw, pitchDeg: frame.pitch,
                                 color: EncodedImage(data: frame.jpeg, format: .jpeg, width: frame.face.imageWidth, height: frame.face.imageHeight),
                                 depth: frame.depth, face: frame.face, quality: FrameQuality(sharpness: 140, exposure: 0.52, depthCoverage: 0.92))
        }
        let (w, h) = mode == .truedepth ? (1440, 1920) : (3024, 4032)
        let jpeg = await MainActor.run { Self.renderFace(width: w, height: h, yaw: yaw) }
        let timestamp = ProcessInfo.processInfo.systemUptime
        let k = Intrinsics(fx: Float(w) * 1.1, fy: Float(w) * 1.1, cx: Float(w) / 2, cy: Float(h) / 2)
        if mode == .photos {
            let face = FaceFrameMetadata(imageWidth: w, imageHeight: h, cameraIntrinsics: k.rowMajor, cameraTransform: nil, faceTransform: nil,
                                         faceVertices: nil, blendShapes: nil, depthWidth: nil, depthHeight: nil, depthIntrinsics: nil, lightEstimate: nil)
            return CapturedFrame(timestamp: timestamp, yawDeg: yaw, pitchDeg: pitch,
                                 color: EncodedImage(data: jpeg, format: .jpeg, width: w, height: h), depth: nil, face: face)
        }
        let (dw, dh) = (480, 640)
        let depth = DepthMap(width: dw, height: dh, values: Self.depth(width: dw, height: dh))
        let face = FaceFrameMetadata(imageWidth: w, imageHeight: h, cameraIntrinsics: k.rowMajor,
                                     cameraTransform: Matrix4.identity.m, faceTransform: Self.faceTransform(yaw: yaw, pitch: pitch).m,
                                     faceVertices: Self.faceVertices, blendShapes: Self.neutralBlendShapes,
                                     depthWidth: dw, depthHeight: dh, depthIntrinsics: k.scaled(from: (w, h), to: (dw, dh)).rowMajor,
                                     lightEstimate: .init(ambientIntensity: 1000, ambientColorTemperature: 6500))
        return CapturedFrame(timestamp: timestamp, yawDeg: yaw, pitchDeg: pitch,
                             color: EncodedImage(data: jpeg, format: .jpeg, width: w, height: h),
                             depth: depth, face: face, quality: FrameQuality(sharpness: 140, exposure: 0.52, depthCoverage: 0.92))
    }

    // MARK: The stack's scan fixture

    /// With `UI_SCAN_FIXTURE_DIR` (the live UI tests pass the unpacked `.afscan` that the stack's face
    /// engine renders from its synthetic head, apps/ios/ContractTests/stack/start.sh), captures replay
    /// its frames, nearest pose first, so 3D processing on the real stack succeeds. Without it the
    /// drawn face below is used (enough for everything up to the server's validation).
    struct Fixture {
        struct Frame {
            let yaw: Float
            let pitch: Float
            let jpeg: Data
            let depth: DepthMap?
            let face: FaceFrameMetadata
        }
        let frames: [Frame]

        func nearest(yaw: Float, pitch: Float) -> Frame? {
            frames.min { abs($0.yaw - yaw) + abs($0.pitch - pitch) < abs($1.yaw - yaw) + abs($1.pitch - pitch) }
        }

        static func load(from directory: URL) -> Fixture? {
            guard let data = try? Data(contentsOf: directory.appendingPathComponent("manifest.json")),
                  let manifest = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
                  let entries = manifest["frames"] as? [[String: Any]] else { return nil }
            let frames: [Frame] = entries.compactMap { entry in
                guard let color = entry["color"] as? String, let facePath = entry["face"] as? String,
                      let jpeg = try? Data(contentsOf: directory.appendingPathComponent(color)),
                      let faceData = try? Data(contentsOf: directory.appendingPathComponent(facePath)),
                      let face = try? JSONDecoder().decode(FaceFrameMetadata.self, from: faceData) else { return nil }
                var depth: DepthMap?
                if let depthPath = entry["depth"] as? String, let w = face.depthWidth, let h = face.depthHeight,
                   let raw = try? Data(contentsOf: directory.appendingPathComponent(depthPath)), raw.count == w * h * 4 {
                    let values: [Float] = raw.withUnsafeBytes { buffer in
                        (0..<(w * h)).map { Float(bitPattern: UInt32(littleEndian: buffer.loadUnaligned(fromByteOffset: $0 * 4, as: UInt32.self))) }
                    }
                    depth = DepthMap(width: w, height: h, values: values)
                }
                return Frame(yaw: Float((entry["yawDeg"] as? NSNumber)?.doubleValue ?? 0), pitch: Float((entry["pitchDeg"] as? NSNumber)?.doubleValue ?? 0),
                             jpeg: jpeg, depth: depth, face: face)
            }
            return frames.isEmpty ? nil : Fixture(frames: frames)
        }
    }

    static let fixture: Fixture? = ProcessInfo.processInfo.environment["UI_SCAN_FIXTURE_DIR"]
        .flatMap { $0.isEmpty ? nil : Fixture.load(from: URL(fileURLWithPath: $0, isDirectory: true)) }

    // MARK: Synthetic data

    static func sweep() -> [FaceTrackingSample] {
        var out: [FaceTrackingSample] = []
        var t = 0.0
        func add(_ yaw: Float, _ pitch: Float) {
            t += 0.033
            out.append(FaceTrackingSample(timestamp: t, isTracked: true, pose: FacePose(yawDeg: yaw, pitchDeg: pitch, rollDeg: 0, distance: 0.32),
                                          ambientIntensity: 1000, blendShapes: neutralBlendShapes))
        }
        // Half a degree per 33 ms sample (about 15°/s): under the engine's capture speed (28°/s),
        // as a person turning steadily would be.
        let step: Float = 0.5
        for yaw in stride(from: Float(-46), through: 46, by: step) { add(yaw, 0) }
        for yaw: Float in [20, 0, -20] {
            for p in stride(from: Float(0), through: 16, by: step) { add(yaw, p) }
            for p in stride(from: Float(16), through: -16, by: -step) { add(yaw, p) }
            for p in stride(from: Float(-16), through: 0, by: step) { add(yaw, p) }
        }
        return out
    }

    static let neutralBlendShapes: [String: Float] =
        Dictionary(uniqueKeysWithValues: ScanPackageFormat.blendShapeNames.map { ($0, Float(0.02)) })

    /// The ARKit face mesh's 1,220 vertices: a smooth face-sized surface in face-anchor metres.
    static let faceVertices: [[Float]] = (0..<1220).map { v in
        let col = Float(v % 40), row = Float(v / 40)
        let x = col / 40 * 0.14 - 0.07
        let y = row / 31 * 0.2 - 0.1
        let z = 0.03 - (x * x + y * y) * 1.2
        return [x, y, z]
    }

    static func faceTransform(yaw: Float, pitch: Float) -> Matrix4 {
        let a = yaw * .pi / 180, b = pitch * .pi / 180
        let (ca, sa, cb, sb) = (cos(a), sin(a), cos(b), sin(b))
        // Rotation about Y then X, 32 cm in front of the camera (column-major).
        return Matrix4(columnMajor: [ca, sa * sb, -sa * cb, 0,
                                     0, cb, sb, 0,
                                     sa, -ca * sb, ca * cb, 0,
                                     0, 0, -0.32, 1])
    }

    static func depth(width: Int, height: Int) -> [Float] {
        var values = [Float](repeating: .nan, count: width * height)
        let cx = Float(width) / 2, cy = Float(height) / 2
        for y in 0..<height {
            for x in 0..<width {
                let dx = (Float(x) - cx) / (Float(width) * 0.32), dy = (Float(y) - cy) / (Float(height) * 0.38)
                let r = dx * dx + dy * dy
                if r <= 1 { values[y * width + x] = 0.3 + r * 0.04 }
            }
        }
        return values
    }

    /// A face-like oval with shading that moves with the yaw (a real, decodable JPEG).
    @MainActor
    static func renderFace(width: Int, height: Int, yaw: Float) -> Data {
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        format.opaque = true
        let image = UIGraphicsImageRenderer(size: CGSize(width: width, height: height), format: format).image { ctx in
            UIColor(red: 0.86, green: 0.85, blue: 0.83, alpha: 1).setFill()
            ctx.fill(CGRect(x: 0, y: 0, width: width, height: height))
            let w = CGFloat(width) * 0.56, h = CGFloat(height) * 0.5
            let shift = CGFloat(yaw / 46) * CGFloat(width) * 0.06
            let oval = CGRect(x: (CGFloat(width) - w) / 2 + shift, y: (CGFloat(height) - h) / 2, width: w, height: h)
            UIColor(red: 0.87, green: 0.71, blue: 0.62, alpha: 1).setFill()
            ctx.cgContext.fillEllipse(in: oval)
            UIColor(red: 0.42, green: 0.3, blue: 0.27, alpha: 1).setFill()
            for side in [-1.0, 1.0] {
                let eye = CGRect(x: oval.midX + CGFloat(side) * w * 0.2 - w * 0.06, y: oval.minY + h * 0.38, width: w * 0.12, height: h * 0.05)
                ctx.cgContext.fillEllipse(in: eye)
            }
            ctx.cgContext.fill(CGRect(x: oval.midX - w * 0.15, y: oval.minY + h * 0.72, width: w * 0.3, height: h * 0.025))
        }
        return image.jpegData(compressionQuality: 0.85) ?? Data()
    }
}
#endif
