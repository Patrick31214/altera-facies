import Foundation

/// One tracking update from the camera (ARKit or Vision).
public struct FaceTrackingSample: Sendable, Equatable {
    public var timestamp: Double
    public var isTracked: Bool
    public var pose: FacePose
    /// ARKit ambient intensity in lumens (1000 ≈ well lit); nil when unknown.
    public var ambientIntensity: Float?
    /// ARKit blend shapes, 0…1; nil without TrueDepth.
    public var blendShapes: [String: Float]?

    public init(timestamp: Double, isTracked: Bool, pose: FacePose, ambientIntensity: Float?, blendShapes: [String: Float]?) {
        self.timestamp = timestamp
        self.isTracked = isTracked
        self.pose = pose
        self.ambientIntensity = ambientIntensity
        self.blendShapes = blendShapes
    }
}

/// The angles to capture.
public struct CapturePlan: Sendable, Equatable {
    public struct Target: Sendable, Hashable, Identifiable {
        public var id: String
        public var yawDeg: Float
        public var pitchDeg: Float
        public var yawTolerance: Float
        public var pitchTolerance: Float
        /// The standard photo this target produces (photos mode).
        public var photo: StandardPhoto?
    }

    public enum StandardPhoto: String, Sendable, CaseIterable {
        case front
        /// The subject's left side, ~45° (nose toward the image left).
        case left45
        /// The subject's right side, ~45°.
        case right45
    }

    public var targets: [Target]

    /// TrueDepth: a sweep from one side to the other plus chin up and down,
    /// 19 frames (contract maximum is 60).
    public static let trueDepth: CapturePlan = {
        var targets: [Target] = stride(from: Float(-45), through: 45, by: 7.5).map {
            Target(id: "y\(Int($0 * 10))", yawDeg: $0, pitchDeg: 0, yawTolerance: 3, pitchTolerance: 10, photo: nil)
        }
        for yaw: Float in [-20, 0, 20] {
            targets.append(Target(id: "u\(Int(yaw))", yawDeg: yaw, pitchDeg: 15, yawTolerance: 6, pitchTolerance: 5, photo: nil))
            targets.append(Target(id: "d\(Int(yaw))", yawDeg: yaw, pitchDeg: -15, yawTolerance: 6, pitchTolerance: 5, photo: nil))
        }
        return CapturePlan(targets: targets)
    }()

    /// Standardised photos: front, left ~45°, right ~45°.
    public static let standardPhotos = CapturePlan(targets: [
        Target(id: "front", yawDeg: 0, pitchDeg: 0, yawTolerance: 4, pitchTolerance: 6, photo: .front),
        Target(id: "left45", yawDeg: -45, pitchDeg: 0, yawTolerance: 6, pitchTolerance: 8, photo: .left45),
        Target(id: "right45", yawDeg: 45, pitchDeg: 0, yawTolerance: 6, pitchTolerance: 8, photo: .right45),
    ])
}

/// Neutral expression from ARKit blend shapes.
public enum ExpressionCheck {
    /// Blend shapes that do not change facial shape and are excluded from the
    /// neutral check (gaze direction). Blinks are handled separately.
    public static let ignored: Set<String> = [
        "eyeLookDownLeft", "eyeLookDownRight", "eyeLookInLeft", "eyeLookInRight", "eyeLookOutLeft", "eyeLookOutRight",
        "eyeLookUpLeft", "eyeLookUpRight", "eyeBlinkLeft", "eyeBlinkRight",
    ]
    public static let neutralThreshold: Float = 0.2
    public static let blinkThreshold: Float = 0.45

    /// The largest expression coefficient (what the manifest records).
    public static func maxCoefficient(_ shapes: [String: Float]) -> Float {
        shapes.filter { !ignored.contains($0.key) }.values.max() ?? 0
    }

    public static func isNeutral(_ shapes: [String: Float]) -> Bool {
        maxCoefficient(shapes) < neutralThreshold
    }

    public static func eyesOpen(_ shapes: [String: Float]) -> Bool {
        (shapes["eyeBlinkLeft"] ?? 0) < blinkThreshold && (shapes["eyeBlinkRight"] ?? 0) < blinkThreshold
    }
}

/// What the scan screen shows and whether to capture now.
public struct ScanGuidance: Sendable, Equatable {
    public enum Message: String, Sendable {
        case findFace = "scan.guide.find_face"
        case moveCloser = "scan.guide.closer"
        case moveBack = "scan.guide.farther"
        case moreLight = "scan.guide.light"
        case neutralExpression = "scan.guide.neutral"
        case openEyes = "scan.guide.eyes"
        case slowDown = "scan.guide.slow"
        case turnLeft = "scan.guide.turn_left"
        case turnRight = "scan.guide.turn_right"
        case chinUp = "scan.guide.chin_up"
        case chinDown = "scan.guide.chin_down"
        case lookAhead = "scan.guide.look_ahead"
        case hold = "scan.guide.hold"
        case done = "scan.guide.done"
    }

