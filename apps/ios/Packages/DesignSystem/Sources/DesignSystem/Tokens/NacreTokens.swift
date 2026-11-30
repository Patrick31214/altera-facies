import Foundation

/// An sRGB colour value, independent of any UI framework so tokens are
/// testable everywhere (contrast checks run on Linux too).
public struct RGBA: Hashable, Sendable {
    public let r: Double, g: Double, b: Double, a: Double

    public init(hex: UInt32, alpha: Double = 1) {
        r = Double((hex >> 16) & 0xFF) / 255
        g = Double((hex >> 8) & 0xFF) / 255
        b = Double(hex & 0xFF) / 255
        a = alpha
    }

    public init(r: Double, g: Double, b: Double, a: Double = 1) {
        self.r = r; self.g = g; self.b = b; self.a = a
    }

    public func opacity(_ alpha: Double) -> RGBA { RGBA(r: r, g: g, b: b, a: alpha) }

    /// WCAG 2.x relative luminance.
    public var luminance: Double {
        func channel(_ c: Double) -> Double { c <= 0.03928 ? c / 12.92 : pow((c + 0.055) / 1.055, 2.4) }
        return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b)
    }

    /// Composites this colour over an opaque background.
    public func over(_ bg: RGBA) -> RGBA {
        RGBA(r: r * a + bg.r * (1 - a), g: g * a + bg.g * (1 - a), b: b * a + bg.b * (1 - a), a: 1)
    }

    /// WCAG contrast ratio between two opaque colours (1…21).
    public static func contrast(_ x: RGBA, _ y: RGBA) -> Double {
        let l1 = max(x.luminance, y.luminance), l2 = min(x.luminance, y.luminance)
        return (l1 + 0.05) / (l2 + 0.05)
    }
}

/// The "Nacre" design tokens (docs/brief/design.md).
public enum NacreTokens {
    public enum Light {
        public static let porcelain = RGBA(hex: 0xF4F0EB)
        public static let porcelain2 = RGBA(hex: 0xEEE8E1)
        public static let card = RGBA(hex: 0xFFFFFF)
        public static let line = RGBA(hex: 0xE7E0D8)
        public static let line2 = RGBA(hex: 0xF0EBE5)
        public static let ink = RGBA(hex: 0x16171C)
        public static let ink2 = RGBA(hex: 0x3A3B44)
        public static let muted = RGBA(hex: 0x77737E)
        public static let muted2 = RGBA(hex: 0xA7A3AE)
    }

    public enum Theatre {
        public static let d0 = RGBA(hex: 0x0A0B0F)
        public static let d1 = RGBA(hex: 0x101117)
        public static let d2 = RGBA(hex: 0x161821)
        public static let d3 = RGBA(hex: 0x1E2130)
        public static let line = RGBA(hex: 0x262938)
        public static let text = RGBA(hex: 0xECE9F3)
        public static let muted = RGBA(hex: 0x9C99AA)
        public static let muted2 = RGBA(hex: 0x6C6979)
    }

    /// Emergency Assist surfaces (screen 9: a deep signal-red theatre).
    public enum Emergency {
        public static let top = RGBA(hex: 0x3A0F16)
        public static let bottom = RGBA(hex: 0x0E0A0C)
        public static let card = RGBA(hex: 0xFFFFFF, alpha: 0.06)
        public static let line = RGBA(hex: 0xFFFFFF, alpha: 0.10)
    }

    public enum Pearl {
        /// 118°, #F6C9D6 → #DCCDF7 → #BDE9DF.
        public static let soft = [RGBA(hex: 0xF6C9D6), RGBA(hex: 0xDCCDF7), RGBA(hex: 0xBDE9DF)]
        /// #F2B9CA → #C9B8F5 → #A7E0D3.
        public static let strong = [RGBA(hex: 0xF2B9CA), RGBA(hex: 0xC9B8F5), RGBA(hex: 0xA7E0D3)]
        /// The logo's gradient.
        public static let logo = [RGBA(hex: 0xEBA3BB), RGBA(hex: 0xB6A3F2), RGBA(hex: 0x86D3C1)]
        public static let angleDegrees: Double = 118
    }

    public enum Semantic {
        public static let ok = RGBA(hex: 0x1F9B84)
        public static let okBackground = RGBA(hex: 0xE2F3EE)
        public static let warning = RGBA(hex: 0xC98A22)
        public static let warningBackground = RGBA(hex: 0xFAF0DC)
        public static let danger = RGBA(hex: 0xD9444E)
        public static let dangerBackground = RGBA(hex: 0xFBE7E8)
    }

    /// Text-only variants of the semantic and clinical colours, darkened along
    /// the same hue until small text reaches WCAG AA (4.5:1) on its tinted
    /// background and on white. Fills, icons and bars keep the brand tokens.
    public enum AccessibleText {
        public static let ok = RGBA(hex: 0x187967)
        public static let warning = RGBA(hex: 0x906318)
        public static let danger = RGBA(hex: 0xC72833)
        public static let toxin = RGBA(hex: 0x6851E2)
        public static let filler = RGBA(hex: 0x207869)
        /// Muted text that stays AA on porcelain and porcelain-2.
        public static let muted = RGBA(hex: 0x69666F)
    }

    public enum Clinical {
        public static let toxin = RGBA(hex: 0x7F6BE6)
        public static let toxinBackground = RGBA(hex: 0xEEEAFD)
        public static let filler = RGBA(hex: 0x2FAE98)
        public static let fillerBackground = RGBA(hex: 0xE0F4F0)
    }

    public enum Anatomy {
        public static let artery = RGBA(hex: 0xE0414C)
        public static let vein = RGBA(hex: 0x3F6FF0)
        public static let nerve = RGBA(hex: 0xE8B730)
        public static let muscle = RGBA(hex: 0xC65A5C)
        public static let fat = RGBA(hex: 0xEFB25E)
        public static let smasLigaments = RGBA(hex: 0xC9C0EA)
        public static let bone = RGBA(hex: 0xE9DFCD)
    }

    public enum Radius {
        public static let window: Double = 18
        public static let card: Double = 14
        public static let control: Double = 12
    }

    public enum Spacing {
        public static let xxs: Double = 4
        public static let xs: Double = 8
        public static let s: Double = 12
        public static let m: Double = 16
        public static let l: Double = 20
        public static let xl: Double = 24
        public static let xxl: Double = 32
    }

    /// `0 1px 2px rgba(30,20,10,.06), 0 18px 50px rgba(40,28,18,.14)`.
    public struct Shadow: Sendable, Equatable {
        public let color: RGBA
        public let radius: Double
        public let y: Double
    }

    public static let shadows = [
        Shadow(color: RGBA(hex: 0x1E140A, alpha: 0.06), radius: 2, y: 1),
        Shadow(color: RGBA(hex: 0x281C12, alpha: 0.14), radius: 50, y: 18),
    ]

    /// Minimum touch target (Apple HIG).
    public static let minTouchTarget: Double = 44
}
