import Foundation

/// The product brand. The name lives in ONE configuration value: the `BRAND_NAME`
/// build setting in `apps/ios/Config/Brand.xcconfig`, which Xcode writes into the
/// app's Info.plist (`AFBrandName`). Nothing else in the app spells the name.
public struct BrandConfig: Sendable, Equatable {
    /// The full product name, e.g. "Altera Facies".
    public let name: String
    /// The custom URL scheme used for deep links (also from Brand.xcconfig).
    public let urlScheme: String

    public init(name: String, urlScheme: String) {
        self.name = name
        self.urlScheme = urlScheme
    }

    /// The wordmark is the name in Cardo with the second word in italic
    /// ("Altera *Facies*"). Single-word names have no italic part.
    public var wordmark: (regular: String, italic: String?) {
        let trimmed = name.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let space = trimmed.firstIndex(of: " ") else { return (trimmed, nil) }
        let first = String(trimmed[..<space])
        let rest = trimmed[trimmed.index(after: space)...].trimmingCharacters(in: .whitespaces)
        return (first, rest.isEmpty ? nil : rest)
    }

    public enum LoadError: Error, Equatable {
        case missingKey(String)
    }

    /// Info.plist keys written from the build settings.
    public static let nameInfoKey = "AFBrandName"
    public static let schemeInfoKey = "AFURLScheme"

    /// Loads the brand from an Info.plist dictionary. Fails loudly when the build
    /// configuration is incomplete instead of falling back to a hard-coded name.
    public static func load(infoDictionary: [String: Any]?) throws -> BrandConfig {
        guard let name = infoDictionary?[nameInfoKey] as? String,
              !name.trimmingCharacters(in: .whitespaces).isEmpty,
              !name.hasPrefix("$(") else {
            throw LoadError.missingKey(nameInfoKey)
        }
        guard let scheme = infoDictionary?[schemeInfoKey] as? String,
              !scheme.isEmpty, !scheme.hasPrefix("$(") else {
            throw LoadError.missingKey(schemeInfoKey)
        }
        return BrandConfig(name: name, urlScheme: scheme.lowercased())
    }
}
