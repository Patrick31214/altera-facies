import XCTest
@testable import Core

final class DictationParserTests: XCTestCase {
    private let tz = TimeZone(identifier: "America/Sao_Paulo")!
    private var reference: Date {
        // 26 Nov 2026, 15:00 in São Paulo.
        var c = Calendar(identifier: .gregorian)
        c.timeZone = tz
        return c.date(from: DateComponents(year: 2026, month: 11, day: 26, hour: 15))!
    }

    private func day(_ date: Date?) -> String? {
        guard let date else { return nil }
        var c = Calendar(identifier: .gregorian)
        c.timeZone = tz
        let d = c.dateComponents([.year, .month, .day], from: date)
        return String(format: "%04d-%02d-%02d", d.year!, d.month!, d.day!)
    }

    func testMockupDictation() {
        let text = "Aplicado toxina A, quatro unidades na glabela e quatro no corregador esquerdo, lote TX-88A1. Lábio superior 0,4 ml, lote AH-23F9. Sem intercorrências. Retorno em 14 dias."
        let draft = DictationParser().parse(text, context: .init(referenceDate: reference, timeZone: tz))

        XCTAssertEqual(draft.applications.count, 3)
        let a0 = draft.applications[0], a1 = draft.applications[1], a2 = draft.applications[2]
        XCTAssertEqual(a0.region, FacialRegion(id: "glabella", side: .midline))
        XCTAssertEqual(a0.quantity, Quantity(4, .units))
        XCTAssertEqual(a0.productKind, .toxin)
        XCTAssertEqual(a0.lot?.code, "TX-88A1")
        XCTAssertEqual(a1.region, FacialRegion(id: "corrugator", side: .left))
        XCTAssertEqual(a1.quantity, Quantity(4, .units))
        XCTAssertEqual(a1.lot?.code, "TX-88A1")
        XCTAssertEqual(a2.region, FacialRegion(id: "upper_lip", side: .midline))
        XCTAssertEqual(a2.quantity, Quantity(0.4, .milliliters))
        XCTAssertEqual(a2.productKind, .filler)
        XCTAssertEqual(a2.lot?.code, "AH-23F9")

        XCTAssertEqual(draft.intercurrences, [])
        XCTAssertEqual(draft.returnInDays, 14)
        XCTAssertEqual(day(draft.returnDate), "2026-12-10")
        XCTAssertEqual(draft.totals, [Quantity(8, .units), Quantity(0.4, .milliliters)])
        XCTAssertEqual(draft.lotCodes, ["TX-88A1", "AH-23F9"])
        XCTAssertEqual(draft.regions.map(\.id), ["glabella", "corrugator", "upper_lip"])
        XCTAssertTrue(draft.unparsedFragments.isEmpty, "\(draft.unparsedFragments)")
        XCTAssertFalse(draft.warnings.contains { $0.code == .lotMissing })
    }

    func testDigitsAndUnitAbbreviations() {
        let draft = DictationParser().parse("Botox 10 U na testa, 12 U pés de galinha bilateral, lote BT 4471.", context: .init(referenceDate: reference))
        XCTAssertEqual(draft.applications.count, 2)
        XCTAssertEqual(draft.applications[0].region.id, "forehead")
        XCTAssertEqual(draft.applications[0].quantity, Quantity(10, .units))
        XCTAssertEqual(draft.applications[0].productName, "Botox")
        XCTAssertEqual(draft.applications[1].region, FacialRegion(id: "crows_feet", side: .bilateral))
        XCTAssertEqual(draft.applications[1].lot?.code, "BT-4471")
        XCTAssertTrue(draft.warnings.contains { $0.code == .returnDateMissing })
    }

    func testCompoundNumberWordsAndDecimals() {
        XCTAssertEqual(DictationParser.readNumber(DictationParser.tokenize("vinte e cinco"), at: 0)?.0, 25)
        XCTAssertEqual(DictationParser.readNumber(DictationParser.tokenize("zero vírgula quatro"), at: 0)?.0 ?? 0, 0.4, accuracy: 1e-9)
        XCTAssertEqual(DictationParser.readNumber(DictationParser.tokenize("um e meio"), at: 0)?.0, 1.5)
        XCTAssertEqual(DictationParser.readNumber(DictationParser.tokenize("0.75"), at: 0)?.0, 0.75)
        XCTAssertEqual(DictationParser.readNumber(DictationParser.tokenize("cento e vinte"), at: 0)?.0, 120)
        XCTAssertEqual(DictationParser.readNumber(DictationParser.tokenize("meio"), at: 0)?.0, 0.5)
        XCTAssertNil(DictationParser.readNumber(DictationParser.tokenize("glabela"), at: 0))
    }

    func testSpokenDecimalQuantityAndRightSide() {
        let draft = DictationParser().parse("Ácido hialurônico zero vírgula cinco ml no sulco nasogeniano direito, lote RS-1002.", context: .init(referenceDate: reference))
        XCTAssertEqual(draft.applications.count, 1)
        XCTAssertEqual(draft.applications[0].quantity.value, 0.5, accuracy: 1e-9)
        XCTAssertEqual(draft.applications[0].quantity.unit, .milliliters)
        XCTAssertEqual(draft.applications[0].region, FacialRegion(id: "nasolabial", side: .right))
        XCTAssertEqual(draft.applications[0].productKind, .filler)
    }

