import XCTest
@testable import Auth
import Core
import Networking
import NetworkingMock

struct FakePasskeys: PasskeyAuthenticating {
    func assertion(for options: PasskeyAssertionOptions) async throws -> PasskeyAssertion {
        PasskeyAssertion(credentialId: options.allowCredentialIds[0], clientDataJSON: "e30", authenticatorData: "AA", signature: "c2ln", userHandle: nil)
    }
}

@MainActor
final class AuthFlowTests: XCTestCase {
    var clock: ManualClock!
    var api: MockAPIClient!
    var secrets: InMemorySecretStore!
    var session: SessionManager!

    override func setUp() async throws {
        clock = ManualClock(start: Date())
        api = MockAPIClient(configuration: .instant, clock: clock)
        secrets = InMemorySecretStore()
        session = try SessionManager(secrets: secrets, clock: clock, locale: "pt-BR", appVersion: "1.0.0 (1)")
        await session.attach(api: api)
        api.attach(contextProvider: session)
    }

    func makeModel() -> AuthFlowModel {
        AuthFlowModel(api: api, session: session, passkeys: FakePasskeys(), deviceName: "iPhone de teste")
    }

    func testTOTPSignInEstablishesSession() async throws {
        let model = makeModel()
        model.email = "marina@aurora.dev"
        model.password = "Aurora#2026"
        XCTAssertTrue(model.canSubmitCredentials)
        await model.submitCredentials()
        guard case .secondFactor(_, .totp) = model.step else { return XCTFail("\(model.step)") }
        XCTAssertEqual(model.password, "", "the password is not kept in memory after use")
        model.code = TOTP.code(secretBase32: "JBSWY3DPEHPK3PXP", at: clock.now())!
        await model.submitCode()
        XCTAssertEqual(model.step, .done)
        let signedIn = await session.isSignedIn
        XCTAssertTrue(signedIn)
        let ctx = try await session.requestContext(refreshingIfNeeded: false)
        XCTAssertNotNil(ctx.accessToken)
        XCTAssertEqual(ctx.clinicId, DevelopmentSeed.clinicId, "a single membership is selected automatically")
        XCTAssertNotNil(try secrets.data(for: SessionManager.sessionKey))
    }

    func testWrongCodeShowsMessageAndStays() async {
        let model = makeModel()
        model.email = "marina@aurora.dev"
        model.password = "Aurora#2026"
        await model.submitCredentials()
        model.code = "000000"
        await model.submitCode()
        XCTAssertEqual(model.errorMessage, L10n.tr("auth.error.invalid_code"))
        XCTAssertEqual(model.code, "", "a refused code is cleared for the next one")
        if case .secondFactor = model.step {} else { XCTFail("left the 2FA step") }
    }

    func testWrongPassword() async {
        let model = makeModel()
        model.email = "marina@aurora.dev"
        model.password = "nope"
        await model.submitCredentials()
        XCTAssertEqual(model.step, .credentials)
        XCTAssertEqual(model.errorMessage, L10n.tr("auth.error.invalid_credentials"))
    }

    func testEnrollmentIsMandatoryAndShowsRecoveryCodesOnce() async throws {
        let model = makeModel()
        model.email = "recepcao@aurora.dev"
        model.password = "Recepcao#2026"
        await model.submitCredentials()
        guard case .enrollment(_, let enrollment) = model.step else { return XCTFail("\(model.step)") }
        model.code = TOTP.code(secretBase32: enrollment.secret, at: clock.now())!
        await model.submitCode()
        guard case .recoveryCodes(let codes) = model.step else { return XCTFail("\(model.step)") }
        XCTAssertEqual(codes.count, 10)
        XCTAssertTrue(codes.allSatisfy { $0.range(of: "^[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}$", options: .regularExpression) != nil },
                      "the server's format: \(codes)")
        let before = await session.isSignedIn
        XCTAssertFalse(before, "the session starts only after the codes were acknowledged")
        await model.acknowledgeRecoveryCodes()
        XCTAssertEqual(model.step, .done)
    }

    func testRecoveryCodeAndPasskeyPaths() async {
        let model = makeModel()
        model.email = "marina@aurora.dev"
        model.password = "Aurora#2026"
        await model.submitCredentials()
        model.switchMethod(.recoveryCode)
        model.code = "P4TV-8NRA"
        XCTAssertFalse(model.canSubmitCode, "recovery codes have twelve characters")
        model.code = "P4TV-8NRA-6ZJE"
        XCTAssertTrue(model.canSubmitCode)
        await model.submitCode()
        XCTAssertEqual(model.step, .done)
        XCTAssertEqual(model.remainingRecoveryCodes, 9)

        let second = makeModel()
        second.email = "marina@aurora.dev"
        second.password = "Aurora#2026"
        await second.submitCredentials()
        await second.usePasskey()
        XCTAssertEqual(second.step, .done)
    }

    func testEmailValidation() {
        XCTAssertTrue(AuthFlowModel.isPlausibleEmail("a@b.co"))
        XCTAssertFalse(AuthFlowModel.isPlausibleEmail("a@b"))
        XCTAssertFalse(AuthFlowModel.isPlausibleEmail("@b.co"))
        XCTAssertFalse(AuthFlowModel.isPlausibleEmail("a b@c.co"))
        XCTAssertFalse(AuthFlowModel.isPlausibleEmail("a@.co"))
    }
}

