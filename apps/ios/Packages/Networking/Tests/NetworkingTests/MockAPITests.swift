import XCTest
@testable import Networking
@testable import NetworkingMock
import Core

final class MockAuthTests: XCTestCase {
    func testTOTPAndBase32Vectors() {
        // RFC 6238 test secret "12345678901234567890" (SHA-1), T = 59 s → 94287082 (8 digits) → last 6 "287082".
        let secret = Base32.encode(Array("12345678901234567890".utf8))
        XCTAssertEqual(secret, "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ")
        XCTAssertEqual(TOTP.code(secretBase32: secret, at: Date(timeIntervalSince1970: 59)), "287082")
        XCTAssertEqual(TOTP.code(secretBase32: secret, at: Date(timeIntervalSince1970: 1_111_111_109)), "081804")
        XCTAssertEqual(Base32.decode(secret), Array("12345678901234567890".utf8))
        XCTAssertTrue(TOTP.verify("287082", secretBase32: secret, at: Date(timeIntervalSince1970: 80)))
        XCTAssertFalse(TOTP.verify("287082", secretBase32: secret, at: Date(timeIntervalSince1970: 200)))
        XCTAssertFalse(TOTP.verify("28708a", secretBase32: secret, at: Date(timeIntervalSince1970: 59)))
    }

    func testSignInRequiresSecondFactor() async throws {
        let client = MockAPIClient(configuration: .instant)
        let challenge = try await client.send(API.Auth.SignIn(email: "Marina@Aurora.dev", password: "Aurora#2026", deviceName: "t"), options: key())
        XCTAssertEqual(challenge.status, .secondFactorRequired)
        XCTAssertEqual(challenge.methods, [.totp, .passkey, .recoveryCode])
        do {
            _ = try await client.send(API.Auth.SignIn(email: "marina@aurora.dev", password: "wrong", deviceName: "t"), options: key())
            XCTFail("expected failure")
        } catch let e as APIError {
            XCTAssertEqual(e.code, .invalidCredentials)
            XCTAssertEqual(e.httpStatus, 401)
        }
    }

    func testWrongCodesAreRateLimited() async throws {
        let client = MockAPIClient(configuration: .instant)
        let challenge = try await client.send(API.Auth.SignIn(email: "marina@aurora.dev", password: "Aurora#2026", deviceName: "t"), options: key())
        for _ in 0..<5 {
            do { _ = try await client.send(API.Auth.VerifyTOTP(challengeId: challenge.challengeId, code: "000000"), options: key()) }
            catch let e as APIError { XCTAssertEqual(e.code, .invalidCode) }
        }
        do {
            _ = try await client.send(API.Auth.VerifyTOTP(challengeId: challenge.challengeId, code: "000000"), options: key())
            XCTFail("expected rate limit")
        } catch let e as APIError {
            XCTAssertEqual(e.code, .rateLimited)
        }
    }

    func testEnrollmentFlowIssuesRecoveryCodes() async throws {
        let clock = ManualClock(start: Date())
        let client = MockAPIClient(configuration: .instant, clock: clock)
        let challenge = try await client.send(API.Auth.SignIn(email: "recepcao@aurora.dev", password: "Recepcao#2026", deviceName: "t"), options: key())
        XCTAssertEqual(challenge.status, .enrollmentRequired)
        let secret = try XCTUnwrap(challenge.enrollment?.secret)
        XCTAssertTrue(challenge.enrollment!.otpauthURI.hasPrefix("otpauth://totp/"))
        let code = TOTP.code(secretBase32: secret, at: clock.now())!
        let result = try await client.send(API.Auth.ConfirmTOTPEnrollment(challengeId: challenge.challengeId, code: code), options: key())
        XCTAssertEqual(result.recoveryCodes?.count, 10)
        XCTAssertEqual(result.memberships.first?.permissions.allows(.scanCapture), false)
    }

    func testRecoveryCodeIsSingleUse() async throws {
        let client = MockAPIClient(configuration: .instant)
        let c1 = try await client.send(API.Auth.SignIn(email: "marina@aurora.dev", password: "Aurora#2026", deviceName: "t"), options: key())
        let r = try await client.send(API.Auth.VerifyRecoveryCode(challengeId: c1.challengeId, code: "7kq2m9xd4hcw"), options: key())
        XCTAssertEqual(r.remainingRecoveryCodes, 9)
        let c2 = try await client.send(API.Auth.SignIn(email: "marina@aurora.dev", password: "Aurora#2026", deviceName: "t"), options: key())
        do {
            _ = try await client.send(API.Auth.VerifyRecoveryCode(challengeId: c2.challengeId, code: "7KQ2-M9XD-4HCW"), options: key())
            XCTFail("reused recovery code accepted")
        } catch let e as APIError { XCTAssertEqual(e.code, .invalidCode) }
    }

