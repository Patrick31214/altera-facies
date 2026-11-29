import Foundation
import Core

/// Every operation the app calls, grouped by area. Paths are below `/v1`.
public enum API {}

// MARK: - Auth DTOs

public enum SecondFactorMethod: String, Codable, Sendable, CaseIterable {
    case totp
    case passkey
    case recoveryCode = "recovery_code"
}

public struct TokenPair: Codable, Sendable, Equatable {
    public var accessToken: String
    /// Access tokens live 15 minutes (contracts.md §3).
    public var accessTokenExpiresAt: Date
    /// Rotates on every refresh and is bound to `X-Device-Id`.
    public var refreshToken: String
    public var refreshTokenExpiresAt: Date

    public init(accessToken: String, accessTokenExpiresAt: Date, refreshToken: String, refreshTokenExpiresAt: Date) {
        self.accessToken = accessToken
        self.accessTokenExpiresAt = accessTokenExpiresAt
        self.refreshToken = refreshToken
        self.refreshTokenExpiresAt = refreshTokenExpiresAt
    }
}

/// Second-factor enrolment data for a first sign-in (2FA is mandatory for staff).
public struct TOTPEnrollment: Codable, Sendable, Equatable {
    /// Base32 secret, shown for manual entry.
    public var secret: String
    /// `otpauth://` URI for authenticator apps.
    public var otpauthURI: String
    public var digits: Int
    public var period: Int

    public init(secret: String, otpauthURI: String, digits: Int = 6, period: Int = 30) {
        self.secret = secret
        self.otpauthURI = otpauthURI
        self.digits = digits
        self.period = period
    }
}

public struct SignInChallenge: Codable, Sendable, Equatable {
    public enum Status: String, Codable, Sendable {
        /// The account has 2FA: verify with one of `methods`.
        case secondFactorRequired = "second_factor_required"
        /// The account has no second factor yet: enrolment is mandatory.
        case enrollmentRequired = "enrollment_required"
    }

    public var status: Status
    public var challengeId: String
    public var methods: [SecondFactorMethod]
    public var enrollment: TOTPEnrollment?
    public var expiresAt: Date

    public init(status: Status, challengeId: String, methods: [SecondFactorMethod], enrollment: TOTPEnrollment?, expiresAt: Date) {
        self.status = status
        self.challengeId = challengeId
        self.methods = methods
        self.enrollment = enrollment
        self.expiresAt = expiresAt
    }
}

public struct SignInResult: Codable, Sendable, Equatable {
    public var tokens: TokenPair
    public var user: UserProfile
    public var memberships: [ClinicMembership]
    /// Shown once after enrolment, or after a recovery code was used.
    public var recoveryCodes: [String]?
    public var remainingRecoveryCodes: Int?

    public init(tokens: TokenPair, user: UserProfile, memberships: [ClinicMembership], recoveryCodes: [String]? = nil, remainingRecoveryCodes: Int? = nil) {
        self.tokens = tokens
        self.user = user
        self.memberships = memberships
        self.recoveryCodes = recoveryCodes
        self.remainingRecoveryCodes = remainingRecoveryCodes
    }
}

public struct PasskeyAssertionOptions: Codable, Sendable, Equatable {
    /// Base64url challenge.
    public var challenge: String
    public var relyingPartyId: String
    /// Base64url credential ids allowed for this user.
    public var allowCredentialIds: [String]
    public var timeoutMs: Int

    public init(challenge: String, relyingPartyId: String, allowCredentialIds: [String], timeoutMs: Int) {
        self.challenge = challenge
        self.relyingPartyId = relyingPartyId
        self.allowCredentialIds = allowCredentialIds
        self.timeoutMs = timeoutMs
    }
}

public struct PasskeyAssertion: Codable, Sendable, Equatable {
    public var credentialId: String
    public var clientDataJSON: String
    public var authenticatorData: String
    public var signature: String
    public var userHandle: String?

    public init(credentialId: String, clientDataJSON: String, authenticatorData: String, signature: String, userHandle: String?) {
        self.credentialId = credentialId
        self.clientDataJSON = clientDataJSON
        self.authenticatorData = authenticatorData
        self.signature = signature
        self.userHandle = userHandle
    }
}

public struct MeResponse: Codable, Sendable, Equatable {
    public var user: UserProfile
    public var memberships: [ClinicMembership]

    public init(user: UserProfile, memberships: [ClinicMembership]) {
        self.user = user
        self.memberships = memberships
    }
}

// MARK: - Auth endpoints

