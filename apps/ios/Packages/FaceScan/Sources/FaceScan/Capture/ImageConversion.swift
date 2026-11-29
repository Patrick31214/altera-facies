#if os(iOS)
import Foundation
import CoreImage
import CoreVideo
import ImageIO
import AVFoundation
import UIKit

/// Pixel-buffer helpers shared by the ARKit and Vision sources.
enum ImageConversion {
    // CIContext is thread-safe (Core Image docs); it is shared across capture queues.
    nonisolated(unsafe) static let context = CIContext(options: [.cacheIntermediates: false])
    nonisolated(unsafe) static let sRGB = CGColorSpace(name: CGColorSpace.sRGB)!

    static func cgOrientation(_ r: UprightRotation) -> CGImagePropertyOrientation {
        switch r {
        case .none: return .up
        case .clockwise: return .right
        case .halfTurn: return .down
        case .counterClockwise: return .left
        }
    }

    /// The rotation that makes ARKit's landscape sensor image upright for the
    /// current interface orientation.
    @MainActor
    static func currentUprightRotation() -> UprightRotation {
        let orientation = UIApplication.shared.connectedScenes.compactMap { ($0 as? UIWindowScene)?.interfaceOrientation }.first ?? .portrait
        switch orientation {
        case .portrait: return .clockwise
        case .portraitUpsideDown: return .counterClockwise
        case .landscapeLeft: return .halfTurn
        case .landscapeRight: return .none
        default: return .clockwise
        }
    }

    /// JPEG (quality 0.92, sRGB) with the rotation applied to the pixels.
    static func uprightJPEG(_ buffer: CVPixelBuffer, rotation: UprightRotation, quality: Double = ScanPackageFormat.minJPEGQuality) -> EncodedImage? {
        let image = CIImage(cvPixelBuffer: buffer).oriented(cgOrientation(rotation))
        let options: [CIImageRepresentationOption: Any] = [
            CIImageRepresentationOption(rawValue: kCGImageDestinationLossyCompressionQuality as String): quality,
        ]
        guard let data = context.jpegRepresentation(of: image, colorSpace: sRGB, options: options) else { return nil }
        return EncodedImage(data: data, format: .jpeg, width: Int(image.extent.width), height: Int(image.extent.height))
    }

    /// Depth in metres (NaN where invalid), rotated upright.
    static func depthMap(_ depthData: AVDepthData, rotation: UprightRotation) -> DepthMap? {
        let converted = depthData.depthDataType == kCVPixelFormatType_DepthFloat32 ? depthData : depthData.converting(toDepthDataType: kCVPixelFormatType_DepthFloat32)
        let buffer = converted.depthDataMap
        CVPixelBufferLockBaseAddress(buffer, .readOnly)
        defer { CVPixelBufferUnlockBaseAddress(buffer, .readOnly) }
        let width = CVPixelBufferGetWidth(buffer), height = CVPixelBufferGetHeight(buffer)
        let rowBytes = CVPixelBufferGetBytesPerRow(buffer)
        guard let base = CVPixelBufferGetBaseAddress(buffer) else { return nil }
        var values = [Float](repeating: .nan, count: width * height)
        for y in 0..<height {
            let row = base.advanced(by: y * rowBytes).assumingMemoryBound(to: Float32.self)
            for x in 0..<width {
                let v = row[x]
                values[y * width + x] = (v.isFinite && v > 0) ? v : .nan
            }
        }
        let rotated = rotation.rotate(values, width: width, height: height)
        let (rw, rh) = rotation.rotatedSize(width: width, height: height)
        return DepthMap(width: rw, height: rh, values: rotated)
    }

    /// A small grayscale copy of the central region of the luma plane, for
    /// sharpness and exposure checks.
    static func centralLuma(_ buffer: CVPixelBuffer, sampleWidth: Int = 160, sampleHeight: Int = 160) -> (luma: [UInt8], width: Int, height: Int)? {
        CVPixelBufferLockBaseAddress(buffer, .readOnly)
        defer { CVPixelBufferUnlockBaseAddress(buffer, .readOnly) }
        let planar = CVPixelBufferIsPlanar(buffer)
        let width = planar ? CVPixelBufferGetWidthOfPlane(buffer, 0) : CVPixelBufferGetWidth(buffer)
        let height = planar ? CVPixelBufferGetHeightOfPlane(buffer, 0) : CVPixelBufferGetHeight(buffer)
        let rowBytes = planar ? CVPixelBufferGetBytesPerRowOfPlane(buffer, 0) : CVPixelBufferGetBytesPerRow(buffer)
        guard let base = planar ? CVPixelBufferGetBaseAddressOfPlane(buffer, 0) : CVPixelBufferGetBaseAddress(buffer) else { return nil }
        let isBGRA = !planar && CVPixelBufferGetPixelFormatType(buffer) == kCVPixelFormatType_32BGRA
        // Central half of the image, where the guided face sits.
        let x0 = width / 4, y0 = height / 4, rw = width / 2, rh = height / 2
        guard rw > 0, rh > 0 else { return nil }
        var out = [UInt8](repeating: 0, count: sampleWidth * sampleHeight)
        let bytes = base.assumingMemoryBound(to: UInt8.self)
        for sy in 0..<sampleHeight {
            let y = y0 + sy * rh / sampleHeight
            for sx in 0..<sampleWidth {
                let x = x0 + sx * rw / sampleWidth
                if isBGRA {
                    let p = bytes + y * rowBytes + x * 4
                    // BT.601 luma in fixed point; split up so the type checker stays fast.
                    let red: Int = Int(p[2]) * 77
                    let green: Int = Int(p[1]) * 150
                    let blue: Int = Int(p[0]) * 29
                    let luma: Int = (red + green + blue) >> 8
                    out[sy * sampleWidth + sx] = UInt8(luma)
                } else {
                    out[sy * sampleWidth + sx] = bytes[y * rowBytes + x]
                }
            }
        }
        return (out, sampleWidth, sampleHeight)
    }

    /// The device model identifier ("iPhone16,1").
    static var deviceModelIdentifier: String {
        var info = utsname()
        uname(&info)
        return withUnsafeBytes(of: &info.machine) { raw in
            String(decoding: raw.prefix { $0 != 0 }, as: UTF8.self)
        }
    }
}
#endif
