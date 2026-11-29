import Foundation

/// Turns a pt-BR clinical dictation into a `ClinicalRecordDraft`.
///
/// It is deterministic and runs on the device: Voice Clinic uses it to highlight
/// regions, quantities and lots in the live transcript, and the development mock
/// of the API uses it to answer `records.structure`. The real backend structures
/// with its own pipeline; either way the result is only a DRAFT that a
/// professional reviews and confirms.
///
/// Example: "Aplicado toxina A, quatro unidades na glabela e quatro no corrugador
/// esquerdo, lote TX-88A1. Lábio superior 0,4 ml, lote AH-23F9. Sem
/// intercorrências. Retorno em 14 dias."
public struct DictationParser: Sendable {
    public struct Context: Sendable {
        public var referenceDate: Date
        public var timeZone: TimeZone
        /// Lots in the clinic's stock, used to resolve lot codes to products.
        public var stock: [StockLot]

        public init(referenceDate: Date, timeZone: TimeZone = Formatting.defaultTimeZone, stock: [StockLot] = []) {
            self.referenceDate = referenceDate
            self.timeZone = timeZone
            self.stock = stock
        }
    }

    public init() {}

    // MARK: - Tokens

    struct Token: Equatable {
        enum Kind: Equatable { case word, number, punctuation }
        let text: String
        let folded: String
        let kind: Kind
        let value: Double?
    }

    static func tokenize(_ text: String) -> [Token] {
        var tokens: [Token] = []
        let scalars = Array(text)
        var i = 0
        func isWordChar(_ c: Character) -> Bool { c.isLetter || c.isNumber || c == "-" || c == "/" }
        while i < scalars.count {
            let c = scalars[i]
            if c.isWhitespace { i += 1; continue }
            if c.isNumber {
                // Number with optional decimal part: 0,4 · 0.4 · 14
                var j = i
                while j < scalars.count, scalars[j].isNumber { j += 1 }
                var hasDecimal = false
                if j + 1 < scalars.count, scalars[j] == "," || scalars[j] == ".", scalars[j + 1].isNumber {
                    hasDecimal = true
                    j += 1
                    while j < scalars.count, scalars[j].isNumber { j += 1 }
                }
                // Alphanumeric continuation (lot codes such as 88A1, dates 10/12)
                // makes the whole run a word, unless it is a glued unit ("4U", "0,4ml").
                let continues = j < scalars.count && (scalars[j].isLetter
                    || ((scalars[j] == "-" || scalars[j] == "/") && j + 1 < scalars.count && (scalars[j + 1].isLetter || scalars[j + 1].isNumber)))
                if continues, !hasDecimal {
                    var k = j
                    while k < scalars.count, isWordChar(scalars[k]) { k += 1 }
                    let tail = TextNormalization.fold(String(scalars[j..<k]))
                    if unitWords[tail] == nil {
                        let raw = String(scalars[i..<k])
                        tokens.append(Token(text: raw, folded: TextNormalization.fold(raw), kind: .word, value: nil))
                        i = k
                        continue
                    }
                }
                let raw = String(scalars[i..<j])
                let value = Double(raw.replacingOccurrences(of: ",", with: "."))
                tokens.append(Token(text: raw, folded: raw, kind: .number, value: value))
                i = j
            } else if isWordChar(c) && c != "-" && c != "/" {
                var j = i
                while j < scalars.count, isWordChar(scalars[j]) { j += 1 }
                var raw = String(scalars[i..<j])
                while raw.hasSuffix("-") || raw.hasSuffix("/") { raw.removeLast() }
                tokens.append(Token(text: raw, folded: TextNormalization.fold(raw), kind: .word, value: nil))
                i = j
            } else {
                if ".,;:!?".contains(c) {
                    tokens.append(Token(text: String(c), folded: String(c), kind: .punctuation, value: nil))
                }
                i += 1
            }
        }
        return tokens
    }

    // MARK: - Numbers

