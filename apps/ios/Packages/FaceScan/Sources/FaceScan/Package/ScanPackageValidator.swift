import Foundation
import Core

/// Checks a package against contracts.md §5, before writing (in memory) and
/// after writing (reading the ZIP back). The same rules gate the upload.
public enum ScanPackageValidator {
    public enum Issue: Error, Sendable, Equatable, CustomStringConvertible {
        case wrongFormat(String)
        case wrongVersion(Int)
        case frameCount(Int)
        case subjectRef
        case frameIndex(Int)
        case path(String)
        case missingEntry(String)
        case wrongMethod(String, expected: UInt16)
        case notAnImage(String)
        case imageSizeMismatch(Int, expected: String, found: String)
        case depth(Int, String)
        case face(Int, String)
        case expressionCheck
        case tooLarge(Int64)
        case unreadable(String)

        public var description: String {
            switch self {
            case .wrongFormat(let f): return "format must be \"afscan\" (found \(f))"
            case .wrongVersion(let v): return "version must be 1 (found \(v))"
            case .frameCount(let n): return "invalid frame count \(n)"
            case .subjectRef: return "subjectRef must be an opaque id"
            case .frameIndex(let i): return "frame index \(i) out of sequence"
            case .path(let p): return "unexpected path \(p)"
            case .missingEntry(let p): return "missing entry \(p)"
            case .wrongMethod(let p, let m): return "\(p) must use ZIP method \(m)"
            case .notAnImage(let p): return "\(p) is not JPEG or HEIC"
            case .imageSizeMismatch(let i, let e, let f): return "frame \(i) image is \(f), face.json says \(e)"
            case .depth(let i, let why): return "frame \(i) depth: \(why)"
            case .face(let i, let why): return "frame \(i) face.json: \(why)"
            case .expressionCheck: return "expressionCheck is required in truedepth mode"
            case .tooLarge(let s): return "package is \(s) bytes (limit 150 MB)"
            case .unreadable(let why): return "unreadable package: \(why)"
            }
        }
    }

    public enum Failure: Error, Equatable {
        case invalid(Issue)
    }

    static let subjectRefAllowed = CharacterSet.alphanumerics.union(CharacterSet(charactersIn: "_-:."))

    /// Validates the manifest and frames before anything is written.
    public static func validate(manifest m: ScanManifest, frames: [CapturedFrame]) -> [Issue] {
        var issues = validateManifest(m)
        for (i, f) in frames.enumerated() {
            issues += validateFace(f.face, index: i, mode: m.mode)
            if !(isJPEG(f.color.data) || isHEIC(f.color.data)) { issues.append(.notAnImage(m.frames[safe: i]?.color ?? "\(i)")) }
            if f.color.width != f.face.imageWidth || f.color.height != f.face.imageHeight {
                issues.append(.imageSizeMismatch(i, expected: "\(f.face.imageWidth)x\(f.face.imageHeight)", found: "\(f.color.width)x\(f.color.height)"))
            }
            if m.mode == .truedepth {
                guard let d = f.depth else { issues.append(.depth(i, "missing")); continue }
                if d.width != f.face.depthWidth || d.height != f.face.depthHeight { issues.append(.depth(i, "size differs from face.json")) }
            } else if f.depth != nil {
                issues.append(.depth(i, "photos mode has no depth"))
            }
        }
        return issues
    }

    static func validateManifest(_ m: ScanManifest) -> [Issue] {
        var issues: [Issue] = []
        if m.format != ScanPackageFormat.format { issues.append(.wrongFormat(m.format)) }
        if m.version != ScanPackageFormat.version { issues.append(.wrongVersion(m.version)) }
        let maxFrames = m.mode == .photos ? ScanPackageFormat.photosModeMaxFrames : ScanPackageFormat.maxFrames
        if m.frames.isEmpty || m.frames.count > maxFrames { issues.append(.frameCount(m.frames.count)) }
        if m.subjectRef.count < 4 || m.subjectRef.count > 128 || m.subjectRef.unicodeScalars.contains(where: { !subjectRefAllowed.contains($0) }) {
            issues.append(.subjectRef)
        }
        if m.mode == .truedepth, m.expressionCheck == nil { issues.append(.expressionCheck) }
        for (i, f) in m.frames.enumerated() {
            if f.index != i { issues.append(.frameIndex(f.index)) }
            if f.color != ScanPackageFormat.colorPath(i, ext: "jpg") && f.color != ScanPackageFormat.colorPath(i, ext: "heic") { issues.append(.path(f.color)) }
            if f.face != ScanPackageFormat.facePath(i) { issues.append(.path(f.face)) }
            switch m.mode {
            case .truedepth: if f.depth != ScanPackageFormat.depthPath(i) { issues.append(.path(f.depth ?? "null")) }
            case .photos: if f.depth != nil { issues.append(.depth(i, "must be null in photos mode")) }
            }
            if !f.yawDeg.isFinite || !f.pitchDeg.isFinite || !f.timestamp.isFinite { issues.append(.face(i, "non-finite pose")) }
        }
        return issues
    }