public extension API {
    enum Auth {
        public struct SignIn: Endpoint {
            public typealias Response = SignInChallenge
            public struct Body: Encodable, Sendable { public var email: String; public var password: String; public var deviceName: String }
            public var body: Body?
            public init(email: String, password: String, deviceName: String) {
                body = Body(email: email, password: password, deviceName: deviceName)
            }
            public var operationId: String { "auth.sign_in" }
            public var method: HTTPMethod { .post }
            public var path: String { "/auth/sign-in" }
            public var requiresAuth: Bool { false }
            public var requiresTenant: Bool { false }
        }

        public struct VerifyTOTP: Endpoint {
            public typealias Response = SignInResult
            public struct Body: Encodable, Sendable { public var challengeId: String; public var code: String }
            public var body: Body?
            public init(challengeId: String, code: String) { body = Body(challengeId: challengeId, code: code) }
            public var operationId: String { "auth.totp.verify" }
            public var method: HTTPMethod { .post }
            public var path: String { "/auth/2fa/totp/verify" }
            public var requiresAuth: Bool { false }
            public var requiresTenant: Bool { false }
        }

        public struct ConfirmTOTPEnrollment: Endpoint {
            public typealias Response = SignInResult
            public struct Body: Encodable, Sendable { public var challengeId: String; public var code: String }
            public var body: Body?
            public init(challengeId: String, code: String) { body = Body(challengeId: challengeId, code: code) }
            public var operationId: String { "auth.totp.enroll" }
            public var method: HTTPMethod { .post }
            public var path: String { "/auth/2fa/totp/enroll" }
            public var requiresAuth: Bool { false }
            public var requiresTenant: Bool { false }
        }

        public struct VerifyRecoveryCode: Endpoint {
            public typealias Response = SignInResult
            public struct Body: Encodable, Sendable { public var challengeId: String; public var code: String }
            public var body: Body?
            public init(challengeId: String, code: String) { body = Body(challengeId: challengeId, code: code) }
            public var operationId: String { "auth.recovery_code.verify" }
            public var method: HTTPMethod { .post }
            public var path: String { "/auth/2fa/recovery-code/verify" }
            public var requiresAuth: Bool { false }
            public var requiresTenant: Bool { false }
        }

        public struct PasskeyOptions: Endpoint {
            public typealias Response = PasskeyAssertionOptions
            public struct Body: Encodable, Sendable { public var challengeId: String }
            public var body: Body?
            public init(challengeId: String) { body = Body(challengeId: challengeId) }
            public var operationId: String { "auth.passkey.options" }
            public var method: HTTPMethod { .post }
            public var path: String { "/auth/2fa/passkey/options" }
            public var requiresAuth: Bool { false }
            public var requiresTenant: Bool { false }
        }

        public struct PasskeyVerify: Endpoint {
            public typealias Response = SignInResult
            public struct Body: Encodable, Sendable { public var challengeId: String; public var assertion: PasskeyAssertion }
            public var body: Body?
            public init(challengeId: String, assertion: PasskeyAssertion) { body = Body(challengeId: challengeId, assertion: assertion) }
            public var operationId: String { "auth.passkey.verify" }
            public var method: HTTPMethod { .post }
            public var path: String { "/auth/2fa/passkey/verify" }
            public var requiresAuth: Bool { false }
            public var requiresTenant: Bool { false }
        }

        public struct Refresh: Endpoint {
            public typealias Response = TokenPair
            public struct Body: Encodable, Sendable { public var refreshToken: String }
            public var body: Body?
            public init(refreshToken: String) { body = Body(refreshToken: refreshToken) }
            public var operationId: String { "auth.token.refresh" }
            public var method: HTTPMethod { .post }
            public var path: String { "/auth/token/refresh" }
            public var requiresAuth: Bool { false }
            public var requiresTenant: Bool { false }
        }

        public struct SignOut: Endpoint {
            public typealias Response = EmptyResponse
            public struct Body: Encodable, Sendable { public var refreshToken: String }
            public var body: Body?
            public init(refreshToken: String) { body = Body(refreshToken: refreshToken) }
            public var operationId: String { "auth.sign_out" }
            public var method: HTTPMethod { .post }
            public var path: String { "/auth/sign-out" }
            public var requiresTenant: Bool { false }
        }

        public struct Me: Endpoint {
            public typealias Response = MeResponse
            public init() {}
            public var operationId: String { "me.get" }
            public var method: HTTPMethod { .get }
            public var path: String { "/me" }
            public var requiresTenant: Bool { false }
        }
    }
}
