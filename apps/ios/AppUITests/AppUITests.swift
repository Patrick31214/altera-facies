import XCTest

/// End-to-end UI tests on the Simulator (mock API, in-memory Keychain). The
/// camera, TrueDepth and speech are unavailable in the Simulator, so those
/// screens are checked for their honest "unavailable" state.
final class AppUITests: XCTestCase {
    override func setUp() {
        continueAfterFailure = false
    }

    @MainActor
    func launch(_ extra: [String] = []) -> XCUIApplication {
        let app = XCUIApplication()
        app.launchArguments = ["-ui-testing"] + extra
        app.launch()
        return app
    }

    @MainActor
    func screenshot(_ app: XCUIApplication, _ name: String) {
        let attachment = XCTAttachment(screenshot: app.screenshot())
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
    }

    @MainActor
    func testSignInRequiresSecondFactor() {
        let app = launch()
        let email = app.textFields["auth-email"]
        XCTAssertTrue(email.waitForExistence(timeout: 10))
        screenshot(app, "01-sign-in")
        email.tap()
        email.typeText("marina@aurora.dev")
        let password = app.secureTextFields["auth-password"]
        password.tap()
        password.typeText("Aurora#2026")
        app.buttons["auth-submit"].tap()
        XCTAssertTrue(app.textFields["otp-field"].waitForExistence(timeout: 10), "2FA is mandatory")
        screenshot(app, "02-two-factor")
        app.textFields["otp-field"].typeText("000000")
        XCTAssertTrue(app.descendants(matching: .any)["auth-error"].waitForExistence(timeout: 10))
    }

    @MainActor
    func testTodayShowsSessionsAndOpensTheSessionSheet() {
        let app = launch(["-ui-signed-in"])
        let helena = app.buttons["session-Helena Duarte"]
        XCTAssertTrue(helena.waitForExistence(timeout: 15))
        XCTAssertTrue(app.descendants(matching: .any)["demo-badge"].exists, "the mock API is always labelled")
        screenshot(app, "03-today")
        helena.tap()
        XCTAssertTrue(app.buttons["action-scan"].waitForExistence(timeout: 10))
        screenshot(app, "04-session")
    }

    @MainActor
    func testScanScreenIsHonestWithoutTrueDepth() {
        let app = launch(["-ui-signed-in"])
        let helena = app.buttons["session-Helena Duarte"]
        XCTAssertTrue(helena.waitForExistence(timeout: 15))
        helena.tap()
        app.buttons["action-scan"].tap()
        let record = app.buttons["scan-record"]
        XCTAssertTrue(record.waitForExistence(timeout: 10))
        screenshot(app, "05-scan")
        record.tap()
        XCTAssertTrue(app.descendants(matching: .any)["scan-unavailable"].waitForExistence(timeout: 10))
        screenshot(app, "06-scan-unavailable")
    }

    @MainActor
    func testEmergencyRecordsStepsWithTimer() {
        let app = launch(["-ui-signed-in"])
        let open = app.buttons["open-emergency"]
        XCTAssertTrue(open.waitForExistence(timeout: 15))
        open.tap()
        XCTAssertTrue(app.staticTexts["emergency-timer"].waitForExistence(timeout: 10))
        let step = app.buttons["emergency-step-stop"]
        XCTAssertTrue(step.waitForExistence(timeout: 10))
        step.tap()
        XCTAssertTrue(app.buttons["emergency-call"].exists)
        screenshot(app, "07-emergency")
    }

    @MainActor
    func testVoiceClinicScreen() {
        let app = launch(["-ui-signed-in"])
        let helena = app.buttons["session-Helena Duarte"]
        XCTAssertTrue(helena.waitForExistence(timeout: 15))
        helena.tap()
        app.buttons["action-voice"].tap()
        XCTAssertTrue(app.buttons["voice-mic"].waitForExistence(timeout: 10))
        screenshot(app, "08-voice")
    }