    static func validateFace(_ f: FaceFrameMetadata, index i: Int, mode: ScanMode) -> [Issue] {
        var issues: [Issue] = []
        if f.imageWidth <= 0 || f.imageHeight <= 0 { issues.append(.face(i, "image size")) }
        func checkK(_ k: [Float]?, _ name: String, required: Bool) {
            guard let k else { if required { issues.append(.face(i, "\(name) missing")) }; return }
            guard k.count == 9, k[1] == 0, k[3] == 0, k[6] == 0, k[7] == 0, k[8] == 1, k[0] > 0, k[4] > 0, k.allSatisfy(\.isFinite) else {
                issues.append(.face(i, "\(name) must be [fx,0,cx,0,fy,cy,0,0,1]"))
                return
            }
        }
        func checkT(_ t: [Float]?, _ name: String, required: Bool) {
            guard let t else { if required { issues.append(.face(i, "\(name) missing")) }; return }
            if t.count != 16 || !t.allSatisfy(\.isFinite) || abs(t[15] - 1) > 1e-4 { issues.append(.face(i, "\(name) must be 16 column-major floats")) }
        }
        let arkit = mode == .truedepth
        checkK(f.cameraIntrinsics, "cameraIntrinsics", required: arkit)
        checkT(f.cameraTransform, "cameraTransform", required: arkit)
        checkT(f.faceTransform, "faceTransform", required: arkit)
        if let v = f.faceVertices {
            if v.count != ScanPackageFormat.faceVertexCount || v.contains(where: { $0.count != 3 || !$0.allSatisfy(\.isFinite) }) {
                issues.append(.face(i, "faceVertices must be 1220 [x,y,z]"))
            }
        } else if arkit { issues.append(.face(i, "faceVertices missing")) }
        if let b = f.blendShapes {
            if Set(b.keys) != Set(ScanPackageFormat.blendShapeNames) { issues.append(.face(i, "blendShapes must hold all 52 ARKit names")) }
        } else if arkit { issues.append(.face(i, "blendShapes missing")) }
        if arkit {
            guard let w = f.depthWidth, let h = f.depthHeight, w > 0, h > 0 else {
                issues.append(.face(i, "depth size missing"))
                return issues
            }
            checkK(f.depthIntrinsics, "depthIntrinsics", required: true)
            if let dk = f.depthIntrinsics, let ck = f.cameraIntrinsics, dk.count == 9, ck.count == 9 {
                // depthIntrinsics are the colour intrinsics scaled to the depth resolution.
                let sx = Float(w) / Float(f.imageWidth), sy = Float(h) / Float(f.imageHeight)
                if abs(dk[0] - ck[0] * sx) > max(0.5, ck[0] * sx * 0.01) || abs(dk[4] - ck[4] * sy) > max(0.5, ck[4] * sy * 0.01) {
                    issues.append(.face(i, "depthIntrinsics are not scaled from cameraIntrinsics"))
                }
            }
        } else if f.depthWidth != nil || f.depthIntrinsics != nil {
            issues.append(.face(i, "photos mode has no depth fields"))
        }
        return issues
    }

