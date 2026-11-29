import Foundation

/// A 4×4 matrix stored column-major (as ARKit and the scan contract do).
public struct Matrix4: Sendable, Equatable {
    public var m: [Float]

    public init(columnMajor: [Float]) {
        precondition(columnMajor.count == 16)
        m = columnMajor
    }

    public static let identity = Matrix4(columnMajor: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1])

    /// Element at row r, column c.
    public subscript(r: Int, c: Int) -> Float {
        get { m[c * 4 + r] }
        set { m[c * 4 + r] = newValue }
    }

    public static func * (a: Matrix4, b: Matrix4) -> Matrix4 {
        var out = Matrix4(columnMajor: [Float](repeating: 0, count: 16))
        for r in 0..<4 {
            for c in 0..<4 {
                var s: Float = 0
                for k in 0..<4 { s += a[r, k] * b[k, c] }
                out[r, c] = s
            }
        }
        return out
    }

    public func transform(_ p: [Float]) -> [Float] {
        let x = p[0], y = p[1], z = p[2]
        return [self[0, 0] * x + self[0, 1] * y + self[0, 2] * z + self[0, 3],
                self[1, 0] * x + self[1, 1] * y + self[1, 2] * z + self[1, 3],
                self[2, 0] * x + self[2, 1] * y + self[2, 2] * z + self[2, 3]]
    }

    /// Inverse of a rigid transform (rotation + translation).
    public var rigidInverse: Matrix4 {
        var out = Matrix4.identity
        for r in 0..<3 { for c in 0..<3 { out[r, c] = self[c, r] } }
        for r in 0..<3 {
            out[r, 3] = -(out[r, 0] * self[0, 3] + out[r, 1] * self[1, 3] + out[r, 2] * self[2, 3])
        }
        return out
    }

    public var translation: [Float] { [self[0, 3], self[1, 3], self[2, 3]] }
    public func column(_ c: Int) -> [Float] { [self[0, c], self[1, c], self[2, c]] }

    /// Rotation about Z by quarter turns (positive = counter-clockwise when
    /// looking down −Z, i.e. as seen by the camera).
    public static func rotationZ(quarterTurns: Int) -> Matrix4 {
        let q = ((quarterTurns % 4) + 4) % 4
        let (c, s): (Float, Float) = [(1, 0), (0, 1), (-1, 0), (0, -1)][q]
        return Matrix4(columnMajor: [c, s, 0, 0, -s, c, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1])
    }
}

/// Pinhole intrinsics in the contract's row-major order [fx,0,cx,0,fy,cy,0,0,1].
public struct Intrinsics: Sendable, Equatable {
    public var fx: Float, fy: Float, cx: Float, cy: Float

    public init(fx: Float, fy: Float, cx: Float, cy: Float) {
        self.fx = fx; self.fy = fy; self.cx = cx; self.cy = cy
    }

    public var rowMajor: [Float] { [fx, 0, cx, 0, fy, cy, 0, 0, 1] }

    public init?(rowMajor k: [Float]) {
        guard k.count == 9 else { return nil }
        self.init(fx: k[0], fy: k[4], cx: k[2], cy: k[5])
    }

    /// Scales to another resolution of the same field of view (depth map).
    public func scaled(from: (Int, Int), to: (Int, Int)) -> Intrinsics {
        let sx = Float(to.0) / Float(from.0), sy = Float(to.1) / Float(from.1)
        return Intrinsics(fx: fx * sx, fy: fy * sy, cx: cx * sx, cy: cy * sy)
    }

    /// Projects a camera-space point (ARKit camera: x right, y up, looking down −Z)
    /// to pixel coordinates (u right, v down).
    public func project(_ p: [Float]) -> (Float, Float)? {
        guard p[2] < 0 else { return nil }
        let x = p[0] / -p[2], y = p[1] / -p[2]
        return (fx * x + cx, cy - fy * y)
    }

    /// From the EXIF 35 mm-equivalent focal length when the camera gives no
    /// calibration (photos mode on cameras without TrueDepth).
    public static func fromEXIF(focalLength35mm: Float, width: Int, height: Int) -> Intrinsics? {
        guard focalLength35mm > 0, width > 0, height > 0 else { return nil }
        // The 35 mm equivalent refers to the diagonal of a 36×24 mm frame.
        let diagonalPx = (Float(width * width + height * height)).squareRoot()
        let f = focalLength35mm * diagonalPx / (36 * 36 + 24 * 24 as Float).squareRoot()
        return Intrinsics(fx: f, fy: f, cx: Float(width) / 2, cy: Float(height) / 2)
    }
}

