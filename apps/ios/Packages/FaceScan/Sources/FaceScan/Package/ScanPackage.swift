import Foundation

/// Scan package v1 (`.afscan`) — contracts.md §5. Field names and shapes here
/// are the contract with the face engine; do not rename.
public enum ScanPackageFormat {
    public static let format = "afscan"
    public static let version = 1
    public static let maxFrames = 60
    public static let maxBytes: Int64 = 150 * 1024 * 1024
    public static let photosModeMaxFrames = 3
    public static let faceVertexCount = 1220
    public static let blendShapeCount = 52
    public static let minJPEGQuality = 0.92
    public static let contentType = "application/vnd.altera.afscan+zip"
    public static let fileExtension = "afscan"

    public static func colorPath(_ index: Int, ext: String) -> String { String(format: "frames/%04d_color.%@", index, ext) }
    public static func depthPath(_ index: Int) -> String { String(format: "frames/%04d_depth.bin", index) }
    public static func facePath(_ index: Int) -> String { String(format: "frames/%04d_face.json", index) }

    /// The 52 ARKit blend shape names (ARFaceAnchor.BlendShapeLocation raw values).
    public static let blendShapeNames: [String] = [
        "browDownLeft", "browDownRight", "browInnerUp", "browOuterUpLeft", "browOuterUpRight",
        "cheekPuff", "cheekSquintLeft", "cheekSquintRight",
        "eyeBlinkLeft", "eyeBlinkRight", "eyeLookDownLeft", "eyeLookDownRight", "eyeLookInLeft", "eyeLookInRight",
        "eyeLookOutLeft", "eyeLookOutRight", "eyeLookUpLeft", "eyeLookUpRight", "eyeSquintLeft", "eyeSquintRight",
        "eyeWideLeft", "eyeWideRight",
        "jawForward", "jawLeft", "jawOpen", "jawRight",
        "mouthClose", "mouthDimpleLeft", "mouthDimpleRight", "mouthFrownLeft", "mouthFrownRight", "mouthFunnel",
        "mouthLeft", "mouthLowerDownLeft", "mouthLowerDownRight", "mouthPressLeft", "mouthPressRight", "mouthPucker",
        "mouthRight", "mouthRollLower", "mouthRollUpper", "mouthShrugLower", "mouthShrugUpper", "mouthSmileLeft",
        "mouthSmileRight", "mouthStretchLeft", "mouthStretchRight", "mouthUpperUpLeft", "mouthUpperUpRight",
        "noseSneerLeft", "noseSneerRight", "tongueOut",
    ]
}

public enum ScanMode: String, Codable, Sendable, CaseIterable {
    case truedepth
    case photos
}

public struct ScanManifest: Codable, Sendable, Equatable {
    public struct App: Codable, Sendable, Equatable { public var version: String }
    public struct Device: Codable, Sendable, Equatable { public var model: String; public var os: String }
    public struct ExpressionCheck: Codable, Sendable, Equatable {
        public var neutral: Bool
        public var maxBlendShape: Float
    }

    public struct Frame: Codable, Sendable, Equatable {
        public var index: Int
        public var timestamp: Double
        public var yawDeg: Float
        public var pitchDeg: Float
        public var color: String
        /// Null in photos mode (encoded explicitly as `null`).
        public var depth: String?
        public var face: String

        public init(index: Int, timestamp: Double, yawDeg: Float, pitchDeg: Float, color: String, depth: String?, face: String) {
            self.index = index
            self.timestamp = timestamp
            self.yawDeg = yawDeg
            self.pitchDeg = pitchDeg
            self.color = color
            self.depth = depth
            self.face = face
        }

        enum CodingKeys: String, CodingKey { case index, timestamp, yawDeg, pitchDeg, color, depth, face }

        public func encode(to encoder: any Encoder) throws {
            var c = encoder.container(keyedBy: CodingKeys.self)
            try c.encode(index, forKey: .index)
            try c.encode(timestamp, forKey: .timestamp)
            try c.encode(yawDeg, forKey: .yawDeg)
            try c.encode(pitchDeg, forKey: .pitchDeg)
            try c.encode(color, forKey: .color)
            if let depth { try c.encode(depth, forKey: .depth) } else { try c.encodeNil(forKey: .depth) }
            try c.encode(face, forKey: .face)
        }
    }

    public var format: String
    public var version: Int
    public var createdAt: Date
    public var app: App
    public var device: Device
    public var mode: ScanMode
    /// Opaque patient reference — never a name.
    public var subjectRef: String
    /// Present when blend shapes were available (ARKit).
    public var expressionCheck: ExpressionCheck?
    public var frames: [Frame]
}

/// `frames/NNNN_face.json`.
public struct FaceFrameMetadata: Codable, Sendable, Equatable {
    public struct LightEstimate: Codable, Sendable, Equatable {
        public var ambientIntensity: Float
        public var ambientColorTemperature: Float
        public init(ambientIntensity: Float, ambientColorTemperature: Float) {
            self.ambientIntensity = ambientIntensity
            self.ambientColorTemperature = ambientColorTemperature
        }
    }

