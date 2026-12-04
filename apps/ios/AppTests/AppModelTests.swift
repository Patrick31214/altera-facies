import XCTest
import Core
import Networking
import Auth
@testable import ProfessionalApp

/// App shell logic: routing over the current page, links, restoration.
@MainActor
final class AppModelTests: XCTestCase {
    func makeSignedInModel() async throws -> AppModel {
        let env = try AppEnvironment(arguments: [LaunchArgument.uiTesting, LaunchArgument.signedIn])
        let model = AppModel(env: env)
        await model.bootstrap()
        XCTAssertEqual(model.auth, .signedIn)
        return model
    }

    func testBrandComesFromInfoPlist() throws {
        let env = try AppEnvironment(arguments: [LaunchArgument.uiTesting])
        XCTAssertFalse(env.brand.name.isEmpty)
        XCTAssertFalse(env.brand.name.hasPrefix("$("), "BRAND_NAME must be expanded by the build")
        XCTAssertFalse(env.brand.urlScheme.isEmpty)
    }

    func testRoutesOpenOverTheCurrentPage() async throws {
        let model = try await makeSignedInModel()
        let session = try XCTUnwrap(model.today?.first)
        model.selectedTab = .today
        model.open(.session(session.id))
        XCTAssertEqual(model.sheet?.route, .session(session.id))
        XCTAssertEqual(model.selectedTab, .today, "the page below stays where it was")

        model.open(.scan(session: session.id, mode: .truedepth))
        XCTAssertNil(model.sheet)
        XCTAssertEqual(model.fullScreen?.route, .scan(session: session.id, mode: .truedepth))

        model.open(.tab(.copilot))
        XCTAssertNil(model.fullScreen)
        XCTAssertEqual(model.selectedTab, .copilot)
    }

    func testDeepLinksAndCopilotLinks() async throws {
        let model = try await makeSignedInModel()
        let session = try XCTUnwrap(model.today?.first)
        model.open(url: URL(string: "\(model.env.brand.urlScheme)://voice?session=\(session.id.rawValue)")!)
        XCTAssertEqual(model.fullScreen?.route, .voice(session: session.id))
        model.openRelativeLink("session/\(session.id.rawValue)")
        XCTAssertEqual(model.sheet?.route, .session(session.id))
        // Foreign schemes are ignored.
        model.open(url: URL(string: "https://example.com/app/voice")!)
        XCTAssertEqual(model.sheet?.route, .session(session.id))
    }

    func testCurrentURLRoundTrips() async throws {
        let model = try await makeSignedInModel()
        model.open(.uploads)
        let url = model.currentURL
        XCTAssertEqual(DeepLinkParser.parse(url, scheme: model.env.brand.urlScheme), .uploads)
    }

    func testPresentedRouteIdentity() {
        let id = SessionID(rawValue: "0193a5f2-0000-7000-8000-000000000201")
        XCTAssertEqual(PresentedRoute(.session(id)).id, PresentedRoute(.session(id)).id)
        XCTAssertNotEqual(PresentedRoute(.session(id)).id, PresentedRoute(.voice(session: id)).id)
    }

    func testGreetingFollowsClinicTime() {
        var cal = Calendar(identifier: .gregorian)
        cal.timeZone = Formatting.defaultTimeZone
        let morning = cal.date(from: DateComponents(year: 2026, month: 11, day: 29, hour: 9))!
        let evening = cal.date(from: DateComponents(year: 2026, month: 11, day: 29, hour: 20))!
        XCTAssertEqual(Greeting.lead(for: morning), L10n.tr("today.greeting.morning"))
        XCTAssertEqual(Greeting.lead(for: evening), L10n.tr("today.greeting.evening"))
    }

    func testSignOutReturnsToSignIn() async throws {
        let model = try await makeSignedInModel()
        await model.signOut()
        XCTAssertEqual(model.auth, .signedOut)
        XCTAssertNotNil(model.authFlow)
        XCTAssertNil(model.today)
    }
}

/// Build 5B: links from notifications, coming back after an expired session, step-up, sign-out
/// everywhere, and which API each build talks to.
@MainActor
final class LiveAppModelTests: XCTestCase {
    func makeSignedInModel() async throws -> AppModel {
        let env = try AppEnvironment(arguments: [LaunchArgument.uiTesting, LaunchArgument.signedIn])
        let model = AppModel(env: env)
        await model.bootstrap()
        XCTAssertEqual(model.auth, .signedIn)
        return model
    }

