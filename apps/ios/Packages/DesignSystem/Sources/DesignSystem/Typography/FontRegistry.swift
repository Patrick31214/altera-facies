#if os(iOS)
import UIKit
import SwiftUI
import CoreText
import Core

/// Registers the bundled fonts with Core Text once per process and builds
/// Dynamic-Type-scaled fonts with the Nacre OpenType features.
public enum NacreFonts {
    private static let registration: Bool = {
        var ok = true
        for face in NacreFontFace.allCases {
            guard let url = Bundle.module.url(forResource: face.rawValue, withExtension: "ttf", subdirectory: "Fonts") else {
                ok = false
                continue
            }
            var error: Unmanaged<CFError>?
            if !CTFontManagerRegisterFontsForURL(url as CFURL, .process, &error) {
                // Already registered is fine (e.g. previews); anything else is logged.
                if let err = error?.takeRetainedValue(), CFErrorGetCode(err) != CTFontManagerError.alreadyRegistered.rawValue {
                    ok = false
                }
            }
        }
        return ok
    }()

    /// Call at launch. Returns false if a font failed to register.
    @discardableResult
    public static func registerAll() -> Bool { registration }

    private static let cache = LockIsolated<[String: UIFont]>([:])

    public static func uiFont(_ style: NacreTextStyle, sizeCategory: UIContentSizeCategory) -> UIFont {
        _ = registration
        let key = "\(style.rawValue)|\(sizeCategory.rawValue)"
        if let cached = cache.current[key] { return cached }
        let base = UIFont(name: style.face.postScriptName, size: style.pointSize) ?? UIFont.systemFont(ofSize: style.pointSize)
        var descriptor = base.fontDescriptor
        let features = style.face.openTypeFeatures
        if !features.isEmpty {
            let settings: [[UIFontDescriptor.FeatureKey: Any]] = features.map {
                [UIFontDescriptor.FeatureKey(rawValue: kCTFontOpenTypeFeatureTag as String): $0,
                 UIFontDescriptor.FeatureKey(rawValue: kCTFontOpenTypeFeatureValue as String): 1]
            }
            descriptor = descriptor.addingAttributes([.featureSettings: settings])
        }
        let featured = UIFont(descriptor: descriptor, size: style.pointSize)
        let metrics = UIFontMetrics(forTextStyle: textStyle(style.relativeTo))
        let scaled = metrics.scaledFont(for: featured, compatibleWith: UITraitCollection(preferredContentSizeCategory: sizeCategory))
        cache.withLock { $0[key] = scaled }
        return scaled
    }

    static func textStyle(_ name: String) -> UIFont.TextStyle {
        switch name {
        case "largeTitle": return .largeTitle
        case "title1": return .title1
        case "title3": return .title3
        case "headline": return .headline
        case "callout": return .callout
        case "caption1": return .caption1
        case "caption2": return .caption2
        default: return .body
        }
    }

    public static func font(_ style: NacreTextStyle, dynamicTypeSize: DynamicTypeSize) -> Font {
        Font(uiFont(style, sizeCategory: UIContentSizeCategory(dynamicTypeSize)) as CTFont)
    }
}

extension UIContentSizeCategory {
    init(_ size: DynamicTypeSize) {
        switch size {
        case .xSmall: self = .extraSmall
        case .small: self = .small
        case .medium: self = .medium
        case .large: self = .large
        case .xLarge: self = .extraLarge
        case .xxLarge: self = .extraExtraLarge
        case .xxxLarge: self = .extraExtraExtraLarge
        case .accessibility1: self = .accessibilityMedium
        case .accessibility2: self = .accessibilityLarge
        case .accessibility3: self = .accessibilityExtraLarge
        case .accessibility4: self = .accessibilityExtraExtraLarge
        case .accessibility5: self = .accessibilityExtraExtraExtraLarge
        @unknown default: self = .large
        }
    }
}

private struct NacreFontModifier: ViewModifier {
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    let style: NacreTextStyle

    func body(content: Content) -> some View {
        let font = NacreFonts.uiFont(style, sizeCategory: UIContentSizeCategory(dynamicTypeSize))
        // Letter spacing grows with the text (em-based), like the font itself.
        return content
            .font(Font(font as CTFont))
            .tracking(CGFloat(style.tracking) * font.pointSize / CGFloat(style.pointSize))
    }
}

public extension View {
    /// Applies a Nacre text style that follows Dynamic Type.
    func nacreFont(_ style: NacreTextStyle) -> some View {
        modifier(NacreFontModifier(style: style))
    }
}
#endif