    public enum Check: Sendable, Equatable {
        case passed
        case attention
        /// Not measurable on this device (e.g. no blend shapes without TrueDepth).
        case unavailable
    }

    public var message: Message
    public var lightCheck: Check
    public var distanceCheck: Check
    public var distanceCentimetres: Int?
    public var expressionCheck: Check
    public var progress: Double
    /// Set when the current frame should be captured for this target.
    public var captureTarget: CapturePlan.Target?
}

/// Turns tracking samples into guidance and capture decisions. Pure and
/// deterministic, so it is fully tested without a camera.
public struct ScanGuidanceEngine: Sendable {
    public struct Configuration: Sendable, Equatable {
        /// Ideal distance band (the brief: about 30–35 cm).
        public var idealDistance: ClosedRange<Float> = 0.30...0.35
        /// Acceptable for capture, with a nudge toward the ideal band.
        public var acceptableDistance: ClosedRange<Float> = 0.27...0.39
        public var minAmbientIntensity: Float = 550
        public var maxAngularSpeed: Float = 40
        public var maxCaptureSpeed: Float = 28
        public var maxRoll: Float = 12
        public init() {}
    }

    public let plan: CapturePlan
    public let configuration: Configuration
    public private(set) var captured: Set<String> = []
    private var last: FaceTrackingSample?
    private var smoothedSpeed: Float = 0

    public init(plan: CapturePlan, configuration: Configuration = Configuration()) {
        self.plan = plan
        self.configuration = configuration
    }

    public var progress: Double {
        plan.targets.isEmpty ? 0 : Double(captured.count) / Double(plan.targets.count)
    }

    public var isComplete: Bool { captured.count == plan.targets.count }

    public mutating func markCaptured(_ target: CapturePlan.Target) {
        captured.insert(target.id)
    }

    public mutating func reset() {
        captured.removeAll()
        last = nil
        smoothedSpeed = 0
    }

    public mutating func update(_ s: FaceTrackingSample) -> ScanGuidance {
        defer { last = s }
        guard s.isTracked else {
            smoothedSpeed = 0
            return ScanGuidance(message: isComplete ? .done : .findFace, lightCheck: lightCheck(s), distanceCheck: .attention,
                                distanceCentimetres: nil, expressionCheck: expressionCheck(s), progress: progress, captureTarget: nil)
        }
        if let last, last.isTracked, s.timestamp > last.timestamp {
            let dt = Float(s.timestamp - last.timestamp)
            let dYaw = s.pose.yawDeg - last.pose.yawDeg, dPitch = s.pose.pitchDeg - last.pose.pitchDeg
            let speed = (dYaw * dYaw + dPitch * dPitch).squareRoot() / dt
            smoothedSpeed = smoothedSpeed * 0.6 + speed * 0.4
        }
        let cm = Int((s.pose.distance * 100).rounded())
        let distance: ScanGuidance.Check = configuration.idealDistance.contains(s.pose.distance) ? .passed : .attention
        let light = lightCheck(s)
        let expression = expressionCheck(s)

        func result(_ m: ScanGuidance.Message, capture: CapturePlan.Target? = nil) -> ScanGuidance {
            ScanGuidance(message: m, lightCheck: light, distanceCheck: distance, distanceCentimetres: cm,
                         expressionCheck: expression, progress: progress, captureTarget: capture)
        }

        if isComplete { return result(.done) }
        if s.pose.distance < configuration.acceptableDistance.lowerBound { return result(.moveBack) }
        if s.pose.distance > configuration.acceptableDistance.upperBound { return result(.moveCloser) }
        if light == .attention { return result(.moreLight) }
        if let shapes = s.blendShapes {
            if !ExpressionCheck.eyesOpen(shapes) { return result(.openEyes) }
            if !ExpressionCheck.isNeutral(shapes) { return result(.neutralExpression) }
        }
        if smoothedSpeed > configuration.maxAngularSpeed { return result(.slowDown) }
        if abs(s.pose.rollDeg) > configuration.maxRoll { return result(.lookAhead) }

        let remaining = plan.targets.filter { !captured.contains($0.id) }
        if let hit = remaining.first(where: { abs($0.yawDeg - s.pose.yawDeg) <= $0.yawTolerance && abs($0.pitchDeg - s.pose.pitchDeg) <= $0.pitchTolerance }) {
            if smoothedSpeed <= configuration.maxCaptureSpeed {
                return result(.hold, capture: hit)
            }
            return result(.slowDown)
        }
        // Steer toward the nearest remaining target: finish the horizontal sweep
        // first, then the chin-up/down targets.
        let next = remaining.min { a, b in
            let da = abs(a.yawDeg - s.pose.yawDeg) + abs(a.pitchDeg - s.pose.pitchDeg) * 2
            let db = abs(b.yawDeg - s.pose.yawDeg) + abs(b.pitchDeg - s.pose.pitchDeg) * 2
            return da < db
        }!
        let dPitch = next.pitchDeg - s.pose.pitchDeg
        if abs(dPitch) > next.pitchTolerance, abs(next.yawDeg - s.pose.yawDeg) <= next.yawTolerance * 2 {
            return result(dPitch > 0 ? .chinUp : .chinDown)
        }
        return result(next.yawDeg > s.pose.yawDeg ? .turnLeft : .turnRight)
    }

