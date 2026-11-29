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
        let tab = app.tabBars.buttons.element(boundBy: 4)
        if tab.waitForExistence(timeout: 15) {
            tab.tap()
        } else {
            app.descendants(matching: .any).matching(identifier: "sidebar-copilot").firstMatch.tap()
        }
        // A vertical TextField is exposed as a text view, so match the identifier on any element type.
        let input = app.descendants(matching: .any).matching(identifier: "copilot-input").firstMatch
        XCTAssertTrue(input.waitForExistence(timeout: 10))
        input.tap()
        input.typeText("Tenho estoque para amanhã?")
        app.buttons["copilot-send"].tap()
        let proposal = app.buttons["copilot-proposal"]
        XCTAssertTrue(proposal.waitForExistence(timeout: 10))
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
        try app.performAccessibilityAudit(for: [.dynamicType, .sufficientElementDescription, .hitRegion]) { issue in
            // Text clipped inside system tab bar items is outside the app's control.
            let outsideTheApp = issue.element?.elementType == .tabBar
            if !outsideTheApp {
                print("Accessibility audit issue: \(issue.compactDescription) | \(issue.detailedDescription)")
            }
            return outsideTheApp
        }
    }
}
