import Foundation

/// Semantic colours for a surface family. Screens pick a palette; components
/// read roles, never raw tokens, so one component works on every theme.
public struct NacrePalette: Sendable, Equatable {
    public enum Appearance: String, Sendable {
        /// Light clinic work.
        case clinic
        /// Dark theatre (scan, AR, Copilot).
        case theatre
        /// Emergency Assist.
        case emergency
    }

    public let appearance: Appearance
    public let background: RGBA
    public let backgroundSecondary: RGBA
    public let surface: RGBA
    public let surfaceRaised: RGBA
    public let line: RGBA
    public let lineSoft: RGBA
    public let text: RGBA
    public let textSecondary: RGBA
    public let textTertiary: RGBA
    public let primaryFill: RGBA
    public let primaryText: RGBA
    public let isDark: Bool

    public static let clinic = NacrePalette(
        appearance: .clinic,
        background: NacreTokens.Light.porcelain, backgroundSecondary: NacreTokens.Light.porcelain2,
        surface: NacreTokens.Light.card, surfaceRaised: NacreTokens.Light.card,
        line: NacreTokens.Light.line, lineSoft: NacreTokens.Light.line2,
        text: NacreTokens.Light.ink, textSecondary: NacreTokens.Light.ink2, textTertiary: NacreTokens.AccessibleText.muted,
        primaryFill: NacreTokens.Light.ink, primaryText: NacreTokens.Light.card, isDark: false)

    public static let theatre = NacrePalette(
        appearance: .theatre,
        background: NacreTokens.Theatre.d0, backgroundSecondary: NacreTokens.Theatre.d1,
        surface: NacreTokens.Theatre.d2, surfaceRaised: NacreTokens.Theatre.d3,
        line: NacreTokens.Theatre.line, lineSoft: NacreTokens.Theatre.line,
        text: NacreTokens.Theatre.text, textSecondary: NacreTokens.Theatre.muted, textTertiary: NacreTokens.Theatre.muted,
        primaryFill: NacreTokens.Theatre.text, primaryText: NacreTokens.Theatre.d0, isDark: true)

    public static let emergency = NacrePalette(
        appearance: .emergency,
        background: NacreTokens.Emergency.bottom, backgroundSecondary: NacreTokens.Emergency.top,
        surface: NacreTokens.Emergency.card, surfaceRaised: RGBA(hex: 0xFFFFFF, alpha: 0.1),
        line: NacreTokens.Emergency.line, lineSoft: NacreTokens.Emergency.line,
        text: RGBA(hex: 0xF7F2F3), textSecondary: RGBA(hex: 0xC9B9BC), textTertiary: RGBA(hex: 0xA8999C),
        primaryFill: NacreTokens.Semantic.danger, primaryText: RGBA(hex: 0xFFFFFF), isDark: true)
}
