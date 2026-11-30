import Foundation

/// The bundled typefaces (all SIL Open Font License 1.1, see THIRD_PARTY.md).
public enum NacreFontFace: String, CaseIterable, Sendable {
    case cardoRegular = "Cardo-Regular"
    case cardoItalic = "Cardo-Italic"
    case cardoBold = "Cardo-Bold"
    case interRegular = "Inter-Regular"
    case interMedium = "Inter-Medium"
    case interSemiBold = "Inter-SemiBold"
    case interBold = "Inter-Bold"
    case interDisplayMedium = "InterDisplay-Medium"
    case interDisplaySemiBold = "InterDisplay-SemiBold"
    case interDisplayBold = "InterDisplay-Bold"

    /// PostScript name (equal to the file name for these fonts).
    public var postScriptName: String { rawValue }
    public var fileName: String { "\(rawValue).ttf" }

    /// Inter is set with cv11 (single-storey a) and ss01 (open digits), as the
    /// design system specifies; Inter Display adds tabular numbers for KPIs.
    public var openTypeFeatures: [String] {
        switch self {
        case .interRegular, .interMedium, .interSemiBold, .interBold: return ["cv11", "ss01"]
        case .interDisplayMedium, .interDisplaySemiBold, .interDisplayBold: return ["cv11", "ss01", "tnum"]
        default: return []
        }
    }
}

/// Text styles. Each scales with Dynamic Type relative to a system text style.
public enum NacreTextStyle: String, CaseIterable, Sendable {
    /// Cardo 32 — screen titles ("Bom dia, *Dra. Marina*").
    case display
    /// Cardo 26.
    case title
    /// Cardo 21.
    case titleSmall
    /// Cardo italic, for emphasis words inside titles.
    case titleItalic
    /// Inter SemiBold 17.
    case headline
    /// Inter Regular 15.
    case body
    /// Inter Medium 15.
    case bodyEmphasis
    /// Inter Regular 13.
    case callout
    /// Inter Regular 12.
    case caption
    /// Inter Medium 12.
    case captionEmphasis
    /// Inter SemiBold 12, tracked — section labels ("TRANSCRIÇÃO AO VIVO"). Use `OverlineText`, which upper-cases the string.
    case overline
    /// Inter SemiBold 15 — buttons.
    case button
    /// Inter Display SemiBold 28 — KPIs.
    case kpi
    /// Inter Display SemiBold 20.
    case metric
    /// Inter Display SemiBold 64 — the emergency timer.
    case timer

    public var face: NacreFontFace {
        switch self {
        case .display, .title, .titleSmall: return .cardoRegular
        case .titleItalic: return .cardoItalic
        case .headline, .button, .overline: return .interSemiBold
        case .body, .callout, .caption: return .interRegular
        case .bodyEmphasis, .captionEmphasis: return .interMedium
        case .kpi, .metric, .timer: return .interDisplaySemiBold
        }
    }

    public var pointSize: Double {
        switch self {
        case .display: return 32
        case .title: return 26
        case .titleSmall, .titleItalic: return 21
        case .headline: return 17
        case .body, .bodyEmphasis, .button: return 15
        case .callout: return 13
        case .caption, .captionEmphasis, .overline: return 12
        case .kpi: return 28
        case .metric: return 20
        case .timer: return 64
        }
    }

    /// The system style whose Dynamic Type curve this style follows.
    public var relativeTo: String {
        switch self {
        case .display, .timer: return "largeTitle"
        case .title, .kpi: return "title1"
        case .titleSmall, .titleItalic, .metric: return "title3"
        case .headline, .button: return "headline"
        case .body, .bodyEmphasis: return "body"
        case .callout: return "callout"
        // caption1, not caption2: caption2 never goes below 11 pt, so it cannot follow smaller text sizes.
        case .caption, .captionEmphasis, .overline: return "caption1"
        }
    }

    /// Letter spacing in points at the default text size; it scales with the text.
    public var tracking: Double {
        switch self {
        case .overline: return 1.2
        case .display, .title: return -0.2
        case .timer: return -1.5
        default: return 0
        }
    }
}
