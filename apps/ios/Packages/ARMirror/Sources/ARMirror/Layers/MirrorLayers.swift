import Foundation
import Core
import Networking

/// The bottom layer switcher (Músculos, Vasos, Nervos, Pontos, Antes / depois).
public enum MirrorLayer: String, CaseIterable, Sendable, Identifiable {
    case muscles
    case vessels
    case nerves
    case points
    case beforeAfter = "before_after"

    public var id: String { rawValue }
    public var labelKey: String { "mirror.layer.\(rawValue)" }

    /// The licensed anatomy layers this entry renders (contracts.md §6).
    public var anatomyLayers: [AnatomyLayerID] {
        switch self {
        case .muscles: return [.muscles]
        case .vessels: return [.arteries, .veins]
        case .nerves: return [.nerves]
        case .points, .beforeAfter: return []
        }
    }

    public var defaultOpacity: Double {
        switch self {
        case .muscles: return 0.85
        case .vessels, .nerves: return 0.9
        case .points, .beforeAfter: return 1
        }
    }
}

public enum LayerAvailability: Equatable, Sendable {
    case available
    /// The engine or licensed asset is not installed: "Em breve" (rule 14).
    case comingSoon
    /// Built, but there is nothing to show for this patient (never "Em breve").
    case noData
    case loading
}

/// Decides each switcher entry's availability from installed packs and data.
public enum LayerAvailabilityRules {
    public static func availability(of layer: MirrorLayer, installed: Set<AnatomyLayerID>, plannedPoints: Int?,
                                    beforePhotos: Int?) -> LayerAvailability {
        switch layer {
        case .muscles, .vessels, .nerves:
            return layer.anatomyLayers.allSatisfy(installed.contains) ? .available : .comingSoon
        case .points:
            guard let plannedPoints else { return .loading }
            return plannedPoints > 0 ? .available : .noData
        case .beforeAfter:
            guard let beforePhotos else { return .loading }
            return beforePhotos > 0 ? .available : .noData
        }
    }
}

/// Binds points on the canonical face to the live ARKit mesh so they follow
/// expressions: each point attaches to its nearest vertex plus a fixed offset.
public struct SurfaceBinding: Sendable, Equatable {
    public var vertexIndex: Int
    public var offset: [Float]

    public static func bind(_ point: [Float], to vertices: [[Float]]) -> SurfaceBinding? {
        guard point.count == 3, !vertices.isEmpty else { return nil }
        var best = 0
        var bestD = Float.greatestFiniteMagnitude
        for (i, v) in vertices.enumerated() {
            let dx = v[0] - point[0], dy = v[1] - point[1], dz = v[2] - point[2]
            let d = dx * dx + dy * dy + dz * dz
            if d < bestD { bestD = d; best = i }
        }
        let v = vertices[best]
        return SurfaceBinding(vertexIndex: best, offset: [point[0] - v[0], point[1] - v[1], point[2] - v[2]])
    }

    /// The bound point on the current mesh (face-anchor space).
    public func position(on vertices: [[Float]]) -> [Float]? {
        guard vertexIndex < vertices.count else { return nil }
        let v = vertices[vertexIndex]
        return [v[0] + offset[0], v[1] + offset[1], v[2] + offset[2]]
    }
}

/// The developer-only UV diagnostic pattern: a checkerboard tinted by U (red)
/// and V (green) with a grid every 1/16, to verify texture mapping on the face
/// mesh before the licensed anatomy textures exist. Never shown to clinicians.
public enum UVDiagnosticPattern {
    public static func rgba(size: Int = 512) -> [UInt8] {
        var out = [UInt8](repeating: 255, count: size * size * 4)
        let cell = max(1, size / 16)
        for y in 0..<size {
            for x in 0..<size {
                let i = (y * size + x) * 4
                let u = Double(x) / Double(size - 1), v = Double(y) / Double(size - 1)
                let checker = ((x / cell) + (y / cell)) % 2 == 0
                let base: Double = checker ? 0.85 : 0.55
                let grid = x % cell == 0 || y % cell == 0
                out[i] = grid ? 20 : UInt8(min(255, (base * (0.4 + 0.6 * u)) * 255))
                out[i + 1] = grid ? 20 : UInt8(min(255, (base * (0.4 + 0.6 * v)) * 255))
                out[i + 2] = grid ? 20 : UInt8(base * 0.5 * 255)
                out[i + 3] = 255
            }
        }
        return out
    }
}
