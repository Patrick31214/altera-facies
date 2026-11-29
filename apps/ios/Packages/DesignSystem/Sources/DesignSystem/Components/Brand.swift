#if os(iOS)
import SwiftUI
import Core

/// The logo: two facing profiles forming a vase (docs/design/brand/logo.svg),
/// left profile in ink (or light on dark), right one in the pearl gradient.
public struct LogoMark: View {
    let size: CGFloat
    @Environment(\.nacrePalette) private var palette

    public init(size: CGFloat = 28) { self.size = size }

    public var body: some View {
        ZStack {
            ProfileShape().stroke(palette.isDark ? Color(NacreTokens.Theatre.text) : Color(NacreTokens.Light.ink),
                                  style: StrokeStyle(lineWidth: 2.7 * size / 48, lineCap: .round, lineJoin: .round))
            ProfileShape().scale(x: -1, y: 1)
                .stroke(NacreGradient.logo, style: StrokeStyle(lineWidth: 2.7 * size / 48, lineCap: .round, lineJoin: .round))
        }
        .frame(width: size, height: size)
        .accessibilityHidden(true)
    }
}

/// One profile from the logo's SVG path, in a 48×48 box.
struct ProfileShape: Shape {
    func path(in rect: CGRect) -> Path {
        let s = min(rect.width, rect.height) / 48
        func pt(_ x: CGFloat, _ y: CGFloat) -> CGPoint { CGPoint(x: rect.minX + x * s, y: rect.minY + y * s) }
        var p = Path()
        p.move(to: pt(7, 3.5))
        p.addCurve(to: pt(17.6, 13.2), control1: pt(12.2, 4.6), control2: pt(16.6, 8.2))
        p.addCurve(to: pt(17.2, 16.7), control1: pt(17.9, 14.7), control2: pt(16.9, 15.6))
        p.addCurve(to: pt(21.6, 23.8), control1: pt(18.1, 19.5), control2: pt(21.3, 21.9))
        p.addCurve(to: pt(18.7, 26.4), control1: pt(21.8, 25.1), control2: pt(19.7, 25.6))
        p.addCurve(to: pt(20.2, 29.8), control1: pt(19.4, 27.6), control2: pt(20.6, 28.5))
        p.addCurve(to: pt(18.6, 31.6), control1: pt(19.9, 30.8), control2: pt(18.6, 30.9))
        p.addCurve(to: pt(20, 34.1), control1: pt(18.6, 32.4), control2: pt(20.3, 32.9))
        p.addCurve(to: pt(17.8, 36.9), control1: pt(19.7, 35.3), control2: pt(17.8, 35.7))
        p.addCurve(to: pt(18.6, 41.7), control1: pt(17.8, 38.3), control2: pt(19.4, 39.7))
        p.addCurve(to: pt(7.5, 45.1), control1: pt(17.6, 43.9), control2: pt(13, 44.7))
        return p
    }
}

/// The wordmark: the brand name in Cardo with the second word in italic.
public struct Wordmark: View {
    let brand: BrandConfig
    let style: NacreTextStyle
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize

    public init(_ brand: BrandConfig, style: NacreTextStyle = .title) {
        self.brand = brand
        self.style = style
    }

    public var body: some View {
        let parts = brand.wordmark
        let regular = Text(parts.regular).font(NacreFonts.font(style, dynamicTypeSize: dynamicTypeSize))
        Group {
            if let italic = parts.italic {
                Text("\(regular) \(Text(italic).font(NacreFonts.font(.titleItalic, dynamicTypeSize: dynamicTypeSize)))")
            } else {
                regular
            }
        }
        .accessibilityLabel(brand.name)
        .accessibilityAddTraits(.isHeader)
    }
}

/// A title with an italic emphasis part ("Bom dia, *Dra. Marina*").
public struct EmphasisTitle: View {
    let lead: String
    let emphasis: String?
    let style: NacreTextStyle
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize

    public init(_ lead: String, emphasis: String?, style: NacreTextStyle = .title) {
        self.lead = lead
        self.emphasis = emphasis
        self.style = style
    }

