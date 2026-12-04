import SwiftUI
import UIKit
import Observation
import Core
import DesignSystem
import Networking
import Auth

/// Re-authentication before a sensitive action (the server answered `step_up_required`):
/// the person confirms with their authenticator code, a passkey or a recovery code, then the
/// action is repeated once. Cancelling leaves the action undone.
@MainActor
@Observable
final class StepUpModel: Identifiable {
    enum Method: Hashable { case totp, passkey, recoveryCode }

    let id = UUID()
    var method: Method = .totp
    var code = ""
    private(set) var isWorking = false
    var errorMessage: String?

    private let api: any APIClient
    private let passkeys: (any PasskeyAuthenticating)?
    private var waiting: [CheckedContinuation<Bool, Never>] = []
    private(set) var answer: Bool?
    /// Called once the person confirmed or cancelled (closes the sheet).
    var onFinish: (() -> Void)?

    init(api: any APIClient, passkeys: (any PasskeyAuthenticating)?) {
        self.api = api
        self.passkeys = passkeys
    }

    /// Waits for the person's answer (every sensitive action waiting shares it).
    func waitForAnswer() async -> Bool {
        if let answer { return answer }
        return await withCheckedContinuation { waiting.append($0) }
    }

    private func finish(_ confirmed: Bool) {
        guard answer == nil else { return }
        answer = confirmed
        let resumed = waiting
        waiting = []
        resumed.forEach { $0.resume(returning: confirmed) }
        onFinish?()
        onFinish = nil
    }

    var passkeyAvailable: Bool { passkeys != nil }

    var canSubmit: Bool {
        guard !isWorking else { return false }
        switch method {
        case .totp: return code.count == 6 && code.allSatisfy(\.isNumber)
        case .recoveryCode: return code.filter { $0.isLetter || $0.isNumber }.count == 12
        case .passkey: return passkeyAvailable
        }
    }

    func submit() async {
        guard canSubmit else { return }
        isWorking = true
        errorMessage = nil
        defer { isWorking = false }
        do {
            switch method {
            case .totp:
                _ = try await api.send(API.Security.StepUp(totp: code), options: Self.key())
            case .recoveryCode:
                _ = try await api.send(API.Security.StepUp(recoveryCode: code), options: Self.key())
            case .passkey:
                guard let passkeys else { return }
                let options = try await api.send(API.Security.StepUpPasskeyOptions(), options: Self.key())
                let assertion = try await passkeys.assertion(for: Self.assertionOptions(options.options))
                _ = try await api.send(API.Security.StepUp(passkeyChallengeId: options.challengeId, response: Self.webAuthnResponse(assertion)),
                                       options: Self.key())
            }
            code = ""
            finish(true)
        } catch let error as APIError {
            code = ""
            errorMessage = error.code == .invalidCode || error.code == .unauthenticated ? L10n.tr("auth.error.invalid_code") : error.message
        } catch let error as PasskeyError {
            errorMessage = error == .cancelled ? nil : L10n.tr("auth.error.passkey_failed")
        } catch {
            errorMessage = L10n.tr("auth.error.generic")
        }
    }

    func cancel() { finish(false) }

    /// The server's WebAuthn request options → the platform authenticator's options.
    static func assertionOptions(_ json: JSONValue) throws -> PasskeyAssertionOptions {
        guard let challenge = json["challenge"]?.stringValue, let rpId = json["rpId"]?.stringValue else {
            throw APIError.client(.invalidResponse)
        }
        var allowed: [String] = []
        if case .array(let items)? = json["allowCredentials"] {
            allowed = items.compactMap { $0["id"]?.stringValue }
        }
        var timeout = 60_000
        if case .number(let n)? = json["timeout"] { timeout = Int(n) }
        return PasskeyAssertionOptions(challenge: challenge, relyingPartyId: rpId, allowCredentialIds: allowed, timeoutMs: timeout)
    }