    /// Validates a written package file end to end.
    public static func validate(fileAt url: URL) -> [Issue] {
        do {
            let size = ((try FileManager.default.attributesOfItem(atPath: url.path))[.size] as? NSNumber)?.int64Value ?? 0
            if size > ScanPackageFormat.maxBytes { return [.tooLarge(size)] }
            let zip = try ZipReader(url: url)
            guard let manifestEntry = zip.entry("manifest.json") else { return [.missingEntry("manifest.json")] }
            var issues: [Issue] = []
            if manifestEntry.method != 8 { issues.append(.wrongMethod("manifest.json", expected: 8)) }
            let manifest = try JSONCoding.makeDecoder().decode(ScanManifest.self, from: try zip.read("manifest.json"))
            issues += validateManifest(manifest)
            let expected = Set(["manifest.json"] + manifest.frames.flatMap { [$0.color, $0.face] + ($0.depth.map { [$0] } ?? []) })
            for e in zip.entries where !expected.contains(e.name) { issues.append(.path(e.name)) }
            for (i, frame) in manifest.frames.enumerated() {
                guard let colorEntry = zip.entry(frame.color) else { issues.append(.missingEntry(frame.color)); continue }
                if colorEntry.method != 0 { issues.append(.wrongMethod(frame.color, expected: 0)) }
                let color = try zip.read(frame.color)
                guard let faceEntry = zip.entry(frame.face) else { issues.append(.missingEntry(frame.face)); continue }
                if faceEntry.method != 8 { issues.append(.wrongMethod(frame.face, expected: 8)) }
                let face = try JSONCoding.makeDecoder().decode(FaceFrameMetadata.self, from: try zip.read(frame.face))
                issues += validateFace(face, index: i, mode: manifest.mode)
                if isJPEG(color) {
                    if let dims = jpegDimensions(color), dims != (face.imageWidth, face.imageHeight) {
                        issues.append(.imageSizeMismatch(i, expected: "\(face.imageWidth)x\(face.imageHeight)", found: "\(dims.0)x\(dims.1)"))
                    }
                } else if !isHEIC(color) {
                    issues.append(.notAnImage(frame.color))
                }
                if let depthPath = frame.depth {
                    guard let depthEntry = zip.entry(depthPath) else { issues.append(.missingEntry(depthPath)); continue }
                    if depthEntry.method != 8 { issues.append(.wrongMethod(depthPath, expected: 8)) }
                    let expectedBytes = (face.depthWidth ?? 0) * (face.depthHeight ?? 0) * 4
                    if depthEntry.uncompressedSize != expectedBytes { issues.append(.depth(i, "byte size \(depthEntry.uncompressedSize) ≠ \(expectedBytes)")) }
                    _ = try zip.read(depthPath)
                }
            }
            return issues
        } catch let e as ScanPackageValidator.Issue {
            return [e]
        } catch {
            return [.unreadable(String(describing: error))]
        }
    }

    static func isJPEG(_ d: Data) -> Bool {
        d.count > 3 && d[d.startIndex] == 0xFF && d[d.startIndex + 1] == 0xD8 && d[d.startIndex + 2] == 0xFF
    }

    static func isHEIC(_ d: Data) -> Bool {
        guard d.count > 12 else { return false }
        let box = String(decoding: d[(d.startIndex + 4)..<(d.startIndex + 12)], as: UTF8.self)
        return box == "ftypheic" || box == "ftypheix" || box == "ftypmif1" || box == "ftyphevc"
    }

    /// Width and height from the JPEG SOF marker (pixels as stored).
    static func jpegDimensions(_ d: Data) -> (Int, Int)? {
        let b = [UInt8](d)
        var i = 2
        while i + 9 < b.count {
            guard b[i] == 0xFF else { return nil }
            let marker = b[i + 1]
            if marker == 0xD8 || marker == 0x01 || (0xD0...0xD7).contains(marker) { i += 2; continue }
            let len = Int(b[i + 2]) << 8 | Int(b[i + 3])
            if (0xC0...0xCF).contains(marker), marker != 0xC4, marker != 0xC8, marker != 0xCC {
                let h = Int(b[i + 5]) << 8 | Int(b[i + 6])
                let w = Int(b[i + 7]) << 8 | Int(b[i + 8])
                return (w, h)
            }
            i += 2 + len
        }
        return nil
    }
}

extension Array {
    subscript(safe i: Int) -> Element? { indices.contains(i) ? self[i] : nil }
}
