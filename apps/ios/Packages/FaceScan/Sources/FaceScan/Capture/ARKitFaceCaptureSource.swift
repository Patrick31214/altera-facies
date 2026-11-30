#if os(iOS)
import Foundation
import ARKit
import Core

extension Matrix4 {
    init(_ m: simd_float4x4) {
        self.init(columnMajor: [m.columns.0.x, m.columns.0.y, m.columns.0.z, m.columns.0.w,
                                m.columns.1.x, m.columns.1.y, m.columns.1.z, m.columns.1.w,
                                m.columns.2.x, m.columns.2.y, m.columns.2.z, m.columns.2.w,
                                m.columns.3.x, m.columns.3.y, m.columns.3.z, m.columns.3.w])
    }
}

extension Intrinsics {
    /// ARKit's `camera.intrinsics` is column-major: columns.2 holds (cx, cy, 1).
    init(_ k: simd_float3x3) {
        self.init(fx: k.columns.0.x, fy: k.columns.1.y, cx: k.columns.2.x, cy: k.columns.2.y)
    }
}

/// TrueDepth capture with ARKit face tracking: colour, depth, the ARFaceAnchor
/// geometry (1220 vertices), 52 blend shapes, transforms, intrinsics and light.
public final class ARKitFaceCaptureSource: NSObject, FaceCaptureSource, ARSessionDelegate, @unchecked Sendable {
    public static var isSupported: Bool { ARFaceTrackingConfiguration.isSupported }

    /// Shared with the preview (ARSCNView) so both show the same session.
    public let session = ARSession()

    private struct State {
        var latestFrame: ARFrame?
        var latestDepthFrame: ARFrame?
        var startTime: TimeInterval?
        var lastEmitted: TimeInterval = 0
        var listeners: [UUID: AsyncStream<FaceTrackingSample>.Continuation] = [:]
        var rotation: UprightRotation = .clockwise
    }

    private let state = LockIsolated(State())
    private let queue = DispatchQueue(label: "facescan.arkit", qos: .userInteractive)

    public override init() {
        super.init()
        session.delegate = self
        session.delegateQueue = queue
    }

    public var capabilities: FaceCaptureCapabilities {
        FaceCaptureCapabilities(supportsTrueDepth: Self.isSupported, providesBlendShapes: true, providesLightEstimate: true)
    }

    public func start(mode: ScanMode) async throws {
        guard Self.isSupported else { throw FaceCaptureError.unsupportedDevice }
        let rotation = await ImageConversion.currentUprightRotation()
        state.withLock {
            $0.rotation = rotation
            $0.startTime = nil
            $0.latestFrame = nil
            $0.latestDepthFrame = nil
        }
        let configuration = ARFaceTrackingConfiguration()
        configuration.isLightEstimationEnabled = true
        configuration.maximumNumberOfTrackedFaces = 1
        // Prefer a 60 fps format; the highest resolution among them.
        if let format = ARFaceTrackingConfiguration.supportedVideoFormats
            .filter({ $0.framesPerSecond >= 60 })
            .max(by: { $0.imageResolution.width < $1.imageResolution.width }) {
            configuration.videoFormat = format
        }
        session.run(configuration, options: [.resetTracking, .removeExistingAnchors])
    }

    public func stop() {
        session.pause()
        let listeners = state.withLock { s -> [AsyncStream<FaceTrackingSample>.Continuation] in
            s.latestFrame = nil
            s.latestDepthFrame = nil
            return Array(s.listeners.values)
        }
        listeners.forEach { $0.finish() }
    }

    public func samples() -> AsyncStream<FaceTrackingSample> {
        let id = UUID()
        let (stream, continuation) = AsyncStream<FaceTrackingSample>.makeStream(bufferingPolicy: .bufferingNewest(1))
        state.withLock { $0.listeners[id] = continuation }
        continuation.onTermination = { [weak self] _ in self?.state.withLock { $0.listeners[id] = nil } }
        return stream
    }

    // MARK: ARSessionDelegate

    public func session(_ session: ARSession, didUpdate frame: ARFrame) {
        let face = frame.anchors.compactMap { $0 as? ARFaceAnchor }.first
        let (listeners, emit, start) = state.withLock { s -> ([AsyncStream<FaceTrackingSample>.Continuation], Bool, TimeInterval) in
            s.latestFrame = frame
            if frame.capturedDepthData != nil { s.latestDepthFrame = frame }
            if s.startTime == nil { s.startTime = frame.timestamp }
            // 30 Hz is plenty for guidance; rendering runs at 60 fps separately.
            let emit = frame.timestamp - s.lastEmitted >= 1.0 / 30
            if emit { s.lastEmitted = frame.timestamp }
            return (Array(s.listeners.values), emit, s.startTime ?? frame.timestamp)
        }
        guard emit else { return }
        let sample = Self.sample(frame: frame, face: face, start: start)
        listeners.forEach { $0.yield(sample) }
    }

