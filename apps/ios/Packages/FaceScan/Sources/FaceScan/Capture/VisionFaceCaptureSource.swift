#if os(iOS)
import Foundation
import AVFoundation
import Vision
import CoreImage
import ImageIO
import Core

/// Standardised photos on devices without TrueDepth: AVFoundation front camera
/// for the photos, Vision face landmarks for the guidance (yaw, pitch, roll and
/// a distance estimate from the face width). No blend shapes, so the neutral
/// expression check is shown as "check visually".
public final class VisionFaceCaptureSource: NSObject, FaceCaptureSource, AVCaptureVideoDataOutputSampleBufferDelegate,
    AVCapturePhotoCaptureDelegate, @unchecked Sendable {
    public static var isAvailable: Bool {
        AVCaptureDevice.default(.builtInWideAngleCamera, for: .video, position: .front) != nil
    }

    /// Average bizygomatic face width used to estimate distance from the
    /// detected face rectangle.
    static let averageFaceWidth: Float = 0.145
    /// Sign that maps Vision's yaw to `FacePose.yawDeg` for the unmirrored
    /// front-camera buffer (nose toward image right = positive).
    static let visionYawSign: Float = -1

    public let captureSession = AVCaptureSession()
    private let videoOutput = AVCaptureVideoDataOutput()
    private let photoOutput = AVCapturePhotoOutput()
    private let queue = DispatchQueue(label: "facescan.vision", qos: .userInteractive)

    private struct State {
        var listeners: [UUID: AsyncStream<FaceTrackingSample>.Continuation] = [:]
        var lastEmitted: Double = 0
        var startTime: Double?
        var horizontalFOV: Float = 60
        var lastPose: FacePose?
        var photoContinuation: CheckedContinuation<PhotoPayload, any Error>?
        var configured = false
    }

    private let state = LockIsolated(State())

    /// The parts of an `AVCapturePhoto` the package needs, extracted on the
    /// capture queue so nothing non-Sendable crosses threads.
    struct PhotoPayload: Sendable {
        var data: Data
        var focalLength35mm: Float
        var timestamp: Double
    }

    public var capabilities: FaceCaptureCapabilities {
        FaceCaptureCapabilities(supportsTrueDepth: false, providesBlendShapes: false, providesLightEstimate: true)
    }

    public func start(mode: ScanMode) async throws {
        switch AVCaptureDevice.authorizationStatus(for: .video) {
        case .authorized: break
        case .notDetermined:
            guard await AVCaptureDevice.requestAccess(for: .video) else { throw FaceCaptureError.cameraPermissionDenied }
        default: throw FaceCaptureError.cameraPermissionDenied
        }
        try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Void, any Error>) in
            queue.async {
                do {
                    try self.configureIfNeeded()
                    self.state.withLock { $0.startTime = nil }
                    self.captureSession.startRunning()
                    continuation.resume()
                } catch {
                    continuation.resume(throwing: error)
                }
            }
        }
    }

    private func configureIfNeeded() throws {
        guard !state.current.configured else { return }
        guard let device = AVCaptureDevice.default(.builtInWideAngleCamera, for: .video, position: .front) else {
            throw FaceCaptureError.unsupportedDevice
        }
        captureSession.beginConfiguration()
        defer { captureSession.commitConfiguration() }
        captureSession.sessionPreset = .photo
        let input = try AVCaptureDeviceInput(device: device)
        guard captureSession.canAddInput(input), captureSession.canAddOutput(videoOutput), captureSession.canAddOutput(photoOutput) else {
            throw FaceCaptureError.unsupportedDevice
        }
        captureSession.addInput(input)
        videoOutput.videoSettings = [kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_32BGRA]
        videoOutput.alwaysDiscardsLateVideoFrames = true
        videoOutput.setSampleBufferDelegate(self, queue: queue)
        captureSession.addOutput(videoOutput)
        captureSession.addOutput(photoOutput)
        photoOutput.maxPhotoQualityPrioritization = .quality
        // Upright buffers and photos for the device's current orientation.
        let coordinator = AVCaptureDevice.RotationCoordinator(device: device, previewLayer: nil)
        let angle = coordinator.videoRotationAngleForHorizonLevelCapture
        for connection in [videoOutput.connection(with: .video), photoOutput.connection(with: .video)].compactMap({ $0 }) {
            if connection.isVideoRotationAngleSupported(angle) { connection.videoRotationAngle = angle }
            if connection.isVideoMirroringSupported {
                connection.automaticallyAdjustsVideoMirroring = false
                connection.isVideoMirrored = false
            }
        }
        let fov = device.activeFormat.videoFieldOfView
        state.withLock {
            $0.horizontalFOV = fov
            $0.configured = true
        }
    }

    public func stop() {
        queue.async { self.captureSession.stopRunning() }
        let listeners = state.withLock { Array($0.listeners.values) }
        listeners.forEach { $0.finish() }
    }

    public func samples() -> AsyncStream<FaceTrackingSample> {
        let id = UUID()
        let (stream, continuation) = AsyncStream<FaceTrackingSample>.makeStream(bufferingPolicy: .bufferingNewest(1))
        state.withLock { $0.listeners[id] = continuation }
        continuation.onTermination = { [weak self] _ in self?.state.withLock { $0.listeners[id] = nil } }
        return stream
    }

    // MARK: Tracking

    public func captureOutput(_ output: AVCaptureOutput, didOutput sampleBuffer: CMSampleBuffer, from connection: AVCaptureConnection) {
        guard let buffer = CMSampleBufferGetImageBuffer(sampleBuffer) else { return }
        let time = CMSampleBufferGetPresentationTimeStamp(sampleBuffer).seconds
        let (emit, start, fov) = state.withLock { s -> (Bool, Double, Float) in
            if s.startTime == nil { s.startTime = time }
            let emit = time - s.lastEmitted >= 1.0 / 15
            if emit { s.lastEmitted = time }
            return (emit, s.startTime ?? time, s.horizontalFOV)
        }
        guard emit else { return }
        let request = VNDetectFaceRectanglesRequest()
        request.revision = VNDetectFaceRectanglesRequestRevision3
        let handler = VNImageRequestHandler(cvPixelBuffer: buffer, orientation: .up)
        try? handler.perform([request])
        let width = CVPixelBufferGetWidth(buffer), height = CVPixelBufferGetHeight(buffer)
        let luma = ImageConversion.centralLuma(buffer, sampleWidth: 48, sampleHeight: 48)
        let meanLuma = luma.map { l in Float(l.luma.reduce(0) { $0 + Int($1) }) / Float(l.luma.count) / 255 } ?? 0.5
        // Exposure-based light level mapped onto ARKit's scale (1000 ≈ well lit).
        let ambient = meanLuma / 0.5 * 1000

        let sample: FaceTrackingSample
        if let face = (request.results ?? []).max(by: { $0.boundingBox.width < $1.boundingBox.width }) {
            let fx = Float(max(width, height)) / 2 / tan(fov * .pi / 360)
            let faceWidthPx = Float(face.boundingBox.width) * Float(width)
            let distance = faceWidthPx > 0 ? fx * Self.averageFaceWidth / faceWidthPx : 0
            let pose = FacePose(yawDeg: Self.visionYawSign * Float(truncating: face.yaw ?? 0) * 180 / .pi,
                                pitchDeg: Float(truncating: face.pitch ?? 0) * 180 / .pi,
                                rollDeg: Float(truncating: face.roll ?? 0) * 180 / .pi,
                                distance: distance)
            state.withLock { $0.lastPose = pose }
            sample = FaceTrackingSample(timestamp: time - start, isTracked: true, pose: pose, ambientIntensity: ambient, blendShapes: nil)
        } else {
            sample = FaceTrackingSample(timestamp: time - start, isTracked: false, pose: FacePose(yawDeg: 0, pitchDeg: 0, rollDeg: 0, distance: 0),
                                        ambientIntensity: ambient, blendShapes: nil)
        }
        let listeners = state.withLock { Array($0.listeners.values) }
        listeners.forEach { $0.yield(sample) }
    }

    // MARK: Capture

    public func capture(mode: ScanMode) async throws -> CapturedFrame {
        let photo = try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<PhotoPayload, any Error>) in
            state.withLock { $0.photoContinuation = continuation }
            queue.async {
                let settings = AVCapturePhotoSettings(format: [AVVideoCodecKey: AVVideoCodecType.jpeg])
                settings.photoQualityPrioritization = .quality
                self.photoOutput.capturePhoto(with: settings, delegate: self)
            }
        }
        guard let source = CIImage(data: photo.data, options: [.applyOrientationProperty: true]) else {
            throw FaceCaptureError.encodingFailed
        }
        let options: [CIImageRepresentationOption: Any] = [
            CIImageRepresentationOption(rawValue: kCGImageDestinationLossyCompressionQuality as String): ScanPackageFormat.minJPEGQuality,
        ]
        guard let jpeg = ImageConversion.context.jpegRepresentation(of: source, colorSpace: ImageConversion.sRGB, options: options) else {
            throw FaceCaptureError.encodingFailed
        }
        let width = Int(source.extent.width), height = Int(source.extent.height)
        let intrinsics = Intrinsics.fromEXIF(focalLength35mm: photo.focalLength35mm, width: width, height: height)
        let pose = state.current.lastPose ?? FacePose(yawDeg: 0, pitchDeg: 0, rollDeg: 0, distance: 0)
        let face = FaceFrameMetadata(imageWidth: width, imageHeight: height, cameraIntrinsics: intrinsics?.rowMajor,
                                     cameraTransform: nil, faceTransform: nil, faceVertices: nil, blendShapes: nil,
                                     depthWidth: nil, depthHeight: nil, depthIntrinsics: nil, lightEstimate: nil)
        let quality = Self.quality(of: source)
        let start = state.current.startTime ?? 0
        return CapturedFrame(timestamp: max(0, photo.timestamp - start), yawDeg: pose.yawDeg, pitchDeg: pose.pitchDeg,
                             color: EncodedImage(data: jpeg, format: .jpeg, width: width, height: height),
                             depth: nil, face: face, quality: quality)
    }

    public func photoOutput(_ output: AVCapturePhotoOutput, didFinishProcessingPhoto photo: AVCapturePhoto, error: (any Error)?) {
        let continuation = state.withLock { s -> CheckedContinuation<PhotoPayload, any Error>? in
            defer { s.photoContinuation = nil }
            return s.photoContinuation
        }
        if let error {
            continuation?.resume(throwing: error)
            return
        }
        guard let data = photo.fileDataRepresentation() else {
            continuation?.resume(throwing: FaceCaptureError.encodingFailed)
            return
        }
        let exif = photo.metadata[kCGImagePropertyExifDictionary as String] as? [String: Any]
        let focal35 = (exif?[kCGImagePropertyExifFocalLenIn35mmFilm as String] as? NSNumber)?.floatValue ?? 0
        continuation?.resume(returning: PhotoPayload(data: data, focalLength35mm: focal35, timestamp: photo.timestamp.seconds))
    }

    static func quality(of image: CIImage) -> FrameQuality? {
        let side = 160
        let crop = image.cropped(to: image.extent.insetBy(dx: image.extent.width / 4, dy: image.extent.height / 4))
        let scaled = crop.transformed(by: CGAffineTransform(scaleX: CGFloat(side) / crop.extent.width, y: CGFloat(side) / crop.extent.height))
        var luma = [UInt8](repeating: 0, count: side * side)
        luma.withUnsafeMutableBytes { raw in
            ImageConversion.context.render(scaled, toBitmap: raw.baseAddress!, rowBytes: side, bounds: CGRect(x: scaled.extent.minX, y: scaled.extent.minY, width: CGFloat(side), height: CGFloat(side)),
                                           format: .L8, colorSpace: CGColorSpaceCreateDeviceGray())
        }
        return FrameQuality.measure(luma: luma, width: side, height: side, depthCoverage: nil)
    }
}
#endif