    /// The assertion in the WebAuthn JSON form the server verifies.
    static func webAuthnResponse(_ a: PasskeyAssertion) -> JSONValue {
        var response: [String: JSONValue] = [
            "clientDataJSON": .string(a.clientDataJSON),
            "authenticatorData": .string(a.authenticatorData),
            "signature": .string(a.signature),
        ]
        if let handle = a.userHandle { response["userHandle"] = .string(handle) }
        return .object([
            "id": .string(a.credentialId),
            "rawId": .string(a.credentialId),
            "type": .string("public-key"),
            "response": .object(response),
            "clientExtensionResults": .object([:]),
        ])
    }

    static func key() -> RequestOptions { RequestOptions(idempotencyKey: UUID().uuidString.lowercased()) }
}

/// Shows the step-up sheet over whatever is on screen (a sheet, a full-screen tool or a sheet
/// inside it), so a sensitive action anywhere can ask without leaving the page.
@MainActor
enum StepUpPresentation {
    static func present(_ model: StepUpModel) {
        let windows = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.flatMap(\.windows)
        guard var top = (windows.first(where: \.isKeyWindow) ?? windows.first)?.rootViewController else {
            model.cancel()
            return
        }
        while let presented = top.presentedViewController, !presented.isBeingDismissed { top = presented }
        let host = UIHostingController(rootView: StepUpSheet(model: model))
        host.modalPresentationStyle = .formSheet
        // Closing is an answer (cancel), never a swipe that leaves the action waiting.
        host.isModalInPresentation = true
        model.onFinish = { [weak host] in host?.dismiss(animated: true) }
        top.present(host, animated: true)
    }
}

struct StepUpSheet: View {
    @Bindable var model: StepUpModel
    @FocusState private var focused: Bool

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 16) {
                    HStack(spacing: 10) {
                        IconView(.shieldCheck, size: 24)
                        Text(L10n.tr("stepup.title")).nacreFont(.titleSmall).accessibilityAddTraits(.isHeader)
                    }
                    Text(L10n.tr("stepup.subtitle")).nacreFont(.callout)
                        .foregroundStyle(Color(NacrePalette.clinic.textSecondary))
                    Picker(L10n.tr("stepup.method"), selection: $model.method) {
                        Text(L10n.tr("stepup.method.totp")).tag(StepUpModel.Method.totp)
                        if model.passkeyAvailable { Text(L10n.tr("stepup.method.passkey")).tag(StepUpModel.Method.passkey) }
                        Text(L10n.tr("stepup.method.recovery")).tag(StepUpModel.Method.recoveryCode)
                    }
                    .pickerStyle(.segmented)
                    .onChange(of: model.method) { _, _ in model.code = "" }
                    switch model.method {
                    case .totp:
                        TextField(L10n.tr("stepup.code"), text: $model.code)
                            .keyboardType(.numberPad)
                            .textContentType(.oneTimeCode)
                            .focused($focused)
                            .nacreFont(.headline)
                            .textFieldStyle(.roundedBorder)
                            .accessibilityIdentifier("stepup-code")
                    case .recoveryCode:
                        TextField(L10n.tr("stepup.recovery"), text: $model.code)
                            .textInputAutocapitalization(.characters)
                            .autocorrectionDisabled()
                            .focused($focused)
                            .nacreFont(.headline)
                            .textFieldStyle(.roundedBorder)
                            .accessibilityIdentifier("stepup-recovery")
                    case .passkey:
                        EmptyView()
                    }
                    if let error = model.errorMessage {
                        Text(error).nacreFont(.callout).foregroundStyle(Color(NacreTokens.AccessibleText.danger))
                            .accessibilityIdentifier("stepup-error")
                    }
                    Button { Task { await model.submit() } } label: {
                        IconLabel(L10n.tr(model.method == .passkey ? "stepup.use_passkey" : "stepup.confirm"),
                                  icon: model.method == .passkey ? .fingerprint : .check)
                    }
                    .buttonStyle(.nacre(.primary, fullWidth: true))
                    .disabled(!model.canSubmit)
                    .accessibilityIdentifier("stepup-submit")
                }
                .padding(20)
            }
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button(L10n.tr("common.cancel")) { model.cancel() } } }
            .onAppear { focused = model.method != .passkey }
        }
        .nacreTheme(.clinic)
    }
}
