#if os(iOS)
import SwiftUI

public extension Color {
    init(_ rgba: RGBA) {
        self.init(.sRGB, red: rgba.r, green: rgba.g, blue: rgba.b, opacity: rgba.a)
    }
}

public extension NacrePalette {
    var backgroundColor: Color { Color(background) }
    var surfaceColor: Color { Color(surface) }
    var surfaceRaisedColor: Color { Color(surfaceRaised) }
    var lineColor: Color { Color(line) }
    var textColor: Color { Color(text) }
    var secondaryTextColor: Color { Color(textSecondary) }
    var tertiaryTextColor: Color { Color(textTertiary) }
    var colorScheme: ColorScheme { isDark ? .dark : .light }
}

public enum NacreGradient {
    public static func pearl(_ stops: [RGBA] = NacreTokens.Pearl.soft) -> LinearGradient {
        // 118° CSS angle: from top-left-ish to bottom-right-ish.
        let radians = (NacreTokens.Pearl.angleDegrees - 90) * .pi / 180
        let dx = cos(radians) / 2, dy = sin(radians) / 2
        return LinearGradient(colors: stops.map(Color.init),
                              startPoint: UnitPoint(x: 0.5 - dx, y: 0.5 - dy),
                              endPoint: UnitPoint(x: 0.5 + dx, y: 0.5 + dy))
    }

    public static var strong: LinearGradient { pearl(NacreTokens.Pearl.strong) }
    public static var logo: LinearGradient { pearl(NacreTokens.Pearl.logo) }

    public static var emergencyBackground: LinearGradient {
        LinearGradient(colors: [Color(NacreTokens.Emergency.top), Color(NacreTokens.Emergency.bottom)],
                       startPoint: .top, endPoint: .center)
    }
}

private struct PaletteKey: EnvironmentKey {
    static let defaultValue = NacrePalette.clinic
}

public extension EnvironmentValues {
    var nacrePalette: NacrePalette {
        get { self[PaletteKey.self] }
        set { self[PaletteKey.self] = newValue }
    }
}

public extension View {
    /// Puts a subtree on a Nacre theme: palette, system colour scheme for
    /// native controls, and the background.
    func nacreTheme(_ palette: NacrePalette, fillBackground: Bool = true) -> some View {
        self
            .environment(\.nacrePalette, palette)
            .environment(\.colorScheme, palette.colorScheme)
            .background {
                if fillBackground {
                    if palette.appearance == .emergency {
                        NacreGradient.emergencyBackground.ignoresSafeArea()
                    } else {
                        palette.backgroundColor.ignoresSafeArea()
                    }
                }
            }
            .tint(palette.isDark ? Color(NacreTokens.Pearl.strong[1]) : palette.textColor)
    }

    /// The warm, soft Nacre shadow.
    func nacreShadow() -> some View {
        self
            .shadow(color: Color(NacreTokens.shadows[0].color), radius: NacreTokens.shadows[0].radius / 2, y: NacreTokens.shadows[0].y)
            .shadow(color: Color(NacreTokens.shadows[1].color), radius: NacreTokens.shadows[1].radius / 2, y: NacreTokens.shadows[1].y)
    }
}
#endif
