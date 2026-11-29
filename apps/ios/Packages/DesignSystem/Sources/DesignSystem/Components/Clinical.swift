#if os(iOS)
import SwiftUI
import Core

/// A metric row with a pearl bar: "Corrugador ▬▬▬▬ 72%".
public struct MetricBar: View {
    let label: String
    let fraction: Double
    let valueText: String
    @Environment(\.nacrePalette) private var palette

    public init(_ label: String, fraction: Double, valueText: String) {
        self.label = label
        self.fraction = min(1, max(0, fraction))
        self.valueText = valueText
    }

    public var body: some View {
        HStack(spacing: 10) {
            Text(label).nacreFont(.callout).foregroundStyle(palette.textColor).frame(maxWidth: .infinity, alignment: .leading)
            GeometryReader { geo in
                ZStack(alignment: .leading) {
                    Capsule().fill(Color.white.opacity(palette.isDark ? 0.12 : 0)).overlay(Capsule().fill(Color(NacreTokens.Light.porcelain2).opacity(palette.isDark ? 0 : 1)))
                    Capsule().fill(NacreGradient.strong).frame(width: max(4, geo.size.width * fraction))
                }
            }
            .frame(width: 92, height: 5)
            Text(valueText).nacreFont(.captionEmphasis).monospacedDigit().foregroundStyle(palette.textColor).frame(width: 38, alignment: .trailing)
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(label)
        .accessibilityValue(valueText)
    }
}

/// A layer row: toggle, name, colour swatch and an opacity slider.
public struct LayerRow: View {
    let title: String
    let swatch: RGBA?
    let isAvailable: Bool
    @Binding var isOn: Bool
    @Binding var opacity: Double
    @Environment(\.nacrePalette) private var palette

    public init(_ title: String, swatch: RGBA?, isAvailable: Bool, isOn: Binding<Bool>, opacity: Binding<Double>) {
        self.title = title
        self.swatch = swatch
        self.isAvailable = isAvailable
        _isOn = isOn
        _opacity = opacity
    }

    public var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Toggle(isOn: $isOn) {
                HStack(spacing: 8) {
                    if let swatch { Circle().fill(Color(swatch)).frame(width: 10, height: 10) }
                    Text(title).nacreFont(.callout)
                    if !isAvailable { Pill(L10n.tr("common.coming_soon"), kind: .line) }
                }
            }
            .disabled(!isAvailable)
            if isOn && isAvailable {
                Slider(value: $opacity, in: 0...1) {
                    Text(L10n.tr("mirror.layer.opacity"))
                }
                .accessibilityValue("\(Int(opacity * 100))%")
            }
        }
        .foregroundStyle(palette.textColor)
    }
}

/// The scan's progress ring with the pearl gradient.
public struct ProgressRing: View {
    let progress: Double
    let lineWidth: CGFloat

    public init(progress: Double, lineWidth: CGFloat = 4) {
        self.progress = progress
        self.lineWidth = lineWidth
    }

    public var body: some View {
        ZStack {
            Circle().stroke(Color.white.opacity(0.08), lineWidth: lineWidth)
            Circle()
                .trim(from: 0, to: min(1, max(0, progress)))
                .stroke(AngularGradient(colors: (NacreTokens.Pearl.strong + [NacreTokens.Pearl.strong[0]]).map(Color.init), center: .center),
                        style: StrokeStyle(lineWidth: lineWidth, lineCap: .round))
                .rotationEffect(.degrees(-90))
                .animation(.easeOut(duration: 0.25), value: progress)
        }
        .accessibilityElement()
        .accessibilityLabel(L10n.tr("scan.progress"))
        .accessibilityValue("\(Int((progress * 100).rounded()))%")
    }
}

/// A numbered step for checklists (Emergency Assist).
public struct StepRow<Accessory: View>: View {
    let number: Int
    let title: String
    let subtitle: String?
    let done: Bool
    let accessory: Accessory
    @Environment(\.nacrePalette) private var palette

