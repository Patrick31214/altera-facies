import Foundation
import XCTest
import Core
import Networking
import Auth

/// Sign-in on the real API exactly as the app does it: e-mail and password, then the mandatory
/// second factor (TOTP, passkey or a recovery code), enrolment when the account has none, rotating
/// refresh tokens bound to the installation, step-up for sensitive actions, and sign-out on this
/// device or on every device.
final class AuthContractTests: XCTestCase {
    override func setUp() { continueAfterFailure = false }

    func testSignInWithTheAuthenticatorCodeAndMe() async throws {
        let device = try Live.Device()
        let result = try await device.signIn(Live.Seed.owner)
        XCTAssertEqual(result.user.email, Live.Seed.owner)
        XCTAssertNil(result.recoveryCodes, "codes are shown only after enrolment or a recovery sign-in")
        XCTAssertGreaterThan(result.tokens.accessTokenExpiresAt, Date())
        XCTAssertGreaterThan(result.tokens.refreshTokenExpiresAt, result.tokens.accessTokenExpiresAt)
        let centro = try XCTUnwrap(result.memberships.first { $0.clinicName.contains("Centro") })
        XCTAssertFalse(centro.permissions.granted.isEmpty, "the units come with the person's permissions")

        let me = try await device.api.send(API.Auth.Me())
        XCTAssertEqual(me.user.id, result.user.id)
        XCTAssertEqual(Set(me.memberships.map(\.clinicId)), Set(result.memberships.map(\.clinicId)))
    }

    func testWrongPasswordAndWrongCodeAreRefusedWithTheEnvelope() async throws {
        let device = try Live.Device()
        await device.attach()
        await XCTAssertAPIError(.invalidCredentials, status: 401) {
            try await device.api.send(API.Auth.SignIn(email: Live.Seed.reception, password: "not-the-password", deviceName: device.name))
        }
        // An unknown account answers exactly like a wrong password (nothing is revealed).
        await XCTAssertAPIError(.invalidCredentials, status: 401) {
            try await device.api.send(API.Auth.SignIn(email: "nobody-\(UUID().uuidString.prefix(8))@aurora.local", password: "x", deviceName: device.name))
        }
        let challenge = try await device.api.send(API.Auth.SignIn(email: Live.Seed.reception, password: Live.Seed.password, deviceName: device.name))
        XCTAssertEqual(challenge.status, .secondFactorRequired)
        XCTAssertTrue(challenge.methods.contains(.totp))
        XCTAssertTrue(challenge.methods.contains(.recoveryCode))
        XCTAssertNil(challenge.enrollment)
        await XCTAssertAPIError(.invalidCode) {
            try await device.api.send(API.Auth.VerifyTOTP(challengeId: challenge.challengeId, code: "000000"))
        }
        // The challenge belongs to this installation.
        let other = try Live.Device()
        await other.attach()
        let code = await Live.TOTPClock.shared.code(for: Live.Seed.reception, secret: Live.Seed.totpSecret)
        await XCTAssertAPIError(.deviceMismatch) {
            try await other.api.send(API.Auth.VerifyTOTP(challengeId: challenge.challengeId, code: code))
        }
        // Signed out, an authenticated call is refused.
        await XCTAssertAPIError(.unauthenticated) { try await other.api.send(API.Auth.Me()) }
    }