    public func session(_ session: ARSession, didFailWithError error: any Error) {
        let listeners = state.withLock { Array($0.listeners.values) }
        listeners.forEach { $0.finish() }
    }

    static func sample(frame: ARFrame, face: ARFaceAnchor?, start: TimeInterval) -> FaceTrackingSample {
        guard let face else {
            return FaceTrackingSample(timestamp: frame.timestamp - start, isTracked: false,
                                      pose: FacePose(yawDeg: 0, pitchDeg: 0, rollDeg: 0, distance: 0),
                                      ambientIntensity: frame.lightEstimate.map { Float($0.ambientIntensity) }, blendShapes: nil)
        }
        let pose = FacePose.from(faceTransform: Matrix4(face.transform), cameraTransform: Matrix4(frame.camera.transform))
        return FaceTrackingSample(timestamp: frame.timestamp - start, isTracked: face.isTracked, pose: pose,
                                  ambientIntensity: frame.lightEstimate.map { Float($0.ambientIntensity) },
                                  blendShapes: blendShapes(face))
    }

    static func blendShapes(_ face: ARFaceAnchor) -> [String: Float] {
        var out: [String: Float] = [:]
        for (key, value) in face.blendShapes { out[key.rawValue] = value.floatValue }
        return out
    }

    // MARK: Capture

    public func capture(mode: ScanMode) async throws -> CapturedFrame {
        let (frameOrNil, rotation, start) = state.withLock { s in
            (mode == .truedepth ? (s.latestDepthFrame ?? s.latestFrame) : s.latestFrame, s.rotation, s.startTime ?? 0)
        }
        guard var frame = frameOrNil else { throw FaceCaptureError.noFrameAvailable }
        if mode == .photos, let high = try? await session.captureHighResolutionFrame() {
            frame = high
        }
        guard let face = frame.anchors.compactMap({ $0 as? ARFaceAnchor }).first else { throw FaceCaptureError.noFrameAvailable }
        // Nonisolated async: runs off the main actor, on the cooperative pool.
        return try Self.convert(frame: frame, face: face, mode: mode, rotation: rotation, start: start)
    }

    static func convert(frame: ARFrame, face: ARFaceAnchor, mode: ScanMode, rotation: UprightRotation, start: TimeInterval) throws -> CapturedFrame {
        guard let color = ImageConversion.uprightJPEG(frame.capturedImage, rotation: rotation) else { throw FaceCaptureError.encodingFailed }
        let sensorW = Int(frame.camera.imageResolution.width), sensorH = Int(frame.camera.imageResolution.height)
        let bufferW = CVPixelBufferGetWidth(frame.capturedImage), bufferH = CVPixelBufferGetHeight(frame.capturedImage)
        // Intrinsics refer to camera.imageResolution; rescale if the buffer differs (high-resolution frames).
        var k = Intrinsics(frame.camera.intrinsics)
        if bufferW != sensorW || bufferH != sensorH {
            k = k.scaled(from: (sensorW, sensorH), to: (bufferW, bufferH))
        }
        let uprightK = rotation.rotate(k, width: bufferW, height: bufferH)
        let cameraTransform = rotation.rotate(cameraTransform: Matrix4(frame.camera.transform))
        let pose = FacePose.from(faceTransform: Matrix4(face.transform), cameraTransform: Matrix4(frame.camera.transform))

        var depth: DepthMap?
        var depthK: Intrinsics?
        if mode == .truedepth {
            guard let depthData = frame.capturedDepthData, let map = ImageConversion.depthMap(depthData, rotation: rotation) else {
                throw FaceCaptureError.noFrameAvailable
            }
            depth = map
            depthK = uprightK.scaled(from: (color.width, color.height), to: (map.width, map.height))
        }

        let vertices = face.geometry.vertices.map { [$0.x, $0.y, $0.z] }
        let light = frame.lightEstimate.map {
            FaceFrameMetadata.LightEstimate(ambientIntensity: Float($0.ambientIntensity), ambientColorTemperature: Float($0.ambientColorTemperature))
        }
        let metadata = FaceFrameMetadata(
            imageWidth: color.width, imageHeight: color.height,
            cameraIntrinsics: uprightK.rowMajor,
            cameraTransform: cameraTransform.m,
            faceTransform: Matrix4(face.transform).m,
            faceVertices: vertices,
            blendShapes: blendShapes(face),
            depthWidth: depth?.width, depthHeight: depth?.height,
            depthIntrinsics: depthK?.rowMajor,
            lightEstimate: light)

        var quality: FrameQuality?
        if let luma = ImageConversion.centralLuma(frame.capturedImage) {
            let coverage = depth?.coverage(in: NormalizedRect(x: 0.25, y: 0.2, width: 0.5, height: 0.6))
            quality = FrameQuality.measure(luma: luma.luma, width: luma.width, height: luma.height, depthCoverage: coverage)
        }
        return CapturedFrame(timestamp: frame.timestamp - start, yawDeg: pose.yawDeg, pitchDeg: pose.pitchDeg, color: color,
                             depth: depth, face: metadata, quality: quality)
    }
}
#endif
