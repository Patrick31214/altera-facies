#if os(iOS)
import SwiftUI

/// Buttons as drawn in the mockups: primary (ink), ghost, nacre (pearl
/// gradient), danger (signal) and the small variants.
public struct NacreButtonStyle: ButtonStyle {
    public enum Kind: Sendable { case primary, ghost, nacre, danger, glass }
    public enum Size: Sendable { case regular, small }

    let kind: Kind
    let size: Size
    let fullWidth: Bool
    @Environment(\.nacrePalette) private var palette
    @Environment(\.isEnabled) private var isEnabled

    public init(_ kind: Kind = .primary, size: Size = .regular, fullWidth: Bool = false) {
        self.kind = kind
        self.size = size
        self.fullWidth = fullWidth
    }

    public func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .nacreFont(size == .small ? .captionEmphasis : .button)
            .lineLimit(2)
            .multilineTextAlignment(.center)
            .padding(.horizontal, size == .small ? 12 : 18)
            .padding(.vertical, size == .small ? 7 : 14)
            .frame(maxWidth: fullWidth ? .infinity : nil, minHeight: size == .small ? 32 : NacreTokens.minTouchTarget)
            .foregroundStyle(foreground)
            .background(background)
            .clipShape(RoundedRectangle(cornerRadius: size == .small ? 10 : NacreTokens.Radius.control, style: .continuous))
            .overlay {
                if kind == .ghost || kind == .glass {
                    RoundedRectangle(cornerRadius: size == .small ? 10 : NacreTokens.Radius.control, style: .continuous)
                        .strokeBorder(palette.lineColor, lineWidth: 1)
                }
            }
            .opacity(isEnabled ? (configuration.isPressed ? 0.82 : 1) : 0.45)
            .scaleEffect(configuration.isPressed ? 0.985 : 1)
            .animation(.easeOut(duration: 0.12), value: configuration.isPressed)
            .contentShape(Rectangle())
    }

    private var foreground: Color {
        switch kind {
        case .primary: return Color(palette.primaryText)
        case .ghost, .glass: return palette.textColor
        case .nacre: return Color(NacreTokens.Light.ink)
        case .danger: return .white
        }
    }

    @ViewBuilder private var background: some View {
        switch kind {
        case .primary: Color(palette.primaryFill)
        case .ghost: palette.surfaceColor.opacity(palette.isDark ? 0.0 : 1)
        case .glass: Color.white.opacity(0.08)
        case .nacre: NacreGradient.pearl()
        case .danger: Color(NacreTokens.Semantic.danger)
        }
    }
}

public extension ButtonStyle where Self == NacreButtonStyle {
    static func nacre(_ kind: NacreButtonStyle.Kind = .primary, size: NacreButtonStyle.Size = .regular, fullWidth: Bool = false) -> NacreButtonStyle {
        NacreButtonStyle(kind, size: size, fullWidth: fullWidth)
    }
}

/// A label with an optional leading icon, for buttons.
public struct IconLabel: View {
    let title: String
    let icon: NacreIcon?

    public init(_ title: String, icon: NacreIcon? = nil) {
        self.title = title
        self.icon = icon
    }

    public var body: some View {
        HStack(spacing: 8) {
            if let icon { IconView(icon, size: 16) }
            Text(title)
        }
    }
}

/// A round icon-only button with an accessible label (toolbar actions).
public struct CircleIconButton: View {
    let icon: NacreIcon
    let label: String
    let action: () -> Void
    @Environment(\.nacrePalette) private var palette

    public init(_ icon: NacreIcon, label: String, action: @escaping () -> Void) {
        self.icon = icon
        self.label = label
        self.action = action
    }

    public var body: some View {
        Button(action: action) {
            IconView(icon, size: 18)
                .frame(width: NacreTokens.minTouchTarget, height: NacreTokens.minTouchTarget)
                .foregroundStyle(palette.textColor)
                .contentShape(Circle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(label)
    }
}
#endif