    func testRefreshRotatesAndReuseRevokesFamily() async throws {
        let (client, provider, result) = try await TestEnv.signedInClient()
        let rotated = try await client.send(API.Auth.Refresh(refreshToken: result.tokens.refreshToken), options: key())
        XCTAssertNotEqual(rotated.refreshToken, result.tokens.refreshToken)
        // Replaying the old token revokes the family, including the rotated one.
        do {
            _ = try await client.send(API.Auth.Refresh(refreshToken: result.tokens.refreshToken), options: key())
            XCTFail("reuse accepted")
        } catch let e as APIError { XCTAssertTrue(e.requiresSignIn) }
        do {
            _ = try await client.send(API.Auth.Refresh(refreshToken: rotated.refreshToken), options: key())
            XCTFail("family not revoked")
        } catch let e as APIError { XCTAssertEqual(e.code, .invalidGrant) }
        _ = provider
    }

    func testRefreshIsBoundToDevice() async throws {
        let (client, provider, result) = try await TestEnv.signedInClient()
        provider.state.withLock { $0.deviceId = "another-device" }
        do {
            _ = try await client.send(API.Auth.Refresh(refreshToken: result.tokens.refreshToken), options: key())
            XCTFail("refresh from another device accepted")
        } catch let e as APIError { XCTAssertEqual(e.code, .invalidGrant) }
    }

    func testExpiredAccessToken() async throws {
        let (client, _, _) = try await TestEnv.signedInClient()
        await client.server.expireAccessTokens()
        do {
            _ = try await client.send(API.Auth.Me())
            XCTFail("expired token accepted")
        } catch let e as APIError { XCTAssertEqual(e.code, .invalidToken) }
    }
}

final class MockDomainTests: XCTestCase {
    func todayString() -> String {
        var c = Calendar(identifier: .gregorian)
        c.timeZone = Formatting.defaultTimeZone
        let d = c.dateComponents([.year, .month, .day], from: Date())
        return String(format: "%04d-%02d-%02d", d.year!, d.month!, d.day!)
    }

    func testAgendaKeysetPaging() async throws {
        let (client, _, result) = try await TestEnv.signedInClient()
        let clinic = result.memberships[0].clinicId
        let p1 = try await client.send(API.Agenda.Sessions(clinicId: clinic, day: todayString(), limit: 2))
        XCTAssertEqual(p1.items.count, 2)
        let p2 = try await client.send(API.Agenda.Sessions(clinicId: clinic, day: todayString(), limit: 2, cursor: p1.nextCursor))
        let p3 = try await client.send(API.Agenda.Sessions(clinicId: clinic, day: todayString(), limit: 2, cursor: p2.nextCursor))
        XCTAssertEqual(p3.items.count, 1)
        XCTAssertNil(p3.nextCursor)
        XCTAssertEqual(Set((p1.items + p2.items + p3.items).map(\.id)).count, 5)
    }

    func testTenantAndPermissionsAreEnforced() async throws {
        let (client, provider, result) = try await TestEnv.signedInClient()
        provider.state.withLock { $0.clinicId = ClinicID(rawValue: "foreign") }
        do {
            _ = try await client.send(API.Emergency.Protocols(clinicId: result.memberships[0].clinicId))
            XCTFail("foreign tenant accepted")
        } catch let e as APIError { XCTAssertEqual(e.code, .permissionDenied) }

        // Reception has no clinical permissions.
        let clock = ManualClock(start: Date())
        let rc = MockAPIClient(configuration: .instant, clock: clock)
        let rp = TestContextProvider()
        rc.attach(contextProvider: rp)
        let ch = try await rc.send(API.Auth.SignIn(email: "recepcao@aurora.dev", password: "Recepcao#2026", deviceName: "t"), options: key())
        let enrolled = try await rc.send(API.Auth.ConfirmTOTPEnrollment(challengeId: ch.challengeId, code: TOTP.code(secretBase32: ch.enrollment!.secret, at: clock.now())!), options: key())
        rp.signIn(enrolled)
        do {
            _ = try await rc.send(API.Records.Structure(sessionId: nil, transcript: "4 U glabela", locale: "pt-BR"), options: key())
            XCTFail("reception structured a record")
        } catch let e as APIError {
            XCTAssertEqual(e.code, .permissionDenied)
            XCTAssertEqual(e.details?["permission"]?.stringValue, "voice.dictation.use")
        }
    }

    func testMutationsNeedIdempotencyKeyAndReplay() async throws {
        let (client, _, _) = try await TestEnv.signedInClient()
        do {
            _ = try await client.send(API.Records.Structure(sessionId: nil, transcript: "4 U glabela", locale: "pt-BR"))
            XCTFail("mutation without key accepted")
        } catch let e as APIError { XCTAssertEqual(e.code, .validationFailed) }
        let draft = try await client.send(API.Records.Structure(sessionId: nil, transcript: "4 U glabela lote TX-88A1", locale: "pt-BR"), options: key())
        let k = RequestOptions(idempotencyKey: "same-key")
        let p1 = try await client.send(API.Proposals.Create(actionId: "records.create", input: try JSONValue.from(draft), rationale: "voz"), options: k)
        let p2 = try await client.send(API.Proposals.Create(actionId: "records.create", input: try JSONValue.from(draft), rationale: "voz"), options: k)
        XCTAssertEqual(p1.id, p2.id, "replay must return the original response")
    }

