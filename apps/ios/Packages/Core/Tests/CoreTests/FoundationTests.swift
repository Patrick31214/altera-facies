import XCTest
@testable import Core

final class UUIDv7Tests: XCTestCase {
    func testVersionVariantAndTimestamp() {
        let clock = ManualClock(start: Date(timeIntervalSince1970: 1_796_000_000.123))
        let gen = UUIDv7Generator(clock: clock)
        let id = gen.next()
        let b = id.uuid
        XCTAssertEqual(b.6 >> 4, 7)
        XCTAssertEqual(b.8 >> 6, 0b10)
        XCTAssertEqual(UUIDv7Generator.timestamp(of: id)!.timeIntervalSince1970, 1_796_000_000.123, accuracy: 0.001)
    }

    func testMonotonicWithinSameMillisecondAndClockGoingBack() {
        let clock = ManualClock()
        let gen = UUIDv7Generator(clock: clock)
        var ids = (0..<2000).map { _ in gen.next().uuidString.lowercased() }
        clock.setWallClock(clock.now().addingTimeInterval(-10))
        ids.append(contentsOf: (0..<10).map { _ in gen.next().uuidString.lowercased() })
        XCTAssertEqual(ids, ids.sorted())
        XCTAssertEqual(Set(ids).count, ids.count)
    }

    func testNonV7HasNoTimestamp() {
        XCTAssertNil(UUIDv7Generator.timestamp(of: UUID(uuidString: "E621E1F8-C36C-495A-93FC-0C247A3E6E5F")!))
    }
}

final class JSONCodingTests: XCTestCase {
    struct Sample: Codable, Equatable { let at: Date }

