#if os(iOS)
import SwiftUI
import Core

/// A card: white on the clinic theme, raised dark on the theatre theme.
public struct NacreCard<Content: View>: View {
    let padding: CGFloat
    let content: Content
    @Environment(\.nacrePalette) private var palette

    public init(padding: CGFloat = 16, @ViewBuilder content: () -> Content) {
        self.padding = padding
        self.content = content()
    }

    public var body: some View {
        content
            .padding(padding)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(palette.surfaceColor, in: RoundedRectangle(cornerRadius: NacreTokens.Radius.card, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: NacreTokens.Radius.card, style: .continuous).strokeBorder(palette.lineColor, lineWidth: 1))
    }
}

/// Dark glass panel used over the camera (AR mirror, scan).
public struct GlassPanel<Content: View>: View {
    let padding: CGFloat
    let content: Content
    @Environment(\.accessibilityReduceTransparency) private var reduceTransparency

    public init(padding: CGFloat = 14, @ViewBuilder content: () -> Content) {
        self.padding = padding
        self.content = content()
    }

    public var body: some View {
        content
            .padding(padding)
            .background {
                RoundedRectangle(cornerRadius: NacreTokens.Radius.card, style: .continuous)
                    .fill(reduceTransparency ? AnyShapeStyle(Color(NacreTokens.Theatre.d2)) : AnyShapeStyle(.ultraThinMaterial))
                    .overlay(RoundedRectangle(cornerRadius: NacreTokens.Radius.card, style: .continuous).fill(Color.black.opacity(reduceTransparency ? 0 : 0.35)))
            }
            .overlay(RoundedRectangle(cornerRadius: NacreTokens.Radius.card, style: .continuous).strokeBorder(Color.white.opacity(0.08), lineWidth: 1))
            .environment(\.nacrePalette, .theatre)
            .environment(\.colorScheme, .dark)
    }
}

/// Small upper-case section label with an optional icon ("TRANSCRIÇÃO AO VIVO").
public struct SectionLabel: View {
    let title: String
    let icon: NacreIcon?
    @Environment(\.nacrePalette) private var palette

    public init(_ title: String, icon: NacreIcon? = nil) {
        self.title = title
        self.icon = icon
    }

    public var body: some View {
        HStack(spacing: 6) {
            if let icon { IconView(icon, size: 13) }
            OverlineText(title)
        }
        .foregroundStyle(palette.tertiaryTextColor)
        .accessibilityAddTraits(.isHeader)
    }
}

/// A small uppercase label (the overline style). The string itself is uppercased in the
/// interface language, so VoiceOver and the Dynamic Type audit read exactly what is shown.
public struct OverlineText: View {
    let text: String

    public init(_ text: String) {
        self.text = text
    }

    public var body: some View {
        Text(text.uppercased(with: Locale(identifier: MessageCatalog.current.locale))).nacreFont(.overline)
    }
}

/// Status pills (ok, warn, err, toxin, filler, ink, line).
public struct Pill: View {
    public enum Kind: Sendable { case ok, warn, err, toxin, filler, ink, line, pearl }

    let text: String
    let kind: Kind
    let icon: NacreIcon?
    @Environment(\.nacrePalette) private var palette

    public init(_ text: String, kind: Kind, icon: NacreIcon? = nil) {
        self.text = text
        self.kind = kind
        self.icon = icon
    }

    public var body: some View {
        HStack(spacing: 4) {
            if let icon { IconView(icon, size: 12) }
            Text(text).nacreFont(.captionEmphasis).lineLimit(1)
        }
        .padding(.horizontal, 9)
        .padding(.vertical, 4)
        .foregroundStyle(foreground)
        .background(background, in: Capsule())
        .overlay { if kind == .line { Capsule().strokeBorder(palette.lineColor, lineWidth: 1) } }
    }

    private var foreground: Color {
        let dark = palette.isDark
        switch kind {
        case .ok: return Color(dark ? NacreTokens.Semantic.ok : NacreTokens.AccessibleText.ok)
        case .warn: return Color(dark ? NacreTokens.Semantic.warning : NacreTokens.AccessibleText.warning)
        case .err: return Color(dark ? NacreTokens.Semantic.danger : NacreTokens.AccessibleText.danger)
        case .toxin: return Color(dark ? RGBA(hex: 0xB3A6F5) : NacreTokens.AccessibleText.toxin)
        case .filler: return Color(dark ? NacreTokens.Pearl.strong[2] : NacreTokens.AccessibleText.filler)
        case .ink: return Color(palette.primaryText)
        case .line: return palette.secondaryTextColor
        case .pearl: return Color(NacreTokens.Light.ink)
        }
    }

