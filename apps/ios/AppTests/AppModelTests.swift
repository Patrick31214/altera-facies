import XCTest
import Core
import Networking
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