    func testNotificationLinksOpenTheExactScreen() async throws {
        let model = try await makeSignedInModel()
        model.openNotificationLink("/emergencia/intercorrencias/0193a5f2-0000-7000-8000-00000000e001")
        XCTAssertEqual(model.fullScreen?.route, .emergency(session: nil, incident: IncidentID(rawValue: "0193a5f2-0000-7000-8000-00000000e001")))
        // Reconstruction ids are UUIDs (anything else is refused and the link opens nothing).
        model.openNotificationLink("/estudio-3d/0193a5f2-0000-7000-8000-000000000101?rosto=f1&reconstrucao=0193a5f2-0000-7000-8000-0000000003d7")
        XCTAssertNil(model.fullScreen)
        XCTAssertEqual(model.sheet?.route, .reconstruction(id: "0193a5f2-0000-7000-8000-0000000003d7"))
        model.openNotificationLink("/conta/notificacoes")
        XCTAssertEqual(model.sheet?.route, .notificationSettings)
        model.openNotificationLink("/notificacoes")
        XCTAssertEqual(model.sheet?.route, .notifications)
    }

    func testUnreadCountComesFromTheAPI() async throws {
        let model = try await makeSignedInModel()
        await model.refreshUnread()
        XCTAssertEqual(model.unreadNotifications, 1, "the development seed has one unread notification")
    }

    func testExpiredSessionSignsInAgainAndReturnsToTheSamePlace() async throws {
        let model = try await makeSignedInModel()
        let session = try XCTUnwrap(model.today?.first)
        model.open(.session(session.id))
        await model.sessionEnded(reason: .sessionExpired)
        XCTAssertEqual(model.auth, .signedOut)
        XCTAssertNil(model.sheet)
        XCTAssertNotNil(model.resumeURL)

        await DevelopmentAPI.signInForUITests(api: model.env.api, session: model.env.session, clock: model.env.clock)
        await model.didSignIn()
        XCTAssertEqual(model.auth, .signedIn)
        XCTAssertEqual(model.sheet?.route, .session(session.id), "back exactly where the session ended")
        XCTAssertNil(model.resumeURL)
    }

    func testLinkOpenedWhileSignedOutOpensAfterSignIn() async throws {
        let model = try await makeSignedInModel()
        await model.signOut()
        model.openNotificationLink("/notificacoes")
        XCTAssertNil(model.sheet)
        await DevelopmentAPI.signInForUITests(api: model.env.api, session: model.env.session, clock: model.env.clock)
        await model.didSignIn()
        XCTAssertEqual(model.sheet?.route, .notifications)
    }

    func testSignOutEverywhereRevokesOtherSessionsThenThisOne() async throws {
        let model = try await makeSignedInModel()
        await model.signOut(everywhere: true)
        XCTAssertEqual(model.auth, .signedOut)
        let signedIn = await model.env.session.isSignedIn
        XCTAssertFalse(signedIn)
    }

    func testSignOutEverywhereKeepsThisDeviceWhenTheServerRefuses() async throws {
        let model = try await makeSignedInModel()
        let mock = try XCTUnwrap(model.env.baseAPI as? MockAPIClient)
        mock.failNext("account.sessions.revoke_others", with: APIError(code: .unavailable, message: "Indisponível", httpStatus: 503))
        await model.signOut(everywhere: true)
        XCTAssertEqual(model.auth, .signedIn, "nothing half-done")
    }

    func testStepUpIsAskedOnceAndTheActionRepeatsWithTheSameKey() async throws {
        let model = try await makeSignedInModel()
        let mock = try XCTUnwrap(model.env.baseAPI as? MockAPIClient)
        mock.failNext("me.get", with: APIError(code: .stepUpRequired, message: "Confirme que é você.", httpStatus: 403))
        let call = Task { try await model.env.api.send(API.Auth.Me()) }
        try await waitFor { model.stepUp != nil }
        let prompt = try XCTUnwrap(model.stepUp)
        prompt.method = .totp
        prompt.code = try XCTUnwrap(TOTP.code(secretBase32: "JBSWY3DPEHPK3PXP", at: model.env.clock.now()))
        await prompt.submit()
        let me = try await call.value
        XCTAssertFalse(me.user.email.isEmpty)
        XCTAssertNil(model.stepUp)
    }

