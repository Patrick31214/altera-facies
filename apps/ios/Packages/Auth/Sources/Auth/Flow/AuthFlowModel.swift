import Foundation
import Observation
import Core
import Networking

/// Performs a passkey assertion with the platform authenticator.
public protocol PasskeyAuthenticating: Sendable {
    func assertion(for options: PasskeyAssertionOptions) async throws -> PasskeyAssertion
}

/// The sign-in flow: credentials → second factor (TOTP, passkey or recovery
/// code) or mandatory TOTP enrolment → recovery codes (once) → clinic choice.
/// 2FA is forced for every staff account: there is no path that skips it.
@MainActor
@Observable
public final class AuthFlowModel {
    public enum Step: Equatable {
        case credentials
        case secondFactor(SignInChallenge, method: SecondFactorMethod)
        case enrollment(SignInChallenge, TOTPEnrollment)
        case recoveryCodes([String])
        case clinicChoice([ClinicMembership])
        case done
    }

    public var step: Step = .credentials
    public var email = ""
    public var password = ""
    public var code = ""
    public var isWorking = false
    public var errorMessage: String?
    public var remainingRecoveryCodes: Int?

    private let api: any APIClient
    private let session: SessionManager
    private let passkeys: (any PasskeyAuthenticating)?
    private let deviceName: String
    private var pendingResult: SignInResult?

    public init(api: any APIClient, session: SessionManager, passkeys: (any PasskeyAuthenticating)?, deviceName: String) {
        self.api = api
        self.session = session
        self.passkeys = passkeys
        self.deviceName = deviceName
    }

    // MARK: Validation

    public static func isPlausibleEmail(_ s: String) -> Bool {
        let t = s.trimmingCharacters(in: .whitespaces)
        guard let at = t.firstIndex(of: "@"), t.count <= 254 else { return false }
        let local = t[..<at], domain = t[t.index(after: at)...]
        return !local.isEmpty && domain.contains(".") && !domain.hasPrefix(".") && !domain.hasSuffix(".") && !t.contains(" ")
    }

    public var canSubmitCredentials: Bool {
        Self.isPlausibleEmail(email) && !password.isEmpty && !isWorking
    }

    public var canSubmitCode: Bool {
        guard !isWorking else { return false }
        if case .secondFactor(_, .recoveryCode) = step {
            return code.filter { $0.isLetter || $0.isNumber }.count == 12
        }
        return code.count == 6 && code.allSatisfy(\.isNumber)
    }

    public var passkeyAvailable: Bool { passkeys != nil }

    // MARK: Actions

    public func submitCredentials() async {
        guard canSubmitCredentials else { return }
        await run {
            let challenge = try await self.api.send(API.Auth.SignIn(email: self.email.trimmingCharacters(in: .whitespaces), password: self.password, deviceName: self.deviceName),
                                                    options: Self.key())
            self.password = ""
            self.code = ""
            switch challenge.status {
            case .secondFactorRequired:
                self.step = .secondFactor(challenge, method: challenge.methods.first ?? .totp)
            case .enrollmentRequired:
                guard let enrollment = challenge.enrollment else { throw APIError.client(.invalidResponse) }
                self.step = .enrollment(challenge, enrollment)
            }
        }
    }

    public func switchMethod(_ method: SecondFactorMethod) {
        guard case .secondFactor(let challenge, _) = step, challenge.methods.contains(method) else { return }
        code = ""
        errorMessage = nil
        step = .secondFactor(challenge, method: method)
    }

    public func submitCode() async {
        guard canSubmitCode else { return }
        switch step {
        case .secondFactor(let challenge, let method):
            await run {
                let result: SignInResult
                switch method {
                case .totp:
                    result = try await self.api.send(API.Auth.VerifyTOTP(challengeId: challenge.challengeId, code: self.code), options: Self.key())
                case .recoveryCode:
                    result = try await self.api.send(API.Auth.VerifyRecoveryCode(challengeId: challenge.challengeId, code: self.code), options: Self.key())
                case .passkey:
                    return
                }
                try await self.finish(result)
            }
        case .enrollment(let challenge, _):
            await run {
                let result = try await self.api.send(API.Auth.ConfirmTOTPEnrollment(challengeId: challenge.challengeId, code: self.code), options: Self.key())
                try await self.finish(result)
            }
        default:
            return
        }
    }

    public func usePasskey() async {
        guard case .secondFactor(let challenge, _) = step, let passkeys else { return }
        await run {
            let options = try await self.api.send(API.Auth.PasskeyOptions(challengeId: challenge.challengeId), options: Self.key())
            let assertion = try await passkeys.assertion(for: options)
            let result = try await self.api.send(API.Auth.PasskeyVerify(challengeId: challenge.challengeId, assertion: assertion), options: Self.key())
            try await self.finish(result)
        }
    }

    /// The user confirmed they stored the recovery codes.
    public func acknowledgeRecoveryCodes() async {
        guard let result = pendingResult else { return }
        await run { try await self.complete(result) }
    }

    public func chooseClinic(_ id: ClinicID) async {
        await run {
            try await self.session.selectClinic(id)
            self.step = .done
        }
    }

    public func restart() {
        step = .credentials
        code = ""
        password = ""
        errorMessage = nil
        pendingResult = nil
    }

    // MARK: Internals

    private func finish(_ result: SignInResult) async throws {
        code = ""
        remainingRecoveryCodes = result.remainingRecoveryCodes
        if let codes = result.recoveryCodes, !codes.isEmpty {
            pendingResult = result
            step = .recoveryCodes(codes)
            return
        }
        try await complete(result)
    }

    private func complete(_ result: SignInResult) async throws {
        pendingResult = nil
        try await session.establish(result)
        if result.memberships.count > 1 {
            step = .clinicChoice(result.memberships)
        } else {
            step = .done
        }
    }

    private func run(_ body: @escaping @MainActor () async throws -> Void) async {
        isWorking = true
        errorMessage = nil
        defer { isWorking = false }
        do {
            try await body()
        } catch let error as APIError {
            errorMessage = Self.message(for: error)
            if error.code == .challengeExpired { step = .credentials }
            // A refused code is cleared, so the next one is typed from the start.
            if error.code == .invalidCode { code = "" }
        } catch let error as PasskeyError {
            errorMessage = error == .cancelled ? nil : L10n.tr("auth.error.passkey_failed")
        } catch {
            errorMessage = L10n.tr("auth.error.generic")
        }
    }

    static func message(for error: APIError) -> String {
        switch error.code {
        case .invalidCredentials: return L10n.tr("auth.error.invalid_credentials")
        case .invalidCode: return L10n.tr("auth.error.invalid_code")
        case .rateLimited: return L10n.tr("auth.error.rate_limited")
        case .challengeExpired: return L10n.tr("auth.error.challenge_expired")
        case .offline: return L10n.tr("error.offline")
        default: return error.message.isEmpty ? L10n.tr("auth.error.generic") : error.message
        }
    }

    static func key() -> RequestOptions { RequestOptions(idempotencyKey: UUID().uuidString.lowercased()) }
}

public enum PasskeyError: Error, Equatable {
    case cancelled
    case failed
}