    static let numberWords: [String: Double] = [
        "zero": 0, "um": 1, "uma": 1, "dois": 2, "duas": 2, "tres": 3, "quatro": 4, "cinco": 5,
        "seis": 6, "sete": 7, "oito": 8, "nove": 9, "dez": 10, "onze": 11, "doze": 12, "treze": 13,
        "catorze": 14, "quatorze": 14, "quinze": 15, "dezesseis": 16, "dezessete": 17, "dezoito": 18,
        "dezenove": 19, "vinte": 20, "trinta": 30, "quarenta": 40, "cinquenta": 50, "sessenta": 60,
        "setenta": 70, "oitenta": 80, "noventa": 90, "cem": 100, "cento": 100, "duzentos": 200,
        "duzentas": 200, "trezentos": 300, "trezentas": 300, "quatrocentos": 400, "quinhentos": 500,
    ]

    /// Reads a number starting at `i` ("0,4", "vinte e cinco", "zero vírgula
    /// quatro", "um e meio", "meio"). Returns the value and tokens consumed.
    static func readNumber(_ t: [Token], at i: Int) -> (Double, Int)? {
        guard i < t.count else { return nil }
        var value: Double
        var j: Int
        if t[i].kind == .number, let v = t[i].value {
            value = v
            j = i + 1
        } else if t[i].folded == "meio" || t[i].folded == "meia" {
            return (0.5, 1)
        } else if let v = numberWords[t[i].folded] {
            value = v
            j = i + 1
            // Compose "vinte e cinco", "cento e vinte e dois".
            while j + 1 < t.count, t[j].folded == "e", let next = numberWords[t[j + 1].folded], next < value, next >= 1 {
                value += next
                j += 2
            }
        } else {
            return nil
        }
        // Decimal: "zero vírgula quatro", "1 ponto 5".
        if j + 1 < t.count, t[j].folded == "virgula" || t[j].folded == "ponto",
           let (frac, used) = readNumber(t, at: j + 1), frac >= 0, frac == frac.rounded() {
            let digits = frac == 0 ? 1 : Int(log10(frac)) + 1
            value += frac / pow(10, Double(digits))
            j += 1 + used
        } else if j + 1 < t.count, t[j].folded == "e", t[j + 1].folded == "meio" || t[j + 1].folded == "meia" {
            value += 0.5
            j += 2
        }
        return (value, j - i)
    }

    // MARK: - Vocabulary

    static let unitWords: [String: QuantityUnit] = [
        "u": .units, "ui": .units, "unidade": .units, "unidades": .units, "un": .units,
        "ml": .milliliters, "mililitro": .milliliters, "mililitros": .milliliters, "mls": .milliliters,
    ]

    struct ProductPhrase {
        let words: [String]
        let kind: ProductKind
        let name: String
    }

    static let productPhrases: [ProductPhrase] = [
        ProductPhrase(words: ["toxina", "botulinica", "tipo", "a"], kind: .toxin, name: "Toxina A"),
        ProductPhrase(words: ["toxina", "botulinica"], kind: .toxin, name: "Toxina A"),
        ProductPhrase(words: ["toxina", "a"], kind: .toxin, name: "Toxina A"),
        ProductPhrase(words: ["toxina"], kind: .toxin, name: "Toxina A"),
        ProductPhrase(words: ["botox"], kind: .toxin, name: "Botox"),
        ProductPhrase(words: ["dysport"], kind: .toxin, name: "Dysport"),
        ProductPhrase(words: ["xeomin"], kind: .toxin, name: "Xeomin"),
        ProductPhrase(words: ["botulift"], kind: .toxin, name: "Botulift"),
        ProductPhrase(words: ["nabota"], kind: .toxin, name: "Nabota"),
        ProductPhrase(words: ["acido", "hialuronico"], kind: .filler, name: "Ácido hialurônico"),
        ProductPhrase(words: ["ah"], kind: .filler, name: "Ácido hialurônico"),
        ProductPhrase(words: ["preenchedor"], kind: .filler, name: "Ácido hialurônico"),
        ProductPhrase(words: ["preenchimento"], kind: .filler, name: "Ácido hialurônico"),
        ProductPhrase(words: ["juvederm"], kind: .filler, name: "Juvéderm"),
        ProductPhrase(words: ["restylane"], kind: .filler, name: "Restylane"),
        ProductPhrase(words: ["belotero"], kind: .filler, name: "Belotero"),
        ProductPhrase(words: ["bioestimulador"], kind: .biostimulator, name: "Bioestimulador"),
        ProductPhrase(words: ["sculptra"], kind: .biostimulator, name: "Sculptra"),
        ProductPhrase(words: ["radiesse"], kind: .biostimulator, name: "Radiesse"),
        ProductPhrase(words: ["ellanse"], kind: .biostimulator, name: "Ellansé"),
        ProductPhrase(words: ["hidroxiapatita"], kind: .biostimulator, name: "Hidroxiapatita de cálcio"),
        ProductPhrase(words: ["acido", "polilatico"], kind: .biostimulator, name: "Ácido polilático"),
        ProductPhrase(words: ["hialuronidase"], kind: .hyaluronidase, name: "Hialuronidase"),
    ]