    /// A new member's first sign-in in the app: enrolment, recovery codes, a passkey, then signing
    /// in with each factor.
    func testEnrolmentRecoveryCodesAndPasskeys() async throws {
        let owner = try Live.Device(name: "iPhone da Marina")
        try await owner.signIn(Live.Seed.owner)
        let email = "membro-\(UUID().uuidString.prefix(8).lowercased())@aurora.local"
        let password = "Contrato-\(UUID().uuidString)"
        let centro = try await owner.membership
        let invitation = try await owner.api.send(Live.Raw(operationId: "team.invitation.create", method: .post, path: "/team/invitations",
                                                           body: .object(["email": .string(email), "displayName": .string("Pessoa de Teste"),
                                                                          "clinicIds": .array([.string(centro.clinicId.rawValue)])])))
        let link = try XCTUnwrap(invitation["link"]?.string)
        let token = try XCTUnwrap(link.split(separator: "/").last.map(String.init))
        let device = try Live.Device(name: "iPhone de Teste")
        await device.attach()
        _ = try await device.api.send(Live.Raw(operationId: "auth.invitation.accept", method: .post, path: "/auth/invitations/accept",
                                               body: .object(["token": .string(token), "displayName": .string("Pessoa de Teste"), "password": .string(password)]),
                                               requiresAuth: false, requiresTenant: false))

        // 2FA is mandatory: the first sign-in enrols the authenticator.
        let challenge = try await device.api.send(API.Auth.SignIn(email: email, password: password, deviceName: device.name))
        XCTAssertEqual(challenge.status, .enrollmentRequired)
        XCTAssertEqual(challenge.methods, [.totp])
        let enrollment = try XCTUnwrap(challenge.enrollment)
        XCTAssertTrue(enrollment.otpauthURI.hasPrefix("otpauth://totp/"))
        XCTAssertEqual(enrollment.digits, 6)
        XCTAssertEqual(enrollment.period, 30)
        await XCTAssertAPIError(.invalidCode) {
            try await device.api.send(API.Auth.ConfirmTOTPEnrollment(challengeId: challenge.challengeId, code: "000000"))
        }
        let enrolled = try await device.api.send(API.Auth.ConfirmTOTPEnrollment(
            challengeId: challenge.challengeId, code: await Live.TOTPClock.shared.code(for: email, secret: enrollment.secret)))
        let codes = try XCTUnwrap(enrolled.recoveryCodes, "recovery codes are shown once, right after enrolment")
        XCTAssertGreaterThanOrEqual(codes.count, 8)
        for code in codes {
            XCTAssertEqual(code.filter { $0.isLetter || $0.isNumber }.count, 12, "the app's entry expects 12 characters: \(code)")
        }
        try await device.session.establish(enrolled)

        // A passkey, registered from the security settings while the sign-in is recent.
        let passkey = try SoftwarePasskey()
        let options = try await device.api.send(Live.Raw(operationId: "account.security.passkey_options", method: .post,
                                                         path: "/account/security/passkeys/options", body: .object([:]), requiresTenant: false))
        let registrationChallenge = try XCTUnwrap(options["options"]?["challenge"]?.string)
        _ = try await device.api.send(Live.Raw(operationId: "account.security.passkey_add", method: .post, path: "/account/security/passkeys",
                                               body: .object(["response": try passkey.register(challenge: registrationChallenge), "name": .string("iPhone de Teste")]),
                                               requiresTenant: false))
        await device.session.signOut()

        // Signing in with the passkey (ASAuthorization's assertion, as the app sends it).
        let second = try await device.api.send(API.Auth.SignIn(email: email, password: password, deviceName: device.name))
        XCTAssertEqual(second.status, .secondFactorRequired)
        XCTAssertTrue(second.methods.contains(.passkey))
        let assertionOptions = try await device.api.send(API.Auth.PasskeyOptions(challengeId: second.challengeId))
        XCTAssertEqual(assertionOptions.relyingPartyId, passkey.rpId)
        XCTAssertEqual(assertionOptions.allowCredentialIds, [passkey.id])
        XCTAssertTrue(PasskeyDomain.allows(relyingPartyId: assertionOptions.relyingPartyId, associatedDomain: "localhost"))
        let a = try passkey.assert(challenge: assertionOptions.challenge)
        let viaPasskey = try await device.api.send(API.Auth.PasskeyVerify(challengeId: second.challengeId, assertion: PasskeyAssertion(
            credentialId: passkey.id, clientDataJSON: a.clientDataJSON, authenticatorData: a.authenticatorData, signature: a.signature, userHandle: nil)))
        XCTAssertEqual(viaPasskey.user.email, email)
        try await device.session.establish(viaPasskey)

        // Step-up with the passkey (the app's sheet offers it when the account has one).
        let stepUpOptions = try await device.api.send(API.Security.StepUpPasskeyOptions())
        let stepUpChallenge = try XCTUnwrap(stepUpOptions.options["challenge"]?.string)
        let s = try passkey.assert(challenge: stepUpChallenge)
        let stepUp = try await device.api.send(API.Security.StepUp(passkeyChallengeId: stepUpOptions.challengeId, response: .object([
            "id": .string(passkey.id), "rawId": .string(passkey.id), "type": .string("public-key"),
            "response": .object(["clientDataJSON": .string(s.clientDataJSON), "authenticatorData": .string(s.authenticatorData), "signature": .string(s.signature)]),
            "clientExtensionResults": .object([:]),
        ])))
        XCTAssertGreaterThan(stepUp.stepUpValidUntil, Date())
        await device.session.signOut()

        // A recovery code signs in once; the same code never again.
        let third = try await device.api.send(API.Auth.SignIn(email: email, password: password, deviceName: device.name))
        let recovered = try await device.api.send(API.Auth.VerifyRecoveryCode(challengeId: third.challengeId, code: codes[0]))
        XCTAssertEqual(recovered.remainingRecoveryCodes, codes.count - 1)
        try await device.session.establish(recovered)
        await device.session.signOut()
        let fourth = try await device.api.send(API.Auth.SignIn(email: email, password: password, deviceName: device.name))
        await XCTAssertAPIError(.invalidCode) {
            try await device.api.send(API.Auth.VerifyRecoveryCode(challengeId: fourth.challengeId, code: codes[0]))
        }
    }