    public var imageWidth: Int
    public var imageHeight: Int
    /// Row-major K at the colour resolution: [fx, 0, cx, 0, fy, cy, 0, 0, 1].
    public var cameraIntrinsics: [Float]?
    /// 16 floats, column-major, ARKit world space.
    public var cameraTransform: [Float]?
    public var faceTransform: [Float]?
    /// 1220 vertices in face-anchor space (metres).
    public var faceVertices: [[Float]]?
    /// All 52 ARKit blend shapes.
    public var blendShapes: [String: Float]?
    public var depthWidth: Int?
    public var depthHeight: Int?
    /// Row-major K scaled to the depth resolution.
    public var depthIntrinsics: [Float]?
    public var lightEstimate: LightEstimate?

    public init(imageWidth: Int, imageHeight: Int, cameraIntrinsics: [Float]?, cameraTransform: [Float]?, faceTransform: [Float]?,
                faceVertices: [[Float]]?, blendShapes: [String: Float]?, depthWidth: Int?, depthHeight: Int?,
                depthIntrinsics: [Float]?, lightEstimate: LightEstimate?) {
        self.imageWidth = imageWidth
        self.imageHeight = imageHeight
        self.cameraIntrinsics = cameraIntrinsics
        self.cameraTransform = cameraTransform
        self.faceTransform = faceTransform
        self.faceVertices = faceVertices
        self.blendShapes = blendShapes
        self.depthWidth = depthWidth
        self.depthHeight = depthHeight
        self.depthIntrinsics = depthIntrinsics
        self.lightEstimate = lightEstimate
    }
}

/// A depth map in metres, row-major, NaN where there is no data.
public struct DepthMap: Sendable, Equatable {
    public var width: Int
    public var height: Int
    public var values: [Float]

    public init(width: Int, height: Int, values: [Float]) {
        precondition(values.count == width * height, "depth size mismatch")
        self.width = width
        self.height = height
        self.values = values
    }

    /// Little-endian float32 bytes, as the contract specifies.
    public func littleEndianData() -> Data {
        var data = Data(capacity: values.count * 4)
        for v in values {
            var le = v.bitPattern.littleEndian
            withUnsafeBytes(of: &le) { data.append(contentsOf: $0) }
        }
        return data
    }

    public static func fromLittleEndian(_ data: Data, width: Int, height: Int) -> DepthMap? {
        guard data.count == width * height * 4 else { return nil }
        let bytes = [UInt8](data)
        var values = [Float](repeating: 0, count: width * height)
        for i in 0..<values.count {
            let b = UInt32(bytes[i * 4]) | UInt32(bytes[i * 4 + 1]) << 8 | UInt32(bytes[i * 4 + 2]) << 16 | UInt32(bytes[i * 4 + 3]) << 24
            values[i] = Float(bitPattern: b)
        }
        return DepthMap(width: width, height: height, values: values)
    }

    /// Fraction of valid (finite, positive) samples inside a normalised rect.
    public func coverage(in rect: NormalizedRect = .full) -> Double {
        let x0 = max(0, Int(rect.x * Double(width))), x1 = min(width, Int((rect.x + rect.width) * Double(width)))
        let y0 = max(0, Int(rect.y * Double(height))), y1 = min(height, Int((rect.y + rect.height) * Double(height)))
        guard x1 > x0, y1 > y0 else { return 0 }
        var valid = 0
        for y in y0..<y1 {
            for x in x0..<x1 {
                let v = values[y * width + x]
                if v.isFinite && v > 0 { valid += 1 }
            }
        }
        return Double(valid) / Double((x1 - x0) * (y1 - y0))
    }
}

public struct NormalizedRect: Sendable, Equatable {
    public var x: Double, y: Double, width: Double, height: Double
    public init(x: Double, y: Double, width: Double, height: Double) {
        self.x = x; self.y = y; self.width = width; self.height = height
    }
    public static let full = NormalizedRect(x: 0, y: 0, width: 1, height: 1)
}

/// Colour image bytes already encoded (JPEG q ≥ 0.92 or HEIC), upright, sRGB.
public struct EncodedImage: Sendable, Equatable {
    public enum Format: String, Sendable { case jpeg = "jpg", heic }
    public var data: Data
    public var format: Format
    public var width: Int
    public var height: Int

    public init(data: Data, format: Format, width: Int, height: Int) {
        self.data = data
        self.format = format
        self.width = width
        self.height = height
    }
}

/// One captured frame, ready to be written.
public struct CapturedFrame: Sendable, Equatable {
    public var timestamp: Double
    public var yawDeg: Float
    public var pitchDeg: Float
    public var color: EncodedImage
    public var depth: DepthMap?
    public var face: FaceFrameMetadata
    public var quality: FrameQuality?

    public init(timestamp: Double, yawDeg: Float, pitchDeg: Float, color: EncodedImage, depth: DepthMap?, face: FaceFrameMetadata, quality: FrameQuality? = nil) {
        self.timestamp = timestamp
        self.yawDeg = yawDeg
        self.pitchDeg = pitchDeg
        self.color = color
        self.depth = depth
        self.face = face
        self.quality = quality
    }
}