    static let leftWords: Set<String> = ["esquerdo", "esquerda", "esq"]
    static let rightWords: Set<String> = ["direito", "direita", "dir"]
    static let bilateralWords: Set<String> = ["bilateral", "bilateralmente"]
    static let returnWords: Set<String> = ["retorno", "retornar", "revisao", "volta", "reavaliacao"]
    static let intercurrenceWords: Set<String> = ["intercorrencia", "intercorrencias", "complicacao", "complicacoes", "eventos", "evento"]
    static let negations: Set<String> = ["sem", "nenhuma", "nenhum", "nao", "ausencia"]
    static let adverseWords: Set<String> = ["hematoma", "equimose", "edema", "palidez", "isquemia", "livedo", "necrose", "ptose", "dor", "sangramento", "nodulo", "alergia", "reacao"]
    static let lotStopwords: Set<String> = ["e", "na", "no", "nas", "nos", "em", "de", "do", "da", "com", "sem", "lote", "lotes", "a", "o"]
    static let months: [String: Int] = [
        "janeiro": 1, "fevereiro": 2, "marco": 3, "abril": 4, "maio": 5, "junho": 6, "julho": 7,
        "agosto": 8, "setembro": 9, "outubro": 10, "novembro": 11, "dezembro": 12,
    ]

    // MARK: - Events

    enum Event {
        case product(ProductKind, String)
        case quantity(Double, QuantityUnit?)
        case region(FacialRegion)
        case lot(String)
    }

    struct RegionMatch {
        let region: FacialRegion
        let length: Int
    }

    /// Longest synonym match at `i` (exact first, then a tight fuzzy match for
    /// long single words, which absorbs recogniser slips like "corregador").
    static func matchRegion(_ t: [Token], at i: Int) -> RegionMatch? {
        var best: (RegionVocabulary.Entry, Int)?
        for entry in RegionVocabulary.entries {
            for synonym in entry.synonyms {
                let words = synonym.split(separator: " ").map(String.init)
                guard i + words.count <= t.count else { continue }
                var ok = true
                for (k, w) in words.enumerated() where t[i + k].folded != w {
                    ok = false
                    break
                }
                if ok, words.count > (best?.1 ?? 0) { best = (entry, words.count) }
            }
        }
        if best == nil, t[i].kind == .word, t[i].folded.count >= 6 {
            var bestDistance = Int.max
            for entry in RegionVocabulary.entries {
                for synonym in entry.synonyms where !synonym.contains(" ") && synonym.count >= 7 {
                    let limit = synonym.count >= 9 ? 2 : 1
                    let d = TextNormalization.editDistance(t[i].folded, synonym, limit: limit)
                    if d <= limit, d < bestDistance {
                        bestDistance = d
                        best = (entry, 1)
                    }
                }
            }
        }
        guard let (entry, length) = best else { return nil }
        var side = entry.defaultSide
        var consumed = length
        if entry.lateralised {
            // Plural forms mean both sides.
            if t[i + length - 1].folded.hasSuffix("es") || t[i + length - 1].folded.hasSuffix("res") {
                side = .bilateral
            }
            var k = i + length
            // Look ahead past one filler word for the side ("corrugador do lado esquerdo").
            var steps = 0
            while k < t.count, steps < 3, t[k].kind == .word {
                let w = t[k].folded
                if leftWords.contains(w) { side = .left; consumed = k - i + 1; break }
                if rightWords.contains(w) { side = .right; consumed = k - i + 1; break }
                if bilateralWords.contains(w) { side = .bilateral; consumed = k - i + 1; break }
                if w == "dos", k + 2 < t.count, t[k + 1].folded == "dois", t[k + 2].folded == "lados" {
                    side = .bilateral; consumed = k - i + 3; break
                }
                guard ["do", "da", "lado"].contains(w) else { break }
                k += 1
                steps += 1
            }
        }
        return RegionMatch(region: FacialRegion(id: entry.id, side: side), length: consumed)
    }