    func testDatesAreUTCISO8601() throws {
        let date = Date(timeIntervalSince1970: 1_795_975_331)
        let data = try JSONCoding.makeEncoder().encode(Sample(at: date))
        XCTAssertEqual(String(data: data, encoding: .utf8), #"{"at":"2026-11-29T18:02:11Z"}"#)
        XCTAssertEqual(try JSONCoding.makeDecoder().decode(Sample.self, from: data), Sample(at: date))
    }

    func testDecodesFractionalSecondsAndOffsets() throws {
        let d1 = try JSONCoding.makeDecoder().decode(Sample.self, from: Data(#"{"at":"2026-11-29T18:02:11.250Z"}"#.utf8))
        XCTAssertEqual(d1.at.timeIntervalSince1970, 1_795_975_331.25, accuracy: 0.001)
        let d2 = try JSONCoding.makeDecoder().decode(Sample.self, from: Data(#"{"at":"2026-11-29T15:02:11-03:00"}"#.utf8))
        XCTAssertEqual(d2.at.timeIntervalSince1970, 1_795_975_331, accuracy: 0.001)
        XCTAssertThrowsError(try JSONCoding.makeDecoder().decode(Sample.self, from: Data(#"{"at":"yesterday"}"#.utf8)))
    }

    func testJSONValueRoundTrip() throws {
        let value: JSONValue = .object(["a": .number(1), "b": .array([.string("x"), .bool(true), .null])])
        let data = try JSONCoding.makeEncoder().encode(value)
        XCTAssertEqual(try JSONCoding.makeDecoder().decode(JSONValue.self, from: data), value)
        XCTAssertEqual(value["a"]?.numberValue, 1)
        struct T: Codable, Equatable { let n: Int }
        XCTAssertEqual(try JSONValue.from(T(n: 3)).decode(T.self), T(n: 3))
    }
}

final class BrandTests: XCTestCase {
    func testLoadsFromInfoDictionary() throws {
        let brand = try BrandConfig.load(infoDictionary: ["AFBrandName": "Altera Facies", "AFURLScheme": "Altera"])
        XCTAssertEqual(brand.name, "Altera Facies")
        XCTAssertEqual(brand.urlScheme, "altera")
        XCTAssertEqual(brand.wordmark.regular, "Altera")
        XCTAssertEqual(brand.wordmark.italic, "Facies")
    }

    func testFailsWhenBuildSettingWasNotExpanded() {
        XCTAssertThrowsError(try BrandConfig.load(infoDictionary: ["AFBrandName": "$(BRAND_NAME)", "AFURLScheme": "x"]))
        XCTAssertThrowsError(try BrandConfig.load(infoDictionary: [:]))
        XCTAssertThrowsError(try BrandConfig.load(infoDictionary: ["AFBrandName": "X"]))
    }

    func testSingleWordWordmark() {
        XCTAssertNil(BrandConfig(name: "Nacre", urlScheme: "n").wordmark.italic)
    }
}

final class FormattingTests: XCTestCase {
    let ptBR = Locale(identifier: "pt_BR")

    func testElapsed() {
        XCTAssertEqual(Formatting.elapsed(192), "03:12")
        XCTAssertEqual(Formatting.elapsed(0), "00:00")
        XCTAssertEqual(Formatting.elapsed(-5), "00:00")
        XCTAssertEqual(Formatting.elapsed(3_792), "1:03:12")
    }

    func testQuantities() {
        XCTAssertEqual(Formatting.quantity(Quantity(8, .units), locale: ptBR), "8 U")
        XCTAssertEqual(Formatting.quantity(Quantity(0.4, .milliliters), locale: ptBR), "0,4 ml")
        XCTAssertEqual(Formatting.quantity(Quantity(0.4, .milliliters), locale: Locale(identifier: "en")), "0.4 ml")
    }

    func testDates() {
        let tz = TimeZone(identifier: "America/Sao_Paulo")!
        var c = Calendar(identifier: .gregorian)
        c.timeZone = tz
        let date = c.date(from: DateComponents(year: 2026, month: 12, day: 10, hour: 15, minute: 30))!
        XCTAssertEqual(Formatting.dayMonth(date, locale: ptBR, timeZone: tz), "10 dez")
        XCTAssertEqual(Formatting.time(date, timeZone: tz), "15:30")
        XCTAssertEqual(Formatting.monthYear(date, timeZone: tz), "12/2026")
        XCTAssertEqual(Formatting.stamp(date, now: date.addingTimeInterval(3600), locale: ptBR, timeZone: tz), "15:30")
        XCTAssertEqual(Formatting.stamp(date, now: date.addingTimeInterval(86_400), locale: ptBR, timeZone: tz), "10 dez · 15:30")
    }

    func testInitials() {
        XCTAssertEqual(Formatting.initials("Helena Duarte"), "HD")
        XCTAssertEqual(Formatting.initials("bianca"), "B")
        XCTAssertEqual(Formatting.initials("  "), "")
    }

    func testMoney() {
        let s = Formatting.money(Money(amountCents: 89_000), locale: ptBR)
        XCTAssertTrue(s.contains("890,00"), s)
        XCTAssertTrue(s.contains("R$"), s)
    }
}

final class ClinicalModelTests: XCTestCase {
    func testStockExpiryStates() {
        let now = Date(timeIntervalSince1970: 1_796_000_000)
        func lot(days: Double) -> StockLot {
            StockLot(id: LotID(rawValue: "l"), code: "H-1", productId: ProductID(rawValue: "p"), productName: "Hialuronidase",
                     productKind: .hyaluronidase, remaining: Quantity(2, .vials), packages: 2, location: nil,
                     expiresAt: now.addingTimeInterval(days * 86_400))
        }
        XCTAssertEqual(lot(days: 200).expiryState(at: now), .valid)
        XCTAssertEqual(lot(days: 30).expiryState(at: now), .expiringSoon)
        XCTAssertEqual(lot(days: 0).expiryState(at: now), .expired)
        XCTAssertEqual(lot(days: -1).expiryState(at: now), .expired)
    }

    func testConsentValidity() {
        let now = Date(timeIntervalSince1970: 1_796_000_000)
        let patient = PatientSummary(id: PatientID(rawValue: "p"), displayName: "X", subjectRef: "s", consents: [
            ConsentRecord(purpose: .faceCapture, grantedAt: now.addingTimeInterval(-100)),
            ConsentRecord(purpose: .explanationVideo, grantedAt: now.addingTimeInterval(-100), revokedAt: now.addingTimeInterval(-10)),
        ])
        XCTAssertTrue(patient.hasConsent(.faceCapture, at: now))
        XCTAssertFalse(patient.hasConsent(.explanationVideo, at: now))
        XCTAssertFalse(patient.hasConsent(.mediaSharing, at: now))
    }

    func testConsentPurposesTheAppDoesNotActOnAreKept() throws {
        let json = Data(#"[{"purpose":"care_followup","grantedAt":"2026-11-01T10:00:00Z"},{"purpose":"face_capture","grantedAt":"2026-11-01T10:00:00Z"}]"#.utf8)
        let records = try JSONCoding.makeDecoder().decode([ConsentRecord].self, from: json)
        XCTAssertEqual(records.map(\.purpose.rawValue), ["care_followup", "face_capture"])
        XCTAssertEqual(records[1].purpose, .faceCapture)
        let encoded = try JSONCoding.makeEncoder().encode(records[0].purpose)
        XCTAssertEqual(String(decoding: encoded, as: UTF8.self), #""care_followup""#)
        XCTAssertEqual(ConsentPurpose.allCases, [.faceCapture, .explanationVideo, .mediaSharing])
    }

    func testAFailedProposalSaysWhyAndNothingElseDoes() {
        func proposal(_ status: AIProposal.Status, _ code: String?) -> AIProposal {
            AIProposal(id: ProposalID(rawValue: "p"), actionId: "records.create", input: .object([:]), rationale: "r", summary: "s",
                       effects: [], cost: nil, status: status, createdAt: Date(), errorCode: code)
        }
        XCTAssertNil(proposal(.executed, nil).failureText)
        XCTAssertNil(proposal(.pending, nil).failureText)
        XCTAssertEqual(proposal(.failed, "validation_failed").failureText, L10n.tr("proposal.failed.validation_failed"))
        XCTAssertEqual(proposal(.failed, "something_new").failureText, L10n.tr("proposal.failed"))
        XCTAssertEqual(proposal(.failed, nil).failureText, L10n.tr("proposal.failed"))
    }

    func testPermissionSetDefaultDeny() throws {
        let set = PermissionSet([.scanCapture])
        XCTAssertTrue(set.allows(.scanCapture))
        XCTAssertFalse(set.allows(.scanUpload))
        XCTAssertFalse(PermissionSet.none.allows(.scanCapture))
        // Only exact server keys count: no wildcard or prefix is ever inferred.
        XCTAssertFalse(PermissionSet(["face3d.*"]).allows(.scanCapture))
        let data = try JSONCoding.makeEncoder().encode(PermissionSet([.scanUpload, .scanCapture]))
        XCTAssertEqual(String(data: data, encoding: .utf8), #"["face3d.scan.capture","files.scan_package.upload"]"#)
    }
}