    func testRecordProposalExecutesOnlyOnConfirmAndUpdatesStock() async throws {
        let (client, _, _) = try await TestEnv.signedInClient()
        let draft = try await client.send(API.Records.Structure(sessionId: nil, transcript: "Toxina A, 8 unidades na glabela, lote TX-88A1.", locale: "pt-BR"), options: key())
        XCTAssertEqual(draft.applications.first?.lot?.productName, "Toxina A 100U")
        let proposal = try await client.send(API.Proposals.Create(actionId: "records.create", input: try JSONValue.from(draft), rationale: "voz"), options: key())
        XCTAssertEqual(proposal.status, .pending)
        XCTAssertTrue(proposal.effects.contains("Estoque −8 U"))
        let recordsBefore = await client.server.createdRecords().count
        XCTAssertEqual(recordsBefore, 0, "nothing runs before confirmation")
        let confirmed = try await client.send(API.Proposals.Confirm(id: proposal.id), options: key())
        XCTAssertEqual(confirmed.proposal.status, .executed)
        XCTAssertNotNil(confirmed.result?["recordId"]?.stringValue)
        let toxin = await client.server.currentStock().first { $0.code == "TX-88A1" }
        XCTAssertEqual(toxin?.remaining.value, 392)
        do {
            _ = try await client.send(API.Proposals.Confirm(id: proposal.id), options: key())
            XCTFail("double confirmation")
        } catch let e as APIError { XCTAssertEqual(e.code, .conflict) }
    }

    func testRejectedProposalNeverRuns() async throws {
        let (client, _, _) = try await TestEnv.signedInClient()
        let reply = try await client.send(API.Copilot.Ask(conversationId: nil, message: "Tenho estoque para amanhã?", viaVoice: false, locale: "pt-BR"), options: key())
        guard case .stockCheck(let title, let lines) = reply.blocks.first else { return XCTFail("no stock block") }
        XCTAssertEqual(title, "5 atendimentos amanhã")
        XCTAssertEqual(lines.map(\.sufficient), [true, true, false])
        let proposal = try XCTUnwrap(reply.proposals.first)
        XCTAssertEqual(proposal.cost, Money(amountCents: 89_000))
        let rejected = try await client.send(API.Proposals.Reject(id: proposal.id, reason: nil), options: key())
        XCTAssertEqual(rejected.status, .rejected)
        do {
            _ = try await client.send(API.Proposals.Confirm(id: proposal.id), options: key())
            XCTFail("rejected proposal executed")
        } catch let e as APIError { XCTAssertEqual(e.code, .conflict) }
    }

    func testLayerPacksAreReportedNotInstalled() async throws {
        let (client, _, _) = try await TestEnv.signedInClient()
        let packs = try await client.send(API.Mirror.LayerPacks())
        XCTAssertFalse(packs.isEmpty)
        XCTAssertTrue(packs.allSatisfy { $0.status == .notInstalled })
    }

    func testOfflineAndInjectedFailures() async throws {
        let (client, _, _) = try await TestEnv.signedInClient()
        client.setOffline(true)
        do { _ = try await client.send(API.Auth.Me()); XCTFail() } catch let e as APIError { XCTAssertEqual(e.code, .offline) }
        client.setOffline(false)
        client.failNext("me.get", with: APIError(code: .unavailable, message: "x"))
        do { _ = try await client.send(API.Auth.Me()); XCTFail() } catch let e as APIError { XCTAssertEqual(e.code, .unavailable) }
        _ = try await client.send(API.Auth.Me())
    }

    func testIncidentIsIdempotent() async throws {
        let (client, _, result) = try await TestEnv.signedInClient()
        let incident = IncidentID(UUID())
        let header = IncidentHeader(id: incident, sessionId: nil, patientId: nil, protocolId: ProtocolID(rawValue: "p"), protocolVersion: "1",
                                    startedAt: Date(), context: nil)
        _ = try await client.send(API.Emergency.OpenIncident(header: header), options: key())
        let e = IncidentEvent(id: "e1", incidentId: incident, kind: .started, stepId: nil, occurredAt: Date(), elapsedSeconds: 0, note: nil, recordedBy: result.user.id)
        _ = try await client.send(API.Emergency.AppendEvents(incidentId: incident, events: [e]), options: key())
        _ = try await client.send(API.Emergency.AppendEvents(incidentId: incident, events: [e]), options: key())
        let stored = await client.server.recordedIncidentEvents(incident)
        XCTAssertEqual(stored.count, 1)
    }
}