    static func matchProduct(_ t: [Token], at i: Int) -> (ProductPhrase, Int)? {
        for phrase in productPhrases {
            guard i + phrase.words.count <= t.count else { continue }
            if phrase.words.enumerated().allSatisfy({ t[i + $0.offset].folded == $0.element }) {
                // "a" after "toxina" only counts as the serotype, never as the article.
                return (phrase, phrase.words.count)
            }
        }
        return nil
    }

    static func isLotLike(_ token: Token) -> Bool {
        guard token.kind == .word || token.kind == .number else { return false }
        let raw = token.text
        let hasDigit = raw.contains { $0.isNumber }
        let hasLetter = raw.contains { $0.isLetter }
        return raw.count >= 2 && raw.count <= 14 && (hasDigit || (hasLetter && raw.count <= 4 && raw == raw.uppercased()))
    }

    /// Reads the lot code after "lote" ("TX-88A1", "TX 88A1", "AH-23F9").
    static func readLot(_ t: [Token], at i: Int) -> (String, Int)? {
        var parts: [String] = []
        var j = i
        while j < t.count, parts.count < 4, t[j].kind != .punctuation {
            let raw = t[j].text
            let hasDigit = raw.contains { $0.isNumber }
            let lettersOnly = raw.allSatisfy { $0.isLetter }
            if hasDigit, raw.count <= 14, raw.allSatisfy({ $0.isLetter || $0.isNumber || $0 == "-" }) {
                parts.append(raw.uppercased())
                j += 1
            } else if parts.isEmpty, lettersOnly, raw.count <= 4, !lotStopwords.contains(t[j].folded),
                      j + 1 < t.count, t[j + 1].text.contains(where: { $0.isNumber }) {
                // Spoken prefix ("tx 88a1") followed by the alphanumeric part.
                parts.append(raw.uppercased())
                j += 1
            } else {
                break
            }
        }
        guard !parts.isEmpty, parts.joined().contains(where: { $0.isNumber }) else { return nil }
        let code: String
        if parts.count > 1, parts[0].allSatisfy({ $0.isLetter }) {
            code = parts[0] + "-" + parts.dropFirst().joined()
        } else {
            code = parts.joined()
        }
        return (code, j - i)
    }

    public static func normalizedLot(_ code: String) -> String {
        String(code.uppercased().filter { $0.isLetter || $0.isNumber })
    }

    // MARK: - Parse

