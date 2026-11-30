import Foundation

/// Facial muscles shown by the AR Live Muscle Mirror, with the documented
/// mapping from ARKit blend shapes.
///
/// ARKit does not measure muscles: its 52 blend shapes describe surface
/// movement. Each muscle's activation is estimated as a weighted sum of the
/// blend shapes that its contraction produces (FACS action units), scaled by a
/// gain so that a full voluntary expression reads about 100 %:
///
///     activation = clamp(gain × Σ weightᵢ × blendShapeᵢ, 0, 1)
///
/// | Muscle (side)                    | FACS | Blend shapes (weight)                                          | Confidence |
/// |----------------------------------|------|----------------------------------------------------------------|------------|
/// | Corrugator supercilii (L/R)      | AU4  | browDown (1.0)                                                 | direct     |
/// | Procerus                         | AU4  | browDownL+R (0.3 each), noseSneerL+R (0.2 each)                | direct     |
/// | Frontalis                        | AU1+2| browInnerUp (0.5), browOuterUpL+R (0.25 each)                  | direct     |
/// | Orbicularis oculi (L/R)          | AU6/7| eyeSquint (0.5), cheekSquint (0.3), eyeBlink (0.2)             | direct     |
/// | Zygomaticus major (L/R)          | AU12 | mouthSmile (1.0)                                               | direct     |
/// | Zygomaticus minor / LLS (L/R)    | AU10 | mouthUpperUp (0.7), noseSneer (0.3)                            | direct     |
/// | Levator labii sup. alaeque nasi  | AU9  | noseSneer (1.0)                                                | direct     |
/// | Nasalis                          | AU9  | noseSneerL+R (0.5 each)                                        | direct     |
/// | Risorius (L/R)                   | AU20 | mouthStretch (0.6), mouthDimple (0.4)                          | direct     |
/// | Orbicularis oris                 | AU18/22/23/24/28 | mouthPucker (0.4), mouthFunnel (0.3), mouthPressL+R (0.075 each), mouthRollLower/Upper (0.075 each) | direct |
/// | Depressor anguli oris (L/R)      | AU15 | mouthFrown (1.0)                                               | direct     |
/// | Depressor labii inferioris (L/R) | AU16 | mouthLowerDown (1.0)                                           | direct     |
/// | Mentalis                         | AU17 | mouthShrugLower (0.7), mouthShrugUpper (0.3)                   | direct     |
/// | Masseter (L/R)                   | AU31 | mouthPressL+R (0.25 each), mouthClose (0.3), jawForward (0.2)  | indirect   |
/// | Platysma                         | AU21 | mouthStretchL+R (0.25 each), mouthFrownL+R (0.15 each), jawOpen (0.2) | indirect |
///
/// "Indirect" muscles have no surface signature of their own in ARKit (the
/// masseter clenches without moving the face much); the interface labels them
/// as an indirect estimate.
public struct Muscle: Sendable, Hashable, Identifiable {
    public enum Side: String, Sendable { case left, right, central }
    public enum Confidence: String, Sendable { case direct, indirect }

    /// Unique id including side ("corrugator.left").
    public var id: String
    /// Muscle id without side ("corrugator"); meters group by it.
    public var groupId: String
    public var side: Side
    /// Blend shape name → weight.
    public var inputs: [String: Float]
    public var gain: Float
    public var confidence: Confidence
    /// A point on the canonical neutral face (ARKit face-anchor space, metres;
    /// +x is the face's own left) where its callout attaches.
    public var anchor: [Float]

    public var labelKey: String { "muscle.\(groupId)" }
    public var actionKey: String { "muscle.\(groupId).action" }
}

public enum MuscleCatalog {
    static func pair(_ group: String, inputs: (String) -> [String: Float], gain: Float = 1.25, confidence: Muscle.Confidence = .direct,
                     anchor: [Float]) -> [Muscle] {
        [
            Muscle(id: "\(group).left", groupId: group, side: .left, inputs: inputs("Left"), gain: gain, confidence: confidence, anchor: anchor),
            Muscle(id: "\(group).right", groupId: group, side: .right, inputs: inputs("Right"), gain: gain, confidence: confidence,
                   anchor: [-anchor[0], anchor[1], anchor[2]]),
        ]
    }

