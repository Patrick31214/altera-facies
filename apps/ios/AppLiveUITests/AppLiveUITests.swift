import XCTest
import CryptoKit

/// UI tests against the real API, started on the Mac from the same commit (PostgreSQL 17, Valkey,
/// the API and the worker from the repository, migrations and the development seed; see
/// apps/ios/README.md). The app is the Debug build with `-ui-live-api`: the real URLSession client,
/// realtime and an in-memory Keychain. Nothing here uses the development API.
///
/// The account is the development seed's clinic owner. Its password and TOTP secret are the seed's
/// published development values (apps/api/scripts/seed.ts), never real credentials.
final class AppLiveUITests: XCTestCase {
    static let email = "marina@aurora.local"
    static let password = "altera-dev-password-2026"
    static let totpSecret = "KVKFKRCPNZQUYMLXOVYDSQKJKZDTSRLD"
    /// A patient with a session today at Aurora Centro and every consent recorded (seed).
    static let patient = "Helena Duarte"

    override func setUp() {
        continueAfterFailure = false
    }

    // MARK: Helpers

    @MainActor
    func launch(simulatedCamera: Bool = false) -> XCUIApplication {
        let app = XCUIApplication()
        app.launchArguments = ["-ui-live-api"] + (simulatedCamera ? ["-ui-simulated-camera"] : [])
        let server = ProcessInfo.processInfo.environment["LIVE_API_BASE_URL"] ?? "http://localhost:4000"
        app.launchEnvironment["LIVE_API_BASE_URL"] = server
        // The stack's scan fixture (start.sh renders it with the face engine): the simulated camera
        // replays its frames, so the 3D processing on the real face engine succeeds.
        if simulatedCamera, let fixture = ProcessInfo.processInfo.environment["SCAN_FIXTURE_DIR"], !fixture.isEmpty {
            app.launchEnvironment["UI_SCAN_FIXTURE_DIR"] = fixture
        }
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

    /// E-mail and password, then the authenticator code (2FA is mandatory).
    @MainActor
    func signIn(_ app: XCUIApplication) {
        let email = app.textFields["auth-email"]
        XCTAssertTrue(email.waitForExistence(timeout: 20), "the sign-in screen did not open")
        enter(Self.email, into: email, app)
        enter(Self.password, into: app.secureTextFields["auth-password"], app, secure: true)
        app.buttons["auth-submit"].tap()
        let otp = app.textFields["otp-field"]
        XCTAssertTrue(otp.waitForExistence(timeout: 20), "2FA is mandatory on the real API. On screen: \(Self.screenText(app))")
        otp.typeText(TOTPCode.next(secretBase32: Self.totpSecret))
        finishSignIn(app)
    }

    /// Types into a field and checks what arrived: a fresh Simulator can drop the first keystrokes
    /// while its keyboard comes up, which would send the server a different e-mail or password.
    @MainActor
    func enter(_ text: String, into field: XCUIElement, _ app: XCUIApplication, secure: Bool = false) {
        func arrived() -> Bool {
            let value = field.value as? String ?? ""
            return secure ? value.count == text.count && value != field.placeholderValue : value == text
        }
        for _ in 0..<3 {
            field.tap()
            _ = app.keyboards.firstMatch.waitForExistence(timeout: 3)
            let current = field.value as? String ?? ""
            if !current.isEmpty, current != field.placeholderValue {
                field.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: current.count))
            }
            field.typeText(text)
            if arrived() { return }
        }
        XCTFail("the text did not reach \(field.identifier): \(secure ? "(hidden)" : field.value as? String ?? "")")
    }

    /// After the second factor: the seed's owner works at several clinics, so the app asks which one
    /// (the seed's sessions are at Centro); then Today opens.
    @MainActor
    func finishSignIn(_ app: XCUIApplication) {
        let clinic = app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH 'clinic-' AND identifier CONTAINS 'Centro'")).firstMatch
        let today = app.buttons["session-\(Self.patient)"]
        let deadline = Date().addingTimeInterval(45)
        while !today.exists, Date() < deadline {
            if clinic.exists, clinic.isHittable { clinic.tap() }
            _ = today.waitForExistence(timeout: 1)
        }
        XCTAssertTrue(today.exists, "Today did not load after sign-in. On screen: \(Self.screenText(app))")
    }

    /// What the screen shows (for failure messages): every label and identifier, or the app's state.
    @MainActor
    static func screenText(_ app: XCUIApplication) -> String {
        guard app.state == .runningForeground else { return "the app is not running (state \(app.state.rawValue))" }
        let elements = app.descendants(matching: .any).allElementsBoundByIndex.prefix(80)
        return elements.compactMap { e -> String? in
            let text = [e.identifier, e.label].filter { !$0.isEmpty }.joined(separator: ": ")
            return text.isEmpty ? nil : text
        }.joined(separator: " | ")
    }

    @MainActor
    func openSession(_ app: XCUIApplication) {
        let row = app.buttons["session-\(Self.patient)"]
        XCTAssertTrue(row.waitForExistence(timeout: 20))
        row.tap()
    }

    @MainActor
    func openCopilot(_ app: XCUIApplication) {
        if app.tabBars.firstMatch.exists {
            app.tabBars.buttons["Copilot"].tap()
        } else {
            let row = app.descendants(matching: .any).matching(identifier: "sidebar-copilot")
            XCTAssertTrue(row.firstMatch.waitForExistence(timeout: 10))
            (row.allElementsBoundByIndex.first(where: { $0.isHittable }) ?? row.firstMatch).tap()
        }
    }

    // MARK: Tests

    @MainActor
    func testSignInWithTwoFactor() {
        let app = launch()
        let email = app.textFields["auth-email"]
        XCTAssertTrue(email.waitForExistence(timeout: 20))
        // A wrong code is refused by the server.
        enter(Self.email, into: email, app)
        enter(Self.password, into: app.secureTextFields["auth-password"], app, secure: true)
        app.buttons["auth-submit"].tap()
        let otp = app.textFields["otp-field"]
        XCTAssertTrue(otp.waitForExistence(timeout: 20), "On screen: \(Self.screenText(app))")
        screenshot(app, "live-01-two-factor")
        otp.typeText("000000")
        XCTAssertTrue(app.descendants(matching: .any)["auth-error"].waitForExistence(timeout: 20), "a wrong code must be refused")
        // The refused code was cleared: the right one signs in.
        otp.tap()
        otp.typeText(TOTPCode.next(secretBase32: Self.totpSecret))
        finishSignIn(app)
        XCTAssertFalse(app.descendants(matching: .any)["demo-badge"].exists, "the real API is never labelled as a demonstration")
        screenshot(app, "live-02-today")
    }

    @MainActor
    func testTodayAndNotifications() {
        let app = launch()
        signIn(app)
        XCTAssertFalse(app.descendants(matching: .any)["demo-badge"].exists)
        openSession(app)
        XCTAssertTrue(app.buttons["action-scan"].waitForExistence(timeout: 15), "the session sheet shows its tools")
        screenshot(app, "live-03-session")
        app.buttons["session-close"].tap()
        let bell = app.buttons["open-notifications"]
        XCTAssertTrue(bell.waitForExistence(timeout: 10))
        bell.tap()
        XCTAssertTrue(app.navigationBars.firstMatch.waitForExistence(timeout: 10))
        XCTAssertFalse(app.descendants(matching: .any)["error-notice"].waitForExistence(timeout: 3), "the notifications list loads from the API")
        screenshot(app, "live-04-notifications")
    }

    @MainActor
    func testScanUploadWithLiveStatus() {
        let app = launch(simulatedCamera: true)
        signIn(app)
        openSession(app)
        app.buttons["action-scan"].tap()
        let record = app.buttons["scan-record"]
        XCTAssertTrue(record.waitForExistence(timeout: 15))
        record.tap()
        let export = app.buttons["scan-export"]
        XCTAssertTrue(export.waitForExistence(timeout: 90), "the simulated sweep did not reach the review")
        screenshot(app, "live-05-scan-review")
        export.tap()
        let upload = app.buttons["scan-upload"]
        XCTAssertTrue(upload.waitForExistence(timeout: 60))
        upload.tap()
        // Uploaded in parts, validated by the server; 3D processing only from an explicit, confirmed tap.
        let process = app.buttons["scan-process"]
        XCTAssertTrue(process.waitForExistence(timeout: 180), "the upload did not finish")
        process.tap()
        // The confirmation dialog's action can be in the tree twice (sheet and popover forms): tap the one on screen.
        let confirms = app.buttons.matching(identifier: "scan-process-confirm")
        XCTAssertTrue(confirms.firstMatch.waitForExistence(timeout: 10))
        (confirms.allElementsBoundByIndex.first(where: { $0.isHittable }) ?? confirms.firstMatch).tap()
        let status = app.descendants(matching: .any)["reconstruction-status"]
        XCTAssertTrue(status.waitForExistence(timeout: 30), "no live 3D status")
        XCTAssertTrue(app.descendants(matching: .any)["reconstruction-live"].waitForExistence(timeout: 30), "the status is not followed live")
        screenshot(app, "live-06-scan-processing")
        let ready = app.descendants(matching: .any)["reconstruction-ready"]
        let failed = app.descendants(matching: .any)["reconstruction-failed"]
        let deadline = Date().addingTimeInterval(420)
        while !ready.exists && !failed.exists && Date() < deadline { _ = ready.waitForExistence(timeout: 5) }
        screenshot(app, "live-07-scan-result")
        XCTAssertTrue(ready.exists, failed.exists ? "3D processing failed: \(failed.label)" : "3D processing did not finish")
    }

    @MainActor
    func testEmergencyAssist() {
        let app = launch()
        signIn(app)
        let open = app.buttons["open-emergency"]
        XCTAssertTrue(open.waitForExistence(timeout: 15))
        open.tap()
        XCTAssertTrue(app.staticTexts["emergency-timer"].waitForExistence(timeout: 20), "the protocol did not load from the API")
        let step = app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH 'emergency-step-'")).firstMatch
        XCTAssertTrue(step.waitForExistence(timeout: 20))
        step.tap()
        XCTAssertTrue(app.buttons["emergency-call"].waitForExistence(timeout: 10))
        screenshot(app, "live-08-emergency")
    }

    @MainActor
    func testVoiceClinicDraft() {
        let app = launch()
        signIn(app)
        openSession(app)
        let voice = app.buttons["action-voice"]
        XCTAssertTrue(voice.waitForExistence(timeout: 15))
        voice.tap()
        // The Simulator cannot dictate: the note is typed, then structured by the API like a dictation.
        let type = app.buttons["voice-type"]
        XCTAssertTrue(type.waitForExistence(timeout: 15))
        type.tap()
        let editor = app.textViews["voice-transcript-editor"]
        XCTAssertTrue(editor.waitForExistence(timeout: 10))
        editor.tap()
        editor.typeText("Toxina botulínica, vinte unidades na glabela. Sem intercorrências. Retorno em quinze dias.")
        app.buttons["voice-transcript-save"].tap()
        let structure = app.buttons["voice-structure"]
        XCTAssertTrue(structure.waitForExistence(timeout: 10))
        structure.tap()
        XCTAssertTrue(app.descendants(matching: .any)["voice-structured"].waitForExistence(timeout: 60), "no draft from the API")
        screenshot(app, "live-09-voice-draft")
    }

    @MainActor
    func testCopilotProposalConfirmedByAPermittedHuman() {
        let app = launch()
        signIn(app)
        openCopilot(app)
        let input = app.descendants(matching: .any).matching(identifier: "copilot-input").firstMatch
        XCTAssertTrue(input.waitForExistence(timeout: 15))
        input.tap()
        input.typeText("Crie um local de estoque refrigerado para os frascos abertos")
        app.buttons["copilot-send"].tap()
        let proposal = app.buttons.matching(identifier: "copilot-proposal").firstMatch
        XCTAssertTrue(proposal.waitForExistence(timeout: 60), "the API returned no proposal")
        screenshot(app, "live-10-copilot-proposal")
        // Nothing runs until the person confirms.
        XCTAssertFalse(app.descendants(matching: .any)["copilot-proposal-done"].exists)
        proposal.tap()
        let confirm = app.buttons["copilot-confirm"]
        XCTAssertTrue(confirm.waitForExistence(timeout: 10))
        confirm.tap()
        XCTAssertTrue(app.descendants(matching: .any)["copilot-proposal-done"].waitForExistence(timeout: 30), "the confirmed proposal did not run")
        screenshot(app, "live-11-copilot-done")
    }
}