    public func parse(_ transcript: String, context: Context) -> ClinicalRecordDraft {
        var draft = ClinicalRecordDraft(transcript: transcript)
        let sentences = Self.splitSentences(transcript)
        var currentProduct: (ProductKind, String)?
        var lastUnit: QuantityUnit?
        var unlotted: [Int] = [] // indices of applications awaiting a lot

        for sentence in sentences {
            let t = Self.tokenize(sentence)
            guard !t.isEmpty else { continue }
            let folded = t.map(\.folded)

            // Return date sentence.
            if let r = folded.firstIndex(where: { Self.returnWords.contains($0) }) {
                if let (date, days) = parseReturn(Array(t[(r + 1)...]), context: context) {
                    draft.returnDate = date
                    draft.returnInDays = days
                    continue
                }
            }

            // Intercurrences sentence.
            if let k = folded.firstIndex(where: { Self.intercurrenceWords.contains($0) }) {
                let negated = folded[..<k].contains { Self.negations.contains($0) } || folded.contains("houve") && folded.contains("nao")
                if negated {
                    if draft.intercurrences == nil { draft.intercurrences = [] }
                } else {
                    let rest = t[(k + 1)...].filter { $0.kind != .punctuation || $0.text == "," }
                    let text = rest.map(\.text).joined(separator: " ").replacingOccurrences(of: " ,", with: ",")
                        .trimmingCharacters(in: CharacterSet(charactersIn: " :,"))
                    let cleaned = text.hasPrefix("de ") || text.hasPrefix("com ") ? String(text.drop(while: { $0 != " " }).dropFirst()) : text
                    draft.intercurrences = (draft.intercurrences ?? []) + [cleaned.isEmpty ? sentence.trimmingCharacters(in: .whitespaces) : cleaned]
                }
                continue
            }
            if let adverse = folded.firstIndex(where: { Self.adverseWords.contains($0) }),
               !folded[..<adverse].contains(where: { Self.negations.contains($0) }),
               !folded.contains(where: { Self.unitWords[$0] != nil }) {
                draft.intercurrences = (draft.intercurrences ?? []) + [sentence.trimmingCharacters(in: .whitespacesAndNewlines.union(.punctuationCharacters))]
                continue
            }

            // Application sentence: collect events in order.
            var events: [(Int, Event)] = []
            var i = 0
            while i < t.count {
                if t[i].folded == "lote" || t[i].folded == "lot" {
                    if let (code, used) = Self.readLot(t, at: i + 1) {
                        events.append((i, .lot(code)))
                        i += 1 + used
                        continue
                    }
                }
                if t[i].kind == .word, t[i].text.contains("-"), Self.isLotLike(t[i]), t[i].text.first!.isLetter {
                    events.append((i, .lot(t[i].text.uppercased())))
                    i += 1
                    continue
                }
                if let (phrase, used) = Self.matchProduct(t, at: i) {
                    events.append((i, .product(phrase.kind, phrase.name)))
                    i += used
                    continue
                }
                if let (value, used) = Self.readNumber(t, at: i) {
                    let next = i + used
                    if next < t.count, let unit = Self.unitWords[t[next].folded] {
                        events.append((i, .quantity(value, unit)))
                        i = next + 1
                        continue
                    }
                    // A bare number counts only when a region follows closely
                    // ("e quatro no corrugador").
                    var k = next
                    var lookahead = 0
                    var regionAhead = false
                    while k < t.count, lookahead < 3 {
                        if Self.matchRegion(t, at: k) != nil { regionAhead = true; break }
                        k += 1
                        lookahead += 1
                    }
                    if regionAhead, t[i].folded != "uma" || lookahead == 0 {
                        events.append((i, .quantity(value, nil)))
                        i = next
                        continue
                    }
                }
                if let match = Self.matchRegion(t, at: i) {
                    events.append((i, .region(match.region)))
                    i += match.length
                    continue
                }
                i += 1
            }

            // Pair quantities with regions in order.
            var pendingQuantity: Quantity?
            var pendingRegion: FacialRegion?
            var produced = false

            func unitFor(_ explicit: QuantityUnit?) -> QuantityUnit? {
                if let explicit { return explicit }
                if let lastUnit { return lastUnit }
                switch currentProduct?.0 {
                case .toxin: return .units
                case .filler, .biostimulator: return .milliliters
                case .hyaluronidase: return .units
                default: return nil
                }
            }

            func emit(_ q: Quantity, _ r: FacialRegion) {
                var kind: ProductKind
                var name: String?
                if let (pk, pn) = currentProduct, Self.compatible(pk, q.unit) {
                    kind = pk
                    name = pn
                } else {
                    kind = q.unit == .units ? .toxin : .filler
                    name = nil
                }
                if kind == .filler, name == nil { name = "Ácido hialurônico" }
                if kind == .toxin, name == nil { name = "Toxina A" }
                draft.applications.append(ClinicalApplication(productKind: kind, productName: name, region: r, quantity: q))
                unlotted.append(draft.applications.count - 1)
                produced = true
            }

            for (_, event) in events {
                switch event {
                case .product(let kind, let name):
                    currentProduct = (kind, name)
                    lastUnit = nil
                    pendingQuantity = nil
                case .quantity(let value, let explicit):
                    guard let unit = unitFor(explicit) else { continue }
                    lastUnit = unit
                    let q = Quantity(value, unit)
                    if let r = pendingRegion {
                        emit(q, r)
                        pendingRegion = nil
                    } else {
                        pendingQuantity = q
                    }
                case .region(let r):
                    if let q = pendingQuantity {
                        emit(q, r)
                        pendingQuantity = nil
                    } else {
                        pendingRegion = r
                    }
                case .lot(let code):
                    for idx in unlotted {
                        draft.applications[idx].lot = LotReference(code: code)
                    }
                    unlotted.removeAll()
                    produced = true
                }
            }
            if let r = pendingRegion, pendingQuantity == nil {
                // Region without quantity: keep it visible for review.
                draft.warnings.append(DraftWarning(code: .quantityMissing, detail: r.id))
                draft.unparsedFragments.append(sentence.trimmingCharacters(in: .whitespaces))
            } else if !produced && events.allSatisfy({ if case .product = $0.1 { return false } else { return true } }) {
                let trimmed = sentence.trimmingCharacters(in: .whitespacesAndNewlines.union(.punctuationCharacters))
                if !trimmed.isEmpty { draft.unparsedFragments.append(trimmed) }
            }
        }

        resolveLots(&draft, context: context)
        for app in draft.applications where app.lot == nil {
            draft.warnings.append(DraftWarning(code: .lotMissing, applicationId: app.id))
        }
        if draft.returnDate == nil, !draft.applications.isEmpty {
            draft.warnings.append(DraftWarning(code: .returnDateMissing))
        }
        return draft
    }

