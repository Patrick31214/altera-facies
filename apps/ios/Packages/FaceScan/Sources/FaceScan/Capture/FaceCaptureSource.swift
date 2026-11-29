import Foundation

/// What a capture source can measure on this device.
public struct FaceCaptureCapabilities: Sendable, Equatable {
    public var supportsTrueDepth: Bool
    public var providesBlendShapes: Bool
    public var providesLightEstimate: Bool

    public init(supportsTrueDepth: Bool, providesBlendShapes: Bool, providesLightEstimate: Bool) {
        self.supportsTrueDepth = supportsTrueDepth
        self.providesBlendShapes = providesBlendShapes
        self.providesLightEstimate = providesLightEstimate
    }
}

public enum FaceCaptureError: Error, Equatable {
    case unsupportedDevice
    case cameraPermissionDenied
    case noFrameAvailable
    case encodingFailed
    case interrupted
}

/// The camera behind the scan. ARKit (TrueDepth) and AVFoundation + Vision
/// implement it on devices; the scan logic only sees this protocol, so it runs
/// in tests and in the Simulator without a camera.
public protocol FaceCaptureSource: AnyObject, Sendable {
    var capabilities: FaceCaptureCapabilities { get }
    func start(mode: ScanMode) async throws
    func stop()
    /// Tracking updates (throttled to the display rate).
    func samples() -> AsyncStream<FaceTrackingSample>
    /// Captures the current frame as a contract-ready `CapturedFrame`.
    func capture(mode: ScanMode) async throws -> CapturedFrame
}