    private var background: AnyShapeStyle {
        let dark = palette.isDark
        switch kind {
        case .ok: return AnyShapeStyle(dark ? Color(NacreTokens.Semantic.ok).opacity(0.18) : Color(NacreTokens.Semantic.okBackground))
        case .warn: return AnyShapeStyle(dark ? Color(NacreTokens.Semantic.warning).opacity(0.2) : Color(NacreTokens.Semantic.warningBackground))
        case .err: return AnyShapeStyle(dark ? Color(NacreTokens.Semantic.danger).opacity(0.2) : Color(NacreTokens.Semantic.dangerBackground))
        case .toxin: return AnyShapeStyle(dark ? Color(NacreTokens.Clinical.toxin).opacity(0.22) : Color(NacreTokens.Clinical.toxinBackground))
        case .filler: return AnyShapeStyle(dark ? Color(NacreTokens.Clinical.filler).opacity(0.2) : Color(NacreTokens.Clinical.fillerBackground))
        case .ink: return AnyShapeStyle(Color(palette.primaryFill))
        case .line: return AnyShapeStyle(Color.clear)
        case .pearl: return AnyShapeStyle(NacreGradient.pearl())
        }
    }
}

public extension Pill.Kind {
    static func forProduct(_ kind: ProductKind) -> Pill.Kind {
        switch kind {
        case .toxin: return .toxin
        case .filler, .hyaluronidase: return .filler
        case .biostimulator: return .warn
        case .other: return .line
        }
    }
}

/// Pill tabs / segmented control ("TrueDepth · preciso | 1–3 fotos · estimado").
public struct SegmentedPills<Value: Hashable>: View {
    let options: [(Value, String)]
    @Binding var selection: Value
    @Environment(\.nacrePalette) private var palette
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    @Namespace private var namespace

    public init(_ options: [(Value, String)], selection: Binding<Value>) {
        self.options = options
        _selection = selection
    }

    public var body: some View {
        HStack(spacing: 4) {
            ForEach(options, id: \.0) { value, title in
                Button {
                    withAnimation(.snappy(duration: 0.22)) { selection = value }
                } label: {
                    Text(title)
                        .nacreFont(selection == value ? .captionEmphasis : .caption)
                        .lineLimit(dynamicTypeSize.isAccessibilitySize ? 3 : 1)
                        .minimumScaleFactor(dynamicTypeSize.isAccessibilitySize ? 1 : 0.8)
                        .frame(maxWidth: .infinity, minHeight: 36)
                        .padding(.horizontal, 8)
                        .foregroundStyle(selection == value ? palette.textColor : palette.secondaryTextColor)
                        .background {
                            if selection == value {
                                RoundedRectangle(cornerRadius: 10, style: .continuous)
                                    .fill(palette.isDark ? palette.surfaceRaisedColor : palette.surfaceColor)
                                    .matchedGeometryEffect(id: "selection", in: namespace)
                            }
                        }
                }
                .buttonStyle(.plain)
                .accessibilityAddTraits(selection == value ? [.isButton, .isSelected] : .isButton)
            }
        }
        .padding(4)
        .background(palette.isDark ? Color.white.opacity(0.05) : Color(NacreTokens.Light.porcelain2), in: RoundedRectangle(cornerRadius: 13, style: .continuous))
    }
}

/// A key/value row with a check icon, as in the structured record card.
public struct CheckRow<Trailing: View>: View {
    let title: String
    let checked: Bool
    let trailing: Trailing
    @Environment(\.nacrePalette) private var palette

    public init(_ title: String, checked: Bool = true, @ViewBuilder trailing: () -> Trailing) {
        self.title = title
        self.checked = checked
        self.trailing = trailing()
    }

    public var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 10) {
            IconView(checked ? .checkCircle : .warningCircle, size: 18)
                .foregroundStyle(checked ? palette.secondaryTextColor : Color(NacreTokens.Semantic.warning))
                .alignmentGuide(.firstTextBaseline) { $0[VerticalAlignment.center] + 5 }
            Text(title).nacreFont(.body).foregroundStyle(palette.textColor)
            Spacer(minLength: 8)
            trailing
        }
        .padding(.vertical, 8)
        .accessibilityElement(children: .combine)
    }
}
#endif