    static func compatible(_ kind: ProductKind, _ unit: QuantityUnit) -> Bool {
        switch kind {
        case .toxin: return unit == .units
        case .filler, .biostimulator: return unit == .milliliters
        case .hyaluronidase: return true
        case .other: return true
        }
    }

    /// Matches lot codes with the clinic's stock (ignoring punctuation and case)
    /// and fills in product data; flags unknown and expired lots.
    func resolveLots(_ draft: inout ClinicalRecordDraft, context: Context) {
        guard !context.stock.isEmpty else { return }
        let index = Dictionary(context.stock.map { (Self.normalizedLot($0.code), $0) }, uniquingKeysWith: { a, _ in a })
        for i in draft.applications.indices {
            guard let code = draft.applications[i].lot?.code else { continue }
            if let lot = index[Self.normalizedLot(code)] {
                draft.applications[i].lot = LotReference(code: lot.code, productId: lot.productId, productName: lot.productName, productKind: lot.productKind)
                draft.applications[i].productKind = lot.productKind
                draft.applications[i].productName = lot.productName
                if lot.expiryState(at: context.referenceDate) == .expired {
                    draft.warnings.append(DraftWarning(code: .lotExpired, applicationId: draft.applications[i].id, detail: lot.code))
                }
            } else {
                draft.warnings.append(DraftWarning(code: .lotNotInStock, applicationId: draft.applications[i].id, detail: code))
            }
        }
    }