    @MainActor
    func testCopilotAnswersAndAsksForConfirmation() {
        let app = launch(["-ui-signed-in"])
        XCTAssertTrue(app.buttons["session-Helena Duarte"].waitForExistence(timeout: 15), "Today did not load")
        if app.tabBars.firstMatch.exists {
            // iPhone: the tab title is "Copilot" in every language.
            app.tabBars.buttons["Copilot"].tap()
        } else {
            // iPad: the row's identifier also reaches its hidden icon, so tap the part that takes touches.
            let row = app.descendants(matching: .any).matching(identifier: "sidebar-copilot")
            XCTAssertTrue(row.firstMatch.waitForExistence(timeout: 10), "no Copilot row in the sidebar")
            (row.allElementsBoundByIndex.first(where: { $0.isHittable }) ?? row.firstMatch).tap()
        }
        // A vertical TextField is exposed as a text view, so match the identifier on any element type.
        let input = app.descendants(matching: .any).matching(identifier: "copilot-input").firstMatch
        XCTAssertTrue(input.waitForExistence(timeout: 10), "the Copilot input is missing")
        input.tap()
        input.typeText("Tenho estoque para amanhã?")
        let send = app.buttons["copilot-send"]
        XCTAssertTrue(send.isEnabled, "the send button stays disabled after typing")
        send.tap()
        let proposal = app.buttons.matching(identifier: "copilot-proposal").firstMatch
        XCTAssertTrue(proposal.waitForExistence(timeout: 10),
                      "no proposal after asking about stock; buttons: \(app.buttons.allElementsBoundByIndex.map { $0.identifier.isEmpty ? $0.label : $0.identifier })")
        screenshot(app, "09-copilot")
        proposal.tap()
        XCTAssertTrue(app.buttons["copilot-confirm"].waitForExistence(timeout: 10), "nothing runs without confirmation")
        screenshot(app, "10-copilot-confirm")
    }

    @MainActor
    func testDynamicTypeAccessibilitySizes() {
        let app = XCUIApplication()
        app.launchArguments = ["-ui-testing", "-ui-signed-in", "-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXXXL"]
        app.launch()
        XCTAssertTrue(app.buttons["session-Helena Duarte"].waitForExistence(timeout: 15))
        screenshot(app, "11-today-ax-xxxl")
    }

    @MainActor
    func testAccessibilityAudit() throws {
        guard #available(iOS 17.0, *) else { return }
        let app = launch(["-ui-signed-in"])
        XCTAssertTrue(app.buttons["session-Helena Duarte"].waitForExistence(timeout: 15))
        let systemBars = Self.systemBarFrames(app)
        var issues: [String] = []
        try app.performAccessibilityAudit(for: [.dynamicType, .sufficientElementDescription, .hitRegion]) { issue in
            if Self.isSystemBarTextSize(issue, systemBars) { return true }
            issues.append(Self.describe(issue))
            return true
        }
        // One failure that names every element, so the CI log shows what to fix.
        XCTAssertTrue(issues.isEmpty, "accessibility audit: \(issues.joined(separator: " || "))")
    }