    public init(number: Int, title: String, subtitle: String?, done: Bool, @ViewBuilder accessory: () -> Accessory) {
        self.number = number
        self.title = title
        self.subtitle = subtitle
        self.done = done
        self.accessory = accessory()
    }

    public var body: some View {
        HStack(spacing: 12) {
            ZStack {
                Circle().fill(done ? Color(NacreTokens.Semantic.ok) : Color.white.opacity(0.1))
                if done {
                    IconView(.check, size: 13).foregroundStyle(.white)
                } else {
                    Text("\(number)").nacreFont(.captionEmphasis).foregroundStyle(palette.textColor)
                }
            }
            .frame(width: 26, height: 26)
            VStack(alignment: .leading, spacing: 2) {
                Text(title).nacreFont(.bodyEmphasis).foregroundStyle(palette.textColor)
                if let subtitle { Text(subtitle).nacreFont(.caption).foregroundStyle(palette.secondaryTextColor) }
            }
            Spacer(minLength: 8)
            accessory
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 12)
        .background(palette.surfaceColor, in: RoundedRectangle(cornerRadius: NacreTokens.Radius.control, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: NacreTokens.Radius.control, style: .continuous).strokeBorder(palette.lineColor, lineWidth: 1))
    }
}

/// A callout label for the AR mirror ("Frontal · relaxado").
public struct CalloutLabel: View {
    let title: String
    let subtitle: String?
    let accent: RGBA

    public init(title: String, subtitle: String?, accent: RGBA = NacreTokens.Anatomy.nerve) {
        self.title = title
        self.subtitle = subtitle
        self.accent = accent
    }

    public var body: some View {
        VStack(alignment: .leading, spacing: 1) {
            Text(title).nacreFont(.captionEmphasis).foregroundStyle(Color(accent))
            if let subtitle { Text(subtitle).nacreFont(.caption).foregroundStyle(Color(NacreTokens.Theatre.text)) }
        }
        .padding(.horizontal, 10)
        .padding(.vertical, 6)
        .background(Color.black.opacity(0.62), in: RoundedRectangle(cornerRadius: 8, style: .continuous))
        .accessibilityElement(children: .combine)
    }
}

/// Mandatory labels on simulated or estimated content (rule 18).
public struct EstimateWatermark: View {
    public enum Kind: Sendable { case simulation, anatomyProjection, estimatedScan }
    let kind: Kind

    public init(_ kind: Kind) { self.kind = kind }

    public var body: some View {
        Text(text)
            .nacreFont(.captionEmphasis)
            .padding(.horizontal, 10)
            .padding(.vertical, 4)
            .foregroundStyle(Color(NacreTokens.Light.ink))
            .background(NacreGradient.pearl(), in: Capsule())
            .accessibilityIdentifier("estimate-watermark")
    }

    private var text: String {
        switch kind {
        case .simulation: return L10n.tr("label.illustrative_simulation")
        case .anatomyProjection: return L10n.tr("label.anatomy_projection")
        case .estimatedScan: return L10n.tr("label.estimated_3d")
        }
    }
}

/// A row of check chips ("✓ Luz · ✓ 32 cm · ✓ Expressão neutra").
public struct CheckChip: View {
    let text: String
    let passed: Bool

    public init(_ text: String, passed: Bool) {
        self.text = text
        self.passed = passed
    }

    public var body: some View {
        HStack(spacing: 5) {
            IconView(passed ? .checkCircle : .warningCircle, size: 14)
            Text(text).nacreFont(.caption)
        }
        .padding(.horizontal, 10)
        .padding(.vertical, 6)
        .foregroundStyle(passed ? Color(NacreTokens.Theatre.text) : Color(NacreTokens.Semantic.warning))
        .background(Color.white.opacity(0.07), in: Capsule())
        .overlay(Capsule().strokeBorder(passed ? Color.white.opacity(0.1) : Color(NacreTokens.Semantic.warning).opacity(0.5), lineWidth: 1))
        .accessibilityElement(children: .combine)
        .accessibilityValue(passed ? L10n.tr("a11y.check.passed") : L10n.tr("a11y.check.attention"))
    }
}
#endif