    /// "em 14 dias", "em duas semanas", "em um mês", "dia 10 de dezembro", "10/12", "10/12/2026".
    func parseReturn(_ t: [Token], context: Context) -> (Date, Int?)? {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = context.timeZone
        let start = calendar.startOfDay(for: context.referenceDate)
        let words = t.filter { $0.kind != .punctuation }
        var i = 0
        while i < words.count {
            if let (n, used) = Self.readNumber(words, at: i), used > 0, i + used < words.count {
                let unit = words[i + used].folded
                var days: Int?
                if unit.hasPrefix("dia") { days = Int(n) }
                else if unit.hasPrefix("semana") { days = Int(n * 7) }
                else if unit == "mes" || unit == "meses" {
                    if let d = calendar.date(byAdding: .month, value: Int(n), to: start) {
                        let diff = calendar.dateComponents([.day], from: start, to: d).day
                        return (d, diff)
                    }
                }
                if let days, let d = calendar.date(byAdding: .day, value: days, to: start) {
                    return (d, days)
                }
                // "dia 10 de dezembro"
                if unit == "de", i + used + 1 < words.count, let month = Self.months[words[i + used + 1].folded] {
                    return absoluteDate(day: Int(n), month: month, year: nil, calendar: calendar, start: start)
                }
            }
            // "10/12" or "10/12/2026"
            let parts = words[i].text.split(separator: "/").compactMap { Int($0) }
            if parts.count >= 2, words[i].text.contains("/") {
                return absoluteDate(day: parts[0], month: parts[1], year: parts.count > 2 ? parts[2] : nil, calendar: calendar, start: start)
            }
            i += 1
        }
        return nil
    }

    private func absoluteDate(day: Int, month: Int, year: Int?, calendar: Calendar, start: Date) -> (Date, Int?)? {
        guard (1...31).contains(day), (1...12).contains(month) else { return nil }
        var y = year.map { $0 < 100 ? 2000 + $0 : $0 } ?? calendar.component(.year, from: start)
        var comps = DateComponents(year: y, month: month, day: day)
        guard var date = calendar.date(from: comps), calendar.component(.day, from: date) == day else { return nil }
        if year == nil, date < start {
            // A day/month already past refers to next year.
            y += 1
            comps.year = y
            guard let next = calendar.date(from: comps) else { return nil }
            date = next
        }
        let diff = calendar.dateComponents([.day], from: start, to: date).day
        return (date, diff)
    }

    /// Splits on sentence punctuation and line breaks, keeping decimal points
    /// inside numbers ("0.4") intact.
    static func splitSentences(_ text: String) -> [String] {
        var sentences: [String] = []
        var current = ""
        let chars = Array(text)
        for (i, c) in chars.enumerated() {
            if c == "." || c == ";" || c == "!" || c == "?" || c == "\n" {
                let prevDigit = i > 0 && chars[i - 1].isNumber
                let nextDigit = i + 1 < chars.count && chars[i + 1].isNumber
                if c == "." && prevDigit && nextDigit {
                    current.append(c)
                    continue
                }
                if !current.trimmingCharacters(in: .whitespaces).isEmpty { sentences.append(current) }
                current = ""
            } else {
                current.append(c)
            }
        }
        if !current.trimmingCharacters(in: .whitespaces).isEmpty { sentences.append(current) }
        return sentences
    }

    /// Character ranges of recognised entities, for live highlighting.
    public enum EntityKind: Sendable { case region, quantity, lot, product }

    public func entities(in text: String) -> [(kind: EntityKind, text: String)] {
        var out: [(EntityKind, String)] = []
        for sentence in Self.splitSentences(text) {
            let t = Self.tokenize(sentence)
            var i = 0
            while i < t.count {
                if (t[i].folded == "lote"), let (code, used) = Self.readLot(t, at: i + 1) {
                    out.append((.lot, code)); i += 1 + used; continue
                }
                if let (p, used) = Self.matchProduct(t, at: i) {
                    out.append((.product, p.name)); i += used; continue
                }
                if let (v, used) = Self.readNumber(t, at: i), i + used < t.count, let unit = Self.unitWords[t[i + used].folded] {
                    out.append((.quantity, Formatting.quantity(Quantity(v, unit), locale: Locale(identifier: "pt_BR")))); i += used + 1; continue
                }
                if let m = Self.matchRegion(t, at: i) {
                    out.append((.region, t[i..<(i + m.length)].map(\.text).joined(separator: " "))); i += m.length; continue
                }
                i += 1
            }
        }
        return out
    }
}