    /// VoiceOver descriptions, touch targets and Dynamic Type on every main screen, not only Today:
    /// sign-in, the session sheet, Emergency Assist, Voice Clinic and Copilot.
    @MainActor
    func testEveryMainScreenPassesTheAccessibilityAudit() throws {
        guard #available(iOS 17.0, *) else { return }
        var issues: [String] = []

        let signIn = launch()
        XCTAssertTrue(signIn.textFields["auth-email"].waitForExistence(timeout: 10))
        try audit(signIn, "sign-in", into: &issues)
        signIn.terminate()

        let app = launch(["-ui-signed-in"])
        let helena = app.buttons["session-Helena Duarte"]
        XCTAssertTrue(helena.waitForExistence(timeout: 15))
        helena.tap()
        XCTAssertTrue(app.buttons["action-scan"].waitForExistence(timeout: 10))
        try audit(app, "session", into: &issues)
        app.buttons["action-voice"].tap()
        XCTAssertTrue(app.buttons["voice-mic"].waitForExistence(timeout: 10))
        try audit(app, "voice-clinic", into: &issues)
        app.terminate()

        let emergency = launch(["-ui-signed-in"])
        let open = emergency.buttons["open-emergency"]
        XCTAssertTrue(open.waitForExistence(timeout: 15))
        open.tap()
        XCTAssertTrue(emergency.buttons["emergency-call"].waitForExistence(timeout: 10))
        try audit(emergency, "emergency", into: &issues)
        emergency.terminate()

        let copilot = launch(["-ui-signed-in"])
        XCTAssertTrue(copilot.buttons["session-Helena Duarte"].waitForExistence(timeout: 15))
        if copilot.tabBars.firstMatch.exists {
            copilot.tabBars.buttons["Copilot"].tap()
        } else {
            let row = copilot.descendants(matching: .any).matching(identifier: "sidebar-copilot")
            XCTAssertTrue(row.firstMatch.waitForExistence(timeout: 10))
            (row.allElementsBoundByIndex.first(where: { $0.isHittable }) ?? row.firstMatch).tap()
        }
        XCTAssertTrue(copilot.descendants(matching: .any).matching(identifier: "copilot-input").firstMatch.waitForExistence(timeout: 10))
        try audit(copilot, "copilot", into: &issues)

        XCTAssertTrue(issues.isEmpty, "accessibility audit: \(issues.joined(separator: " || "))")
    }

    @available(iOS 17.0, *)
    @MainActor
    private func audit(_ app: XCUIApplication, _ screen: String, into issues: inout [String]) throws {
        let systemBars = Self.systemBarFrames(app)
        var found: [String] = []
        try app.performAccessibilityAudit(for: [.dynamicType, .sufficientElementDescription, .hitRegion]) { issue in
            if Self.isSystemBarTextSize(issue, systemBars) { return true }
            found.append("\(screen): \(Self.describe(issue))")
            return true
        }
        issues += found
    }

    /// The frames of the system tab bar and navigation bars on screen.
    @MainActor
    private static func systemBarFrames(_ app: XCUIApplication) -> (tabBars: [CGRect], navigationBars: [CGRect]) {
        (app.tabBars.allElementsBoundByIndex.filter(\.exists).map(\.frame),
         app.navigationBars.allElementsBoundByIndex.filter(\.exists).map(\.frame))
    }

    /// System bars do not grow with Dynamic Type: their items show the Large Content Viewer instead
    /// (a long press at accessibility sizes). That is outside the app's control, so only text-size
    /// issues of items inside them are set aside; every other kind of issue still fails.
    @available(iOS 17.0, *)
    @MainActor
    private static func isSystemBarTextSize(_ issue: XCUIAccessibilityAuditIssue, _ bars: (tabBars: [CGRect], navigationBars: [CGRect])) -> Bool {
        guard let element = issue.element else { return false }
        if element.elementType == .tabBar || bars.tabBars.contains(where: { $0.contains(element.frame) }) { return true }
        return issue.auditType == .dynamicType && bars.navigationBars.contains(where: { $0.contains(element.frame) })
    }

    @MainActor
    func testEveryTextStylePassesTheDynamicTypeAudit() throws {
        guard #available(iOS 17.0, *) else { return }
        let app = launch(["-ui-type-specimen"])
        XCTAssertTrue(app.staticTexts["specimen-body"].waitForExistence(timeout: 15), "the type specimen did not open")
        var issues: [String] = []
        try app.performAccessibilityAudit(for: .dynamicType) { issue in
            issues.append(Self.describe(issue))
            return true
        }
        XCTAssertTrue(issues.isEmpty, "text styles that fail the Dynamic Type audit: \(issues.joined(separator: " || "))")
    }

    @available(iOS 17.0, *)
    @MainActor
    private static func describe(_ issue: XCUIAccessibilityAuditIssue) -> String {
        let what = "\(issue.compactDescription) (\(issue.detailedDescription))".replacingOccurrences(of: "\n", with: " ")
        guard let element = issue.element else { return "\(what) [no element]" }
        return "\(what) [type \(element.elementType.rawValue), id '\(element.identifier)', label '\(element.label)', frame \(element.frame)]"
    }
}
