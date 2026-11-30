import Foundation

/// The app's message catalog. Every interface string lives in
/// `Resources/Localization/<locale>.json` (pt-BR is the source of truth; en and es
/// carry the same keys). Lookups fall back to pt-BR, and a missing key is a bug the
/// catalog tests catch before release.
///
/// Placeholders use `{name}`; plural forms use the `.one` / `.other` key suffixes.
public struct MessageCatalog: Sendable {
    public static let sourceLocale = "pt-BR"
    public static let supportedLocales = ["pt-BR", "en", "es"]

    public let locale: String
    private let messages: [String: String]
    private let fallback: [String: String]

    public init(locale: String, messages: [String: String], fallback: [String: String]) {
        self.locale = locale
        self.messages = messages
        self.fallback = fallback
    }

    /// The catalog for the user's preferred languages.
    public static let current: MessageCatalog = load(preferredLanguages: Locale.preferredLanguages)

    public static func load(preferredLanguages: [String]) -> MessageCatalog {
        let source = (try? messages(for: sourceLocale)) ?? [:]
        let chosen = resolveLocale(preferredLanguages: preferredLanguages)
        let selected = chosen == sourceLocale ? source : ((try? messages(for: chosen)) ?? source)
        return MessageCatalog(locale: chosen, messages: selected, fallback: source)
    }

    /// Picks the first supported locale from the user's list ("pt-PT" → pt-BR,
    /// "en-GB" → en, "es-MX" → es); defaults to pt-BR.
    public static func resolveLocale(preferredLanguages: [String]) -> String {
        for raw in preferredLanguages {
            let lang = raw.replacingOccurrences(of: "_", with: "-").lowercased()
            if lang.hasPrefix("pt") { return "pt-BR" }
            if lang.hasPrefix("en") { return "en" }
            if lang.hasPrefix("es") { return "es" }
        }
        return sourceLocale
    }

    public enum LoadError: Error {
        case missingResource(String)
    }

    /// Raw messages for a locale, straight from the bundled JSON.
    public static func messages(for locale: String) throws -> [String: String] {
        guard let url = Bundle.module.url(forResource: locale, withExtension: "json", subdirectory: "Localization") else {
            throw LoadError.missingResource(locale)
        }
        let data = try Data(contentsOf: url)
        return try JSONDecoder().decode([String: String].self, from: data)
    }

    public func contains(_ key: String) -> Bool {
        messages[key] != nil || fallback[key] != nil
    }

    /// The message for `key` with `{placeholders}` replaced.
    public func string(_ key: String, _ args: [String: String] = [:]) -> String {
        let template = messages[key] ?? fallback[key] ?? key
        return Self.interpolate(template, args)
    }

    /// The plural form for `count` (pt-BR, en and es: "one" only for exactly 1;
    /// pt-BR also treats 0 as "one" per CLDR, which reads naturally: "0 frasco").
    public func plural(_ key: String, count: Int, _ args: [String: String] = [:]) -> String {
        let form: String
        if locale == "pt-BR" {
            form = (count == 0 || count == 1) ? "one" : "other"
        } else {
            form = count == 1 ? "one" : "other"
        }
        var all = args
        all["count"] = all["count"] ?? String(count)
        return string("\(key).\(form)", all)
    }

    static func interpolate(_ template: String, _ args: [String: String]) -> String {
        guard !args.isEmpty, template.contains("{") else { return template }
        var result = ""
        result.reserveCapacity(template.count)
        var i = template.startIndex
        while i < template.endIndex {
            let ch = template[i]
            if ch == "{", let close = template[i...].firstIndex(of: "}") {
                let name = String(template[template.index(after: i)..<close])
                if let value = args[name] {
                    result += value
                    i = template.index(after: close)
                    continue
                }
            }
            result.append(ch)
            i = template.index(after: i)
        }
        return result
    }

    /// Placeholder names used by a template, for catalog consistency checks.
    public static func placeholders(in template: String) -> Set<String> {
        var names = Set<String>()
        var rest = template[...]
        while let open = rest.firstIndex(of: "{"), let close = rest[open...].firstIndex(of: "}") {
            names.insert(String(rest[rest.index(after: open)..<close]))
            rest = rest[rest.index(after: close)...]
        }
        return names
    }
}

/// Short-hand used by every view: `L10n.tr("scan.title")`.
public enum L10n {
    public static func tr(_ key: String, _ args: [String: String] = [:]) -> String {
        MessageCatalog.current.string(key, args)
    }

    public static func plural(_ key: String, count: Int, _ args: [String: String] = [:]) -> String {
        MessageCatalog.current.plural(key, count: count, args)
    }
}
