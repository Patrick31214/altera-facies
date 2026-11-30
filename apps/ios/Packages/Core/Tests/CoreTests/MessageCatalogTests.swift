import XCTest
@testable import Core

final class MessageCatalogTests: XCTestCase {
    func catalogs() throws -> [String: [String: String]] {
        try Dictionary(uniqueKeysWithValues: MessageCatalog.supportedLocales.map { ($0, try MessageCatalog.messages(for: $0)) })
    }

    func testAllLocalesHaveTheSameKeysAndPlaceholders() throws {
        let all = try catalogs()
        let source = try XCTUnwrap(all["pt-BR"])
        XCTAssertGreaterThan(source.count, 300)
        for (locale, messages) in all where locale != "pt-BR" {
            XCTAssertEqual(Set(messages.keys).subtracting(source.keys), [], "\(locale) has keys pt-BR lacks")
            XCTAssertEqual(Set(source.keys).subtracting(messages.keys), [], "\(locale) misses keys")
            for (key, value) in messages {
                XCTAssertFalse(value.trimmingCharacters(in: .whitespaces).isEmpty, "\(locale) \(key) is empty")
                XCTAssertEqual(MessageCatalog.placeholders(in: value), MessageCatalog.placeholders(in: source[key]!), "\(locale) \(key) placeholders")
            }
        }
    }

    /// Every key referenced as a literal in the app's sources exists.
    func testEveryKeyUsedInSourceExists() throws {
        let source = try XCTUnwrap(try catalogs()["pt-BR"])
        let root = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
        var missing: [String] = []
        var checked = 0
        let call = try NSRegularExpression(pattern: #"L10n\.(tr|plural)\(([^\n]*)"#)
        let literal = try NSRegularExpression(pattern: #""((?:[a-z0-9_]+\.)+[a-z0-9_]+)""#)
        let enumerator = FileManager.default.enumerator(at: root, includingPropertiesForKeys: nil)
        while let url = enumerator?.nextObject() as? URL {
            let path = url.path
            guard path.hasSuffix(".swift"), !path.contains("/.build/"), !path.contains("/Tests/"), !path.contains("AppTests"), !path.contains("AppUITests") else { continue }
            let text = try String(contentsOf: url, encoding: .utf8)
            let ns = text as NSString
            for m in call.matches(in: text, range: NSRange(location: 0, length: ns.length)) {
                let isPlural = ns.substring(with: m.range(at: 1)) == "plural"
                let args = Self.balancedArguments(ns.substring(with: m.range(at: 2)))
                // Only the first argument holds the key (literal or a ternary of literals).
                let firstArg = args.components(separatedBy: ", [").first?.components(separatedBy: ", count:").first ?? args
                let argNS = firstArg as NSString
                for lm in literal.matches(in: firstArg, range: NSRange(location: 0, length: argNS.length)) {
                    let key = argNS.substring(with: lm.range(at: 1))
                    checked += 1
                    let required = isPlural ? ["\(key).one", "\(key).other"] : [key]
                    for k in required where source[k] == nil { missing.append("\(k) (\(url.lastPathComponent))") }
                }
            }
        }
        XCTAssertGreaterThan(checked, 250, "the scan found the sources")
        XCTAssertEqual(missing, [])
    }

    /// The text up to the parenthesis that closes the call.
    static func balancedArguments(_ rest: String) -> String {
        var depth = 1
        var out = ""
        for ch in rest {
            if ch == "(" { depth += 1 }
            if ch == ")" { depth -= 1; if depth == 0 { break } }
            out.append(ch)
        }
        return out
    }

    /// Keys built from enum values (not visible as literals).
    func testDynamicKeyFamiliesExist() throws {
        let source = try XCTUnwrap(try catalogs()["pt-BR"])
        var keys: [String] = []
        keys += RegionVocabulary.entries.map { "region.\($0.id)" }
        keys += AnatomyLayerID.allCases.map(\.labelKey)
        keys += FaceSourceID.allCases.map(\.labelKey)
        keys += ProductKind.allCases.map(\.labelKey)
        keys += ConsentPurpose.allCases.map { "consent.purpose.\($0.rawValue)" }
        keys += AppRoute.Tab.allCases.map { "tab.\($0.rawValue)" }
        keys += ["lot_missing", "lot_not_in_stock", "lot_expired", "quantity_missing", "region_unknown", "product_unknown", "return_date_missing"]
            .map { "voice.warning.\($0)" }
        XCTAssertEqual(Set(["lot_missing", "lot_not_in_stock", "lot_expired", "quantity_missing", "region_unknown", "product_unknown", "return_date_missing"]),
                       Set([DraftWarning.Code.lotMissing, .lotNotInStock, .lotExpired, .quantityMissing, .regionUnknown, .productUnknown, .returnDateMissing].map(\.rawValue)))
        keys += (1...6).flatMap { ["privacy.item\($0).title", "privacy.item\($0).body"] }
        keys += ["side.left.short", "side.right.short", "error.offline", "error.timeout", "error.cancelled", "error.invalid_response"]
        for k in keys { XCTAssertNotNil(source[k], k) }
    }

    func testInterpolationAndPlurals() {
        let c = MessageCatalog(locale: "pt-BR", messages: ["a": "{patient} · sessão {number}", "n.one": "{count} frasco", "n.other": "{count} frascos"], fallback: [:])
        XCTAssertEqual(c.string("a", ["patient": "Helena", "number": "3"]), "Helena · sessão 3")
        XCTAssertEqual(c.string("a"), "{patient} · sessão {number}")
        XCTAssertEqual(c.plural("n", count: 1), "1 frasco")
        XCTAssertEqual(c.plural("n", count: 0), "0 frasco")
        XCTAssertEqual(c.plural("n", count: 2), "2 frascos")
        let en = MessageCatalog(locale: "en", messages: ["n.one": "{count} vial", "n.other": "{count} vials"], fallback: [:])
        XCTAssertEqual(en.plural("n", count: 0), "0 vials")
        XCTAssertEqual(c.string("missing.key"), "missing.key")
    }

    func testFallbackToSourceLocale() {
        let c = MessageCatalog(locale: "en", messages: [:], fallback: ["x": "pt"])
        XCTAssertEqual(c.string("x"), "pt")
    }

    func testLocaleResolution() {
        XCTAssertEqual(MessageCatalog.resolveLocale(preferredLanguages: ["pt-PT"]), "pt-BR")
        XCTAssertEqual(MessageCatalog.resolveLocale(preferredLanguages: ["en-GB", "pt-BR"]), "en")
        XCTAssertEqual(MessageCatalog.resolveLocale(preferredLanguages: ["es_MX"]), "es")
        XCTAssertEqual(MessageCatalog.resolveLocale(preferredLanguages: ["fr-FR"]), "pt-BR")
        XCTAssertEqual(MessageCatalog.resolveLocale(preferredLanguages: []), "pt-BR")
    }

    func testRealCatalogLoads() {
        let c = MessageCatalog.load(preferredLanguages: ["pt-BR"])
        XCTAssertEqual(c.string("common.saved"), "Alterações salvas")
        XCTAssertEqual(c.string("mirror.layer.coming_soon"), "Camada anatômica: em breve")
        XCTAssertEqual(MessageCatalog.load(preferredLanguages: ["es"]).string("common.saved"), "Cambios guardados")
    }
}