    /// Every refresh returns a new refresh token; reusing an old one ends that session (a stolen
    /// token is useless once the app has refreshed), and the app goes back to sign-in.
    func testRefreshTokensRotateAndAReusedOneEndsTheSession() async throws {
        let device = try Live.Device()
        let result = try await device.signIn(Live.Seed.unitManager)
        let events = Collector(await device.session.events())
        let first = result.tokens
        let rotated = try await device.session.refresh()
        XCTAssertNotEqual(rotated.refreshToken, first.refreshToken)
        XCTAssertNotEqual(rotated.accessToken, first.accessToken)
        _ = try await device.api.send(API.Auth.Me())

        // Only this installation can use its refresh token.
        let thief = try Live.Device()
        await thief.attach()
        await XCTAssertAPIError(.deviceMismatch) { try await thief.api.send(API.Auth.Refresh(refreshToken: rotated.refreshToken)) }

        // The old token again: refused, and the whole session is over.
        await XCTAssertAPIError(.sessionExpired, status: 401) { try await device.api.send(API.Auth.Refresh(refreshToken: first.refreshToken)) }
        do {
            _ = try await device.api.send(API.Auth.Me())
            XCTFail("the session must be over after a refresh token was reused")
        } catch let error as APIError {
            XCTAssertTrue(error.requiresSignIn, "\(error.code.rawValue)")
        }
        let signedOut = await events.next(timeout: 10) { if case .signedOut = $0 { return true } else { return false } }
        XCTAssertEqual(signedOut, .signedOut(reason: .sessionExpired), "the app returns to sign-in (and then to the same screen)")
        let signedIn = await device.session.isSignedIn
        XCTAssertFalse(signedIn)
    }

    /// The client refreshes once when the server refuses an access token, then repeats the call.
    func testARefusedAccessTokenIsRefreshedOnceAndTheCallRepeated() async throws {
        let device = try Live.Device()
        try await device.signIn(Live.Seed.unitManager)
        let stale = StaleFirstContext(session: device.session)
        let client = URLSessionAPIClient(server: device.server, context: stale)
        let me = try await client.send(API.Auth.Me())
        XCTAssertEqual(me.user.email, Live.Seed.unitManager)
        XCTAssertEqual(stale.refreshes.current, 1)
    }