    func testCancelledStepUpLeavesTheActionUndone() async throws {
        let model = try await makeSignedInModel()
        let mock = try XCTUnwrap(model.env.baseAPI as? MockAPIClient)
        mock.failNext("me.get", with: APIError(code: .stepUpRequired, message: "Confirme que é você.", httpStatus: 403))
        let call = Task { try await model.env.api.send(API.Auth.Me()) }
        try await waitFor { model.stepUp != nil }
        model.stepUp?.cancel()
        do {
            _ = try await call.value
            XCTFail("the action must not run")
        } catch let error as APIError {
            XCTAssertEqual(error.code, .stepUpRequired)
        }
    }

    func testStepUpPasskeyOptionsAndResponseShape() throws {
        let options = try StepUpModel.assertionOptions(.object([
            "challenge": .string("Y2hhbGxlbmdl"), "rpId": .string("altera.example"), "timeout": .number(30000),
            "allowCredentials": .array([.object(["id": .string("Y3JlZA"), "type": .string("public-key")])]),
        ]))
        XCTAssertEqual(options.relyingPartyId, "altera.example")
        XCTAssertEqual(options.allowCredentialIds, ["Y3JlZA"])
        XCTAssertEqual(options.timeoutMs, 30000)
        XCTAssertThrowsError(try StepUpModel.assertionOptions(.object([:])))
        let response = StepUpModel.webAuthnResponse(PasskeyAssertion(credentialId: "Y3JlZA", clientDataJSON: "e30", authenticatorData: "AA",
                                                                     signature: "c2ln", userHandle: nil))
        XCTAssertEqual(response["type"]?.stringValue, "public-key")
        XCTAssertEqual(response["rawId"]?.stringValue, "Y3JlZA")
        XCTAssertEqual(response["response"]?["signature"]?.stringValue, "c2ln")
        XCTAssertNil(response["response"]?["userHandle"])
    }

    func testRecoveryCodeStepUpNeedsTwelveCharacters() throws {
        let env = try AppEnvironment(arguments: [LaunchArgument.uiTesting])
        let prompt = StepUpModel(api: env.api, passkeys: nil)
        prompt.method = .recoveryCode
        prompt.code = "7KQ2-M9XD"
        XCTAssertFalse(prompt.canSubmit)
        prompt.code = "7KQ2-M9XD-4HCW"
        XCTAssertTrue(prompt.canSubmit)
    }

    /// Debug builds talk to the API on this Mac unless a UI test asks for the development API;
    /// TestServer and Release builds do not contain the development API at all (CI checks the binaries).
    func testWhichAPIEachLaunchUses() throws {
        // A normal launch (the Keychain swapped for memory: the unsigned test host has no Keychain).
        let live = try AppEnvironment(arguments: [], secretStore: InMemorySecretStore())
        XCTAssertFalse(live.usesDevelopmentAPI)
        XCTAssertEqual(live.server?.baseURL.absoluteString, "http://localhost:4000")
        XCTAssertNotNil(live.realtime)
        XCTAssertFalse(live.baseAPI is MockAPIClient)

        let liveUITests = try AppEnvironment(arguments: [LaunchArgument.liveAPI], environment: ["LIVE_API_BASE_URL": "http://127.0.0.1:4100"])
        XCTAssertFalse(liveUITests.usesDevelopmentAPI)
        XCTAssertEqual(liveUITests.server?.baseURL.absoluteString, "http://127.0.0.1:4100")

        let mockUITests = try AppEnvironment(arguments: [LaunchArgument.uiTesting])
        XCTAssertTrue(mockUITests.usesDevelopmentAPI)
        XCTAssertTrue(mockUITests.baseAPI is MockAPIClient)
        XCTAssertNil(mockUITests.server)
        XCTAssertFalse(DevelopmentAPI.label.isEmpty)
        XCTAssertNotEqual(DevelopmentAPI.label, "label", "the label comes from the development messages")
        XCTAssertEqual(MessageCatalog.current.string("app.demo_environment"), "app.demo_environment",
                       "the label is not in the shipped catalogs")
    }

    private func waitFor(_ condition: @escaping @MainActor () -> Bool) async throws {
        let deadline = Date().addingTimeInterval(10)
        while !condition() {
            if Date() > deadline { XCTFail("timed out"); return }
            try await Task.sleep(nanoseconds: 10_000_000)
        }
    }
}