/// How the sensor image must be rotated to be upright. ARKit delivers images in
/// the sensor's landscape orientation; the package stores upright pixels.
public enum UprightRotation: Int, Sendable, CaseIterable {
    case none = 0
    /// 90° clockwise (portrait, device upright).
    case clockwise = 1
    case halfTurn = 2
    /// 90° counter-clockwise (portrait upside down).
    case counterClockwise = 3

    public func rotatedSize(width: Int, height: Int) -> (Int, Int) {
        self == .clockwise || self == .counterClockwise ? (height, width) : (width, height)
    }

    /// Where pixel (u, v) of the sensor image lands in the upright image.
    public func map(u: Float, v: Float, width: Int, height: Int) -> (Float, Float) {
        let w = Float(width), h = Float(height)
        switch self {
        case .none: return (u, v)
        case .clockwise: return (h - v, u)
        case .halfTurn: return (w - u, h - v)
        case .counterClockwise: return (v, w - u)
        }
    }

    /// Intrinsics of the upright image.
    public func rotate(_ k: Intrinsics, width: Int, height: Int) -> Intrinsics {
        let w = Float(width), h = Float(height)
        switch self {
        case .none: return k
        case .clockwise: return Intrinsics(fx: k.fy, fy: k.fx, cx: h - k.cy, cy: k.cx)
        case .halfTurn: return Intrinsics(fx: k.fx, fy: k.fy, cx: w - k.cx, cy: h - k.cy)
        case .counterClockwise: return Intrinsics(fx: k.fy, fy: k.fx, cx: k.cy, cy: w - k.cx)
        }
    }

    /// The camera-to-world transform whose image axes match the upright image
    /// (the camera rolled about its viewing axis).
    public func rotate(cameraTransform t: Matrix4) -> Matrix4 {
        switch self {
        case .none: return t
        case .clockwise: return t * Matrix4.rotationZ(quarterTurns: 1)
        case .halfTurn: return t * Matrix4.rotationZ(quarterTurns: 2)
        case .counterClockwise: return t * Matrix4.rotationZ(quarterTurns: 3)
        }
    }

    /// Rotates a row-major raster (depth map) the same way as the image.
    public func rotate<T>(_ values: [T], width: Int, height: Int) -> [T] {
        guard self != .none else { return values }
        let (nw, nh) = rotatedSize(width: width, height: height)
        var out = values
        for y in 0..<height {
            for x in 0..<width {
                let (nx, ny): (Int, Int)
                switch self {
                case .clockwise: (nx, ny) = (height - 1 - y, x)
                case .halfTurn: (nx, ny) = (width - 1 - x, height - 1 - y)
                case .counterClockwise: (nx, ny) = (y, width - 1 - x)
                case .none: (nx, ny) = (x, y)
                }
                out[ny * nw + nx] = values[y * width + x]
            }
        }
        _ = nh
        return out
    }
}

/// Head pose relative to the camera.
public struct FacePose: Sendable, Equatable {
    /// Degrees; positive when the nose points toward camera +X (image right in
    /// the unmirrored sensor image) — the subject turning to their own left.
    public var yawDeg: Float
    /// Degrees; positive when the nose points up.
    public var pitchDeg: Float
    /// Degrees of head tilt.
    public var rollDeg: Float
    /// Metres from the camera to the face anchor.
    public var distance: Float

    public init(yawDeg: Float, pitchDeg: Float, rollDeg: Float, distance: Float) {
        self.yawDeg = yawDeg
        self.pitchDeg = pitchDeg
        self.rollDeg = rollDeg
        self.distance = distance
    }

    /// Pose of the face anchor in the camera's frame (both world-space transforms).
    public static func from(faceTransform: Matrix4, cameraTransform: Matrix4) -> FacePose {
        let faceInCamera = cameraTransform.rigidInverse * faceTransform
        let forward = faceInCamera.column(2)   // face +Z: out of the face
        let up = faceInCamera.column(1)
        let t = faceInCamera.translation
        let yaw = atan2(forward[0], forward[2]) * 180 / .pi
        let pitch = asin(max(-1, min(1, forward[1]))) * 180 / .pi
        let roll = atan2(-up[0], up[1]) * 180 / .pi
        let distance = (t[0] * t[0] + t[1] * t[1] + t[2] * t[2]).squareRoot()
        return FacePose(yawDeg: yaw, pitchDeg: pitch, rollDeg: roll, distance: distance)
    }
}
