import Foundation

/// On-device quality of one frame, measured on a small grayscale copy of the
/// face region (fast enough to run on every candidate frame).
public struct FrameQuality: Sendable, Equatable, Codable {
    /// Variance of the Laplacian (higher = sharper).
    public var sharpness: Double
    /// Mean luma 0…1.
    public var exposure: Double
    /// Fraction of valid depth samples over the face (nil in photos mode).
    public var depthCoverage: Double?

    public init(sharpness: Double, exposure: Double, depthCoverage: Double?) {
        self.sharpness = sharpness
        self.exposure = exposure
        self.depthCoverage = depthCoverage
    }

    public struct Thresholds: Sendable, Equatable {
        public var minSharpness: Double = 60
        public var exposureRange: ClosedRange<Double> = 0.22...0.85
        public var minDepthCoverage: Double = 0.55
        public init() {}
    }

    public func passes(_ t: Thresholds = Thresholds()) -> Bool {
        sharpness >= t.minSharpness && t.exposureRange.contains(exposure) && (depthCoverage.map { $0 >= t.minDepthCoverage } ?? true)
    }

    /// Measures an 8-bit grayscale image.
    public static func measure(luma: [UInt8], width: Int, height: Int, depthCoverage: Double?) -> FrameQuality {
        guard width >= 3, height >= 3, luma.count >= width * height else {
            return FrameQuality(sharpness: 0, exposure: 0, depthCoverage: depthCoverage)
        }
        var sum = 0.0
        for v in luma[0..<(width * height)] { sum += Double(v) }
        let exposure = sum / Double(width * height) / 255

        var lapSum = 0.0, lapSq = 0.0, n = 0.0
        for y in 1..<(height - 1) {
            let row = y * width
            for x in 1..<(width - 1) {
                let c = Double(luma[row + x])
                let l = Double(luma[row + x - 1]) + Double(luma[row + x + 1]) + Double(luma[row - width + x]) + Double(luma[row + width + x]) - 4 * c
                lapSum += l
                lapSq += l * l
                n += 1
            }
        }
        let mean = lapSum / n
        return FrameQuality(sharpness: lapSq / n - mean * mean, exposure: exposure, depthCoverage: depthCoverage)
    }
}
