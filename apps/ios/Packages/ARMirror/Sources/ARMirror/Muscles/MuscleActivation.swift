import Foundation

/// The estimated activation of one muscle group (max of its sides).
public struct MuscleActivation: Sendable, Equatable, Identifiable {
    public var groupId: String
    /// 0…1.
    public var value: Float
    public var left: Float?
    public var right: Float?
    public var confidence: Muscle.Confidence

    public var id: String { groupId }
    public var percent: Int { Int((value * 100).rounded()) }
}

/// Turns blend shapes into smoothed muscle activations ("Músculos ativos agora").
public struct MuscleActivationEstimator: Sendable {
    /// Smoothing time constant (s): fast enough to follow expressions, slow
    /// enough that the meters do not flicker.
    public var timeConstant: Double = 0.12
    private var smoothed: [String: Float] = [:]
    private var lastTimestamp: Double?

    public init(timeConstant: Double = 0.12) {
        self.timeConstant = timeConstant
    }

    /// The raw (unsmoothed) activation of each muscle (by id with side).
    public static func raw(_ shapes: [String: Float]) -> [String: Float] {
        var out: [String: Float] = [:]
        for m in MuscleCatalog.all {
            var sum: Float = 0
            for (shape, weight) in m.inputs { sum += weight * (shapes[shape] ?? 0) }
            out[m.id] = min(1, max(0, sum * m.gain))
        }
        return out
    }

    public mutating func update(_ shapes: [String: Float], timestamp: Double) -> [MuscleActivation] {
        let raw = Self.raw(shapes)
        let alpha: Float
        if let last = lastTimestamp, timestamp > last {
            alpha = Float(1 - exp(-(timestamp - last) / timeConstant))
        } else {
            alpha = smoothed.isEmpty ? 1 : 0.5
        }
        lastTimestamp = timestamp
        for (id, v) in raw {
            let prev = smoothed[id] ?? v
            smoothed[id] = prev + (v - prev) * alpha
        }
        return Self.group(smoothed)
    }

    public mutating func reset() {
        smoothed = [:]
        lastTimestamp = nil
    }

    /// Groups sides; sorted by activation, strongest first.
    public static func group(_ values: [String: Float]) -> [MuscleActivation] {
        var groups: [String: MuscleActivation] = [:]
        for m in MuscleCatalog.all {
            let v = values[m.id] ?? 0
            var g = groups[m.groupId] ?? MuscleActivation(groupId: m.groupId, value: 0, left: nil, right: nil, confidence: m.confidence)
            switch m.side {
            case .left: g.left = v
            case .right: g.right = v
            case .central: break
            }
            g.value = max(g.value, v)
            groups[m.groupId] = g
        }
        return MuscleCatalog.groupIds.compactMap { groups[$0] }.sorted {
            $0.value != $1.value ? $0.value > $1.value : MuscleCatalog.groupIds.firstIndex(of: $0.groupId)! < MuscleCatalog.groupIds.firstIndex(of: $1.groupId)!
        }
    }
}

/// The expression guide (left panel): what to ask the patient to do, which
/// muscles it shows, and whether the patient is doing it now.
public struct GuidedExpression: Sendable, Hashable, Identifiable {
    public var id: String
    public var targetMuscles: [String]

    public var labelKey: String { "expression.\(id)" }
    public var explanationKey: String { "expression.\(id).explanation" }

    public static let threshold: Float = 0.35
    public static let neutralCeiling: Float = 0.15

    public static let all: [GuidedExpression] = [
        GuidedExpression(id: "neutral", targetMuscles: []),
        GuidedExpression(id: "frown", targetMuscles: ["corrugator", "procerus"]),
        GuidedExpression(id: "raise_brows", targetMuscles: ["frontalis"]),
        GuidedExpression(id: "smile", targetMuscles: ["zygomaticus_major", "orbicularis_oculi"]),
        GuidedExpression(id: "squeeze_eyes", targetMuscles: ["orbicularis_oculi"]),
        GuidedExpression(id: "scrunch_nose", targetMuscles: ["nasalis", "levator_labii_alaeque_nasi"]),
        GuidedExpression(id: "pucker", targetMuscles: ["orbicularis_oris", "mentalis"]),
        GuidedExpression(id: "sad_mouth", targetMuscles: ["depressor_anguli_oris", "platysma"]),
    ]

    /// 0…1: how well the current activations match this expression.
    public func score(_ activations: [MuscleActivation]) -> Float {
        let byId = Dictionary(uniqueKeysWithValues: activations.map { ($0.groupId, $0.value) })
        if targetMuscles.isEmpty {
            let peak = activations.map(\.value).max() ?? 0
            return max(0, 1 - peak / Self.neutralCeiling)
        }
        let values = targetMuscles.map { byId[$0] ?? 0 }
        return values.reduce(0, +) / Float(values.count)
    }

    public func isPerformed(_ activations: [MuscleActivation]) -> Bool {
        if targetMuscles.isEmpty { return (activations.map(\.value).max() ?? 0) < Self.neutralCeiling }
        return score(activations) >= Self.threshold
    }
}