final class SessionManagerTests: XCTestCase {
    func signedIn() async throws -> (SessionManager, MockAPIClient, ManualClock, InMemorySecretStore) {
        let clock = ManualClock(start: Date())
        let api = MockAPIClient(configuration: .instant, clock: clock)
        let secrets = InMemorySecretStore()
        let session = try SessionManager(secrets: secrets, clock: clock, locale: "pt-BR", appVersion: "1")
        await session.attach(api: api)
        api.attach(contextProvider: session)
        let ch = try await api.send(API.Auth.SignIn(email: "marina@aurora.dev", password: "Aurora#2026", deviceName: "t"), options: RequestOptions(idempotencyKey: "a"))
        let r = try await api.send(API.Auth.VerifyTOTP(challengeId: ch.challengeId, code: TOTP.code(secretBase32: "JBSWY3DPEHPK3PXP", at: clock.now())!),
                                   options: RequestOptions(idempotencyKey: "b"))
        try await session.establish(r)
        return (session, api, clock, secrets)
    }

    func testDeviceIdIsStable() throws {
        let store = InMemorySecretStore()
        let a = try DeviceIdentity.deviceId(in: store)
        let b = try DeviceIdentity.deviceId(in: store)
        XCTAssertEqual(a, b)
        XCTAssertNotNil(UUID(uuidString: a))
    }

    func testDataKeyIsCreatedOnceAnd32Bytes() throws {
        let store = InMemorySecretStore()
        let p = KeychainDataKeyProvider(store: store)
        let k1 = try p.dataEncryptionKey()
        XCTAssertEqual(k1.count, 32)
        XCTAssertEqual(try p.dataEncryptionKey(), k1)
    }

    func testExpiringTokenIsRefreshedOnceForConcurrentCalls() async throws {
        let (session, api, clock, _) = try await signedIn()
        let before = await session.current!.tokens
        clock.advance(by: 15 * 60 - 30)
        async let a = session.requestContext(refreshingIfNeeded: true)
        async let b = session.requestContext(refreshingIfNeeded: true)
        async let c = session.requestContext(refreshingIfNeeded: true)
        let contexts = try await [a, b, c]
        XCTAssertEqual(Set(contexts.map(\.accessToken)).count, 1)
        let after = await session.current!.tokens
        XCTAssertNotEqual(after.refreshToken, before.refreshToken)
        // The rotated token works and the API accepts the new access token.
        _ = try await api.send(API.Auth.Me())
    }

    func testRejectedRefreshSignsOut() async throws {
        let (session, api, clock, secrets) = try await signedIn()
        let events = await session.events()
        // Revoke by replaying: refresh once directly, then the stored (old) token is reused.
        let old = await session.current!.tokens.refreshToken
        _ = try await api.send(API.Auth.Refresh(refreshToken: old), options: RequestOptions(idempotencyKey: "x"))
        clock.advance(by: 15 * 60)
        do {
            _ = try await session.requestContext(refreshingIfNeeded: true)
            XCTFail("expected sign-out")
        } catch let e as APIError {
            XCTAssertTrue(e.requiresSignIn)
        }
        let signedIn = await session.isSignedIn
        XCTAssertFalse(signedIn)
        XCTAssertNil(try secrets.data(for: SessionManager.sessionKey))
        var iterator = events.makeAsyncIterator()
        let first = await iterator.next()
        XCTAssertEqual(first, .signedOut(reason: .sessionExpired))
    }

    func testSessionSurvivesRelaunchAndSignOutClears() async throws {
        let (session, api, clock, secrets) = try await signedIn()
        let relaunched = try SessionManager(secrets: secrets, clock: clock, locale: "pt-BR", appVersion: "1")
        let restored = await relaunched.current
        let original = await session.current
        XCTAssertEqual(restored, original)
        await relaunched.attach(api: api)
        await relaunched.signOut()
        XCTAssertNil(try secrets.data(for: SessionManager.sessionKey))
        XCTAssertNotNil(try secrets.data(for: DeviceIdentity.key), "the device id outlives sessions")
    }

    func testPasskeysOnlyForTheAppsAssociatedDomain() {
        XCTAssertTrue(PasskeyDomain.allows(relyingPartyId: "altera.example", associatedDomain: "altera.example"))
        XCTAssertTrue(PasskeyDomain.allows(relyingPartyId: "altera.example", associatedDomain: "app.altera.example"))
        XCTAssertTrue(PasskeyDomain.allows(relyingPartyId: "ALTERA.example", associatedDomain: "altera.example"))
        XCTAssertFalse(PasskeyDomain.allows(relyingPartyId: "evil.example", associatedDomain: "altera.example"))
        XCTAssertFalse(PasskeyDomain.allows(relyingPartyId: "xaltera.example", associatedDomain: "altera.example"))
        XCTAssertFalse(PasskeyDomain.allows(relyingPartyId: "app.altera.example", associatedDomain: "altera.example"))
        XCTAssertFalse(PasskeyDomain.allows(relyingPartyId: "altera.example", associatedDomain: nil))
        XCTAssertFalse(PasskeyDomain.allows(relyingPartyId: "", associatedDomain: "altera.example"))
    }
}