    /// Sign-out here, and on every other device; sensitive actions ask for a fresh second factor.
    func testStepUpAndSignOutOnThisDeviceOrEverywhere() async throws {
        let phone = try Live.Device(name: "iPhone do Rafael")
        let tablet = try Live.Device(name: "iPad do Rafael")
        try await phone.signIn(Live.Seed.professional)
        try await tablet.signIn(Live.Seed.professional)
        _ = try await tablet.api.send(API.Auth.Me())

        // Step-up: the last strong authentication is older than the window (10 minutes).
        try await StackDatabase.ageStepUp(of: phone)
        let stepUpClient = StepUpRetryingClient(base: phone.api)
        let handler = TOTPStepUp(api: phone.api, account: Live.Seed.professional)
        stepUpClient.attach(handler)
        await XCTAssertAPIError(.stepUpRequired, status: 403) {
            try await phone.api.send(Live.Raw(operationId: "account.security.passkey_options", method: .post,
                                              path: "/account/security/passkeys/options", body: .object([:]), requiresTenant: false))
        }
        // A wrong code is refused (the sheet clears it and says so); the session stays signed in.
        await XCTAssertAPIError(.mfaInvalidCode, status: 401) { try await phone.api.send(API.Security.StepUp(totp: "000000")) }
        let stillSignedIn = await phone.session.isSignedIn
        XCTAssertTrue(stillSignedIn)
        let options: JSONValue
        do {
            options = try await stepUpClient.send(Live.Raw(operationId: "account.security.passkey_options", method: .post,
                                                           path: "/account/security/passkeys/options", body: .object([:]), requiresTenant: false))
        } catch {
            return XCTFail("the request did not run after the step-up: \(error); step-up: \(handler.failure.current ?? "accepted")")
        }
        XCTAssertNotNil(options["options"]?["challenge"]?.string, "the same request ran after the step-up")
        XCTAssertEqual(handler.asked.current, 1)

        // Everywhere else: the tablet's session ends; this phone stays signed in.
        let revoked = try await phone.api.send(API.Security.RevokeOtherSessions())
        XCTAssertGreaterThanOrEqual(revoked.revoked, 1)
        do {
            _ = try await tablet.api.send(API.Auth.Me())
            XCTFail("the other device must be signed out")
        } catch let error as APIError {
            XCTAssertTrue(error.requiresSignIn, "\(error.code.rawValue)")
        }
        let tabletSignedIn = await tablet.session.isSignedIn
        XCTAssertFalse(tabletSignedIn)
        _ = try await phone.api.send(API.Auth.Me())

        // This device: the refresh token is revoked on the server, then forgotten here.
        let stored = await phone.session.current
        let refreshToken = try XCTUnwrap(stored?.tokens.refreshToken)
        await phone.session.signOut()
        let phoneSignedIn = await phone.session.isSignedIn
        XCTAssertFalse(phoneSignedIn)
        await XCTAssertAPIError(.sessionExpired, status: 401) { try await phone.api.send(API.Auth.Refresh(refreshToken: refreshToken)) }
    }
}

/// Answers the step-up with the authenticator code, as the person would in the app's sheet.
final class TOTPStepUp: StepUpHandling, @unchecked Sendable {
    let api: any APIClient
    let account: String
    let asked = LockIsolated(0)
    let failure = LockIsolated<String?>(nil)
    init(api: any APIClient, account: String) {
        self.api = api
        self.account = account
    }

    func reauthenticate(reason: APIError) async -> Bool {
        asked.withLock { $0 += 1 }
        let code = await Live.TOTPClock.shared.code(for: account, secret: Live.Seed.totpSecret)
        do {
            _ = try await api.send(API.Security.StepUp(totp: code))
            return true
        } catch {
            failure.withLock { $0 = String(describing: error) }
            return false
        }
    }
}

/// Hands the client an access token the server refuses on the first call (as after the server
/// revoked or expired it early), then the session's real tokens.
final class StaleFirstContext: RequestContextProvider, @unchecked Sendable {
    let session: SessionManager
    let refreshes = LockIsolated(0)
    private let stale = LockIsolated(true)
    init(session: SessionManager) { self.session = session }

    func requestContext(refreshingIfNeeded: Bool) async throws -> RequestContext {
        var ctx = try await session.requestContext(refreshingIfNeeded: refreshingIfNeeded)
        if stale.current { ctx.accessToken = "stale-" + (ctx.accessToken ?? "") }
        return ctx
    }

    func refreshAfterRejection(of rejectedAccessToken: String?) async throws -> Bool {
        refreshes.withLock { $0 += 1 }
        stale.withLock { $0 = false }
        _ = try await session.refresh()
        return true
    }
}