/// RFC 6238 codes (30 s, 6 digits, SHA-1), as the seed's authenticator would show them. The server
/// refuses a code used twice, so consecutive sign-ins wait for the next time step.
enum TOTPCode {
    nonisolated(unsafe) private static var lastStep: Int64 = 0

    static func next(secretBase32: String) -> String {
        var step = Int64(Date().timeIntervalSince1970) / 30
        while step <= lastStep {
            Thread.sleep(forTimeInterval: 1)
            step = Int64(Date().timeIntervalSince1970) / 30
        }
        lastStep = step
        return code(secretBase32: secretBase32, step: step)
    }

    static func code(secretBase32: String, step: Int64) -> String {
        let key = SymmetricKey(data: base32Decode(secretBase32))
        var counter = UInt64(step).bigEndian
        let message = Data(bytes: &counter, count: 8)
        let mac = Array(HMAC<Insecure.SHA1>.authenticationCode(for: message, using: key))
        let offset = Int(mac[mac.count - 1] & 0x0f)
        let value = (UInt32(mac[offset] & 0x7f) << 24) | (UInt32(mac[offset + 1]) << 16) | (UInt32(mac[offset + 2]) << 8) | UInt32(mac[offset + 3])
        return String(format: "%06d", value % 1_000_000)
    }

    static func base32Decode(_ s: String) -> Data {
        let alphabet = Array("ABCDEFGHIJKLMNOPQRSTUVWXYZ234567")
        var bits = 0, value = 0
        var out = Data()
        for ch in s.uppercased() where ch != "=" {
            guard let i = alphabet.firstIndex(of: ch) else { continue }
            value = (value << 5) | i
            bits += 5
            if bits >= 8 {
                out.append(UInt8((value >> (bits - 8)) & 0xff))
                bits -= 8
            }
        }
        return out
    }
}