    public var body: some View {
        let leadText = Text(lead).font(NacreFonts.font(style, dynamicTypeSize: dynamicTypeSize))
        Group {
            if let emphasis {
                Text("\(leadText)\(Text(emphasis).font(NacreFonts.font(.titleItalic, dynamicTypeSize: dynamicTypeSize)))")
            } else {
                leadText
            }
        }
        .accessibilityAddTraits(.isHeader)
    }
}

/// Initials avatar ("HD").
public struct InitialsAvatar: View {
    let name: String
    let size: CGFloat
    @Environment(\.nacrePalette) private var palette

    public init(_ name: String, size: CGFloat = 36) {
        self.name = name
        self.size = size
    }

    public var body: some View {
        Text(Formatting.initials(name))
            .nacreFont(.captionEmphasis)
            .foregroundStyle(Color(NacreTokens.Light.ink))
            .frame(width: size, height: size)
            .background(NacreGradient.pearl(), in: Circle())
            .accessibilityHidden(true)
    }
}

/// A chat bubble: incoming, outgoing, or an automatic AI message with its label.
public struct ChatBubble: View {
    public enum Role: Sendable { case incoming, outgoing, ai }
    let text: String
    let role: Role
    @Environment(\.nacrePalette) private var palette

    public init(_ text: String, role: Role) {
        self.text = text
        self.role = role
    }

    public var body: some View {
        HStack {
            if role == .outgoing { Spacer(minLength: 48) }
            VStack(alignment: .leading, spacing: 4) {
                if role == .ai {
                    Text(L10n.tr("chat.ai_label")).nacreFont(.caption).foregroundStyle(palette.tertiaryTextColor)
                }
                Text(text).nacreFont(.body).foregroundStyle(palette.textColor).textSelection(.enabled)
            }
            .padding(.horizontal, 14)
            .padding(.vertical, 10)
            .background(background, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: 16, style: .continuous).strokeBorder(palette.lineColor.opacity(role == .outgoing ? 0 : 1), lineWidth: 1))
            if role != .outgoing { Spacer(minLength: 48) }
        }
        .accessibilityElement(children: .combine)
    }

    private var background: Color {
        switch role {
        case .outgoing: return palette.isDark ? palette.surfaceRaisedColor : Color(NacreTokens.Light.porcelain2)
        case .incoming, .ai: return palette.surfaceColor
        }
    }
}

/// A quick-reply chip ("Quem precisa de retorno?").
public struct ChipButton: View {
    let title: String
    let action: () -> Void
    @Environment(\.nacrePalette) private var palette

    public init(_ title: String, action: @escaping () -> Void) {
        self.title = title
        self.action = action
    }

    public var body: some View {
        Button(action: action) {
            Text(title)
                .nacreFont(.captionEmphasis)
                .padding(.horizontal, 12)
                .padding(.vertical, 8)
                .frame(minHeight: 34)
                .foregroundStyle(palette.textColor)
                .background(palette.isDark ? palette.surfaceRaisedColor : palette.surfaceColor, in: Capsule())
                .overlay(Capsule().strokeBorder(palette.lineColor, lineWidth: 1))
        }
        .buttonStyle(.plain)
    }
}

/// A wrapping horizontal layout for chips.
public struct FlowLayout: Layout {
    let spacing: CGFloat

    public init(spacing: CGFloat = 8) { self.spacing = spacing }

    public func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let width = proposal.width ?? .infinity
        var x: CGFloat = 0, y: CGFloat = 0, rowHeight: CGFloat = 0, maxX: CGFloat = 0
        for s in subviews {
            let size = s.sizeThatFits(.unspecified)
            if x > 0, x + size.width > width {
                x = 0
                y += rowHeight + spacing
                rowHeight = 0
            }
            x += size.width + spacing
            maxX = max(maxX, x - spacing)
            rowHeight = max(rowHeight, size.height)
        }
        return CGSize(width: min(maxX, width), height: y + rowHeight)
    }

    public func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        var x = bounds.minX, y = bounds.minY, rowHeight: CGFloat = 0
        for s in subviews {
            let size = s.sizeThatFits(.unspecified)
            if x > bounds.minX, x + size.width > bounds.maxX {
                x = bounds.minX
                y += rowHeight + spacing
                rowHeight = 0
            }
            s.place(at: CGPoint(x: x, y: y), proposal: ProposedViewSize(size))
            x += size.width + spacing
            rowHeight = max(rowHeight, size.height)
        }
    }
}
#endif