    public static let all: [Muscle] = {
        var m: [Muscle] = []
        m += pair("corrugator", inputs: { ["browDown\($0)": 1.0] }, anchor: [0.018, 0.052, 0.054])
        m.append(Muscle(id: "procerus", groupId: "procerus", side: .central,
                        inputs: ["browDownLeft": 0.3, "browDownRight": 0.3, "noseSneerLeft": 0.2, "noseSneerRight": 0.2],
                        gain: 1.3, confidence: .direct, anchor: [0, 0.038, 0.06]))
        m.append(Muscle(id: "frontalis", groupId: "frontalis", side: .central,
                        inputs: ["browInnerUp": 0.5, "browOuterUpLeft": 0.25, "browOuterUpRight": 0.25],
                        gain: 1.25, confidence: .direct, anchor: [0.03, 0.082, 0.045]))
        m += pair("orbicularis_oculi", inputs: { ["eyeSquint\($0)": 0.5, "cheekSquint\($0)": 0.3, "eyeBlink\($0)": 0.2] }, anchor: [0.056, 0.026, 0.028])
        m += pair("zygomaticus_major", inputs: { ["mouthSmile\($0)": 1.0] }, anchor: [0.046, -0.018, 0.04])
        m += pair("zygomaticus_minor", inputs: { ["mouthUpperUp\($0)": 0.7, "noseSneer\($0)": 0.3] }, anchor: [0.03, -0.002, 0.052])
        m += pair("levator_labii_alaeque_nasi", inputs: { ["noseSneer\($0)": 1.0] }, anchor: [0.016, 0.012, 0.064])
        m.append(Muscle(id: "nasalis", groupId: "nasalis", side: .central, inputs: ["noseSneerLeft": 0.5, "noseSneerRight": 0.5],
                        gain: 1.25, confidence: .direct, anchor: [0, 0.022, 0.072]))
        m += pair("risorius", inputs: { ["mouthStretch\($0)": 0.6, "mouthDimple\($0)": 0.4] }, anchor: [0.05, -0.045, 0.032])
        m.append(Muscle(id: "orbicularis_oris", groupId: "orbicularis_oris", side: .central,
                        inputs: ["mouthPucker": 0.4, "mouthFunnel": 0.3, "mouthPressLeft": 0.075, "mouthPressRight": 0.075,
                                 "mouthRollLower": 0.075, "mouthRollUpper": 0.075],
                        gain: 1.3, confidence: .direct, anchor: [0, -0.045, 0.062]))
        m += pair("depressor_anguli_oris", inputs: { ["mouthFrown\($0)": 1.0] }, anchor: [0.03, -0.066, 0.046])
        m += pair("depressor_labii_inferioris", inputs: { ["mouthLowerDown\($0)": 1.0] }, anchor: [0.015, -0.068, 0.054])
        m.append(Muscle(id: "mentalis", groupId: "mentalis", side: .central, inputs: ["mouthShrugLower": 0.7, "mouthShrugUpper": 0.3],
                        gain: 1.3, confidence: .direct, anchor: [0, -0.086, 0.052]))
        m += pair("masseter", inputs: { _ in ["mouthPressLeft": 0.25, "mouthPressRight": 0.25, "mouthClose": 0.3, "jawForward": 0.2] },
                  gain: 1.4, confidence: .indirect, anchor: [0.066, -0.05, -0.01])
        m.append(Muscle(id: "platysma", groupId: "platysma", side: .central,
                        inputs: ["mouthStretchLeft": 0.25, "mouthStretchRight": 0.25, "mouthFrownLeft": 0.15, "mouthFrownRight": 0.15, "jawOpen": 0.2],
                        gain: 1.3, confidence: .indirect, anchor: [0.04, -0.11, 0.0]))
        return m
    }()

    public static var groupIds: [String] {
        var seen = Set<String>()
        return all.compactMap { seen.insert($0.groupId).inserted ? $0.groupId : nil }
    }

    public static func muscle(_ id: String) -> Muscle? { all.first { $0.id == id } }
}