    func testGluedUnits() {
        let draft = DictationParser().parse("Toxina 4U glabela; 0,3ml lábio inferior", context: .init(referenceDate: reference))
        XCTAssertEqual(draft.applications.map(\.quantity), [Quantity(4, .units), Quantity(0.3, .milliliters)])
        XCTAssertEqual(draft.applications.map(\.region.id), ["glabella", "lower_lip"])
    }

    func testPluralRegionMeansBilateral() {
        let draft = DictationParser().parse("Toxina, 8 unidades nos corrugadores.", context: .init(referenceDate: reference))
        XCTAssertEqual(draft.applications.first?.region, FacialRegion(id: "corrugator", side: .bilateral))
    }

    func testReturnFormats() {
        let p = DictationParser()
        let ctx = DictationParser.Context(referenceDate: reference, timeZone: tz)
        XCTAssertEqual(day(p.parse("Retorno em duas semanas.", context: ctx).returnDate), "2026-12-10")
        XCTAssertEqual(day(p.parse("Retorno em 1 mês.", context: ctx).returnDate), "2026-12-26")
        XCTAssertEqual(day(p.parse("Retorno dia 10 de dezembro.", context: ctx).returnDate), "2026-12-10")
        XCTAssertEqual(day(p.parse("Retorno 15/01.", context: ctx).returnDate), "2027-01-15")
        XCTAssertEqual(day(p.parse("Retorno 15/01/2027.", context: ctx).returnDate), "2027-01-15")
        XCTAssertNil(p.parse("Retorno 31/02.", context: ctx).returnDate)
    }

    func testIntercurrencesStated() {
        let p = DictationParser()
        let ctx = DictationParser.Context(referenceDate: reference)
        XCTAssertEqual(p.parse("Intercorrência: hematoma leve no malar esquerdo.", context: ctx).intercurrences, ["hematoma leve no malar esquerdo"])
        XCTAssertEqual(p.parse("Paciente refere dor leve.", context: ctx).intercurrences, ["Paciente refere dor leve"])
        XCTAssertEqual(p.parse("Não houve intercorrências.", context: ctx).intercurrences, [])
        XCTAssertNil(p.parse("Toxina 4 U glabela.", context: ctx).intercurrences)
    }

    func testLotResolutionAgainstStock() {
        let stock = [
            StockLot(id: LotID(rawValue: "l1"), code: "TX-88A1", productId: ProductID(rawValue: "p1"), productName: "Toxina A 100U",
                     productKind: .toxin, remaining: Quantity(300, .units), packages: 3, location: "Sala 1",
                     expiresAt: reference.addingTimeInterval(86_400 * 300)),
            StockLot(id: LotID(rawValue: "l2"), code: "AH-OLD1", productId: ProductID(rawValue: "p2"), productName: "AH Lábios",
                     productKind: .filler, remaining: Quantity(1, .milliliters), packages: 1, location: nil,
                     expiresAt: reference.addingTimeInterval(-86_400)),
        ]
        let ctx = DictationParser.Context(referenceDate: reference, stock: stock)
        let draft = DictationParser().parse("4 U glabela lote tx 88a1. 0,4 ml lábio lote AH-OLD1. 1 ml malar lote ZZ-999.", context: ctx)
        XCTAssertEqual(draft.applications.count, 3)
        XCTAssertEqual(draft.applications[0].lot?.code, "TX-88A1")
        XCTAssertEqual(draft.applications[0].productName, "Toxina A 100U")
        XCTAssertEqual(draft.applications[0].lot?.productId, ProductID(rawValue: "p1"))
        XCTAssertTrue(draft.warnings.contains { $0.code == .lotExpired && $0.detail == "AH-OLD1" })
        XCTAssertTrue(draft.warnings.contains { $0.code == .lotNotInStock && $0.detail == "ZZ-999" })
    }

    func testMissingLotIsFlagged() {
        let draft = DictationParser().parse("Toxina 4 U glabela.", context: .init(referenceDate: reference))
        XCTAssertEqual(draft.warnings.filter { $0.code == .lotMissing }.count, 1)
    }

    func testRegionWithoutQuantityIsFlaggedNotInvented() {
        let draft = DictationParser().parse("Avaliado o mento.", context: .init(referenceDate: reference))
        XCTAssertTrue(draft.applications.isEmpty)
        XCTAssertTrue(draft.warnings.contains { $0.code == .quantityMissing })
        XCTAssertEqual(draft.unparsedFragments, ["Avaliado o mento"])
    }

    func testUnrelatedSentenceIsKeptAsUnparsed() {
        let draft = DictationParser().parse("Paciente satisfeita com o resultado anterior.", context: .init(referenceDate: reference))
        XCTAssertEqual(draft.unparsedFragments, ["Paciente satisfeita com o resultado anterior"])
    }

    func testFuzzyMatchingIsTight() {
        // "testa" must not match the common word "esta".
        let t = DictationParser.tokenize("esta")
        XCTAssertNil(DictationParser.matchRegion(t, at: 0))
        let t2 = DictationParser.tokenize("corregador")
        XCTAssertEqual(DictationParser.matchRegion(t2, at: 0)?.region.id, "corrugator")
    }

    func testEntitiesForHighlighting() {
        let entities = DictationParser().entities(in: "Toxina A, 4 unidades na glabela, lote TX-88A1.")
        XCTAssertEqual(entities.map(\.kind), [.product, .quantity, .region, .lot])
        XCTAssertEqual(entities.last?.text, "TX-88A1")
    }

    func testSentenceSplittingKeepsDecimals() {
        XCTAssertEqual(DictationParser.splitSentences("0.4 ml lábio. Retorno"), ["0.4 ml lábio", " Retorno"])
    }
}