    private func lightCheck(_ s: FaceTrackingSample) -> ScanGuidance.Check {
        guard let a = s.ambientIntensity else { return .unavailable }
        return a >= configuration.minAmbientIntensity ? .passed : .attention
    }

    private func expressionCheck(_ s: FaceTrackingSample) -> ScanGuidance.Check {
        guard let shapes = s.blendShapes else { return .unavailable }
        return ExpressionCheck.isNeutral(shapes) && ExpressionCheck.eyesOpen(shapes) ? .passed : .attention
    }
}

/// The scan-level quality report shown before export.
public struct ScanQualityReport: Sendable, Equatable {
    public enum Issue: Sendable, Equatable {
        case tooFewFrames(Int, required: Int)
        case insufficientCoverage(minYaw: Float, maxYaw: Float)
        case expressionNotNeutral(Float)
        case blurryFrames(Int)
        case poorExposure(Int)
        case lowDepthCoverage(Int)

        /// Blocking issues prevent export; others are warnings.
        public var isBlocking: Bool {
            switch self {
            case .tooFewFrames, .insufficientCoverage, .expressionNotNeutral: return true
            case .blurryFrames, .poorExposure, .lowDepthCoverage: return false
            }
        }
    }

    public var frameCount: Int
    public var minYaw: Float
    public var maxYaw: Float
    public var maxBlendShape: Float?
    public var issues: [Issue]

    public var canExport: Bool { !issues.contains(where: \.isBlocking) }

    public var expressionCheck: ScanManifest.ExpressionCheck? {
        maxBlendShape.map { ScanManifest.ExpressionCheck(neutral: $0 < ExpressionCheck.neutralThreshold, maxBlendShape: ($0 * 1000).rounded() / 1000) }
    }

    public static func evaluate(frames: [CapturedFrame], mode: ScanMode, thresholds: FrameQuality.Thresholds = .init()) -> ScanQualityReport {
        let yaws = frames.map(\.yawDeg)
        let minYaw = yaws.min() ?? 0, maxYaw = yaws.max() ?? 0
        let shapes = frames.compactMap(\.face.blendShapes)
        let maxBlend = shapes.isEmpty ? nil : shapes.map(ExpressionCheck.maxCoefficient).max()
        var issues: [Issue] = []
        switch mode {
        case .truedepth:
            let required = 13
            if frames.count < required { issues.append(.tooFewFrames(frames.count, required: required)) }
            if minYaw > -30 || maxYaw < 30 { issues.append(.insufficientCoverage(minYaw: minYaw, maxYaw: maxYaw)) }
        case .photos:
            if frames.isEmpty { issues.append(.tooFewFrames(0, required: 1)) }
        }
        if let maxBlend, maxBlend >= ExpressionCheck.neutralThreshold { issues.append(.expressionNotNeutral(maxBlend)) }
        let qualities = frames.compactMap(\.quality)
        let blurry = qualities.filter { $0.sharpness < thresholds.minSharpness }.count
        let badExposure = qualities.filter { !thresholds.exposureRange.contains($0.exposure) }.count
        let lowDepth = qualities.filter { ($0.depthCoverage ?? 1) < thresholds.minDepthCoverage }.count
        if blurry > 0 { issues.append(.blurryFrames(blurry)) }
        if badExposure > 0 { issues.append(.poorExposure(badExposure)) }
        if lowDepth > 0 { issues.append(.lowDepthCoverage(lowDepth)) }
        return ScanQualityReport(frameCount: frames.count, minYaw: minYaw, maxYaw: maxYaw, maxBlendShape: maxBlend, issues: issues)
    }
}
