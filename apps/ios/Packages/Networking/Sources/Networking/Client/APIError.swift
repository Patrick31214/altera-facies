import Foundation
import Core

/// The error envelope every API endpoint returns (contracts.md §3):
/// `{"error": {"code", "message", "details", "requestId"}}`.
public struct APIErrorEnvelope: Codable, Sendable, Equatable {
    public struct Body: Codable, Sendable, Equatable {
        public var code: String
        public var message: String
        public var details: JSONValue?
        public var requestId: String?
    }

    public var error: Body

    public init(code: String, message: String, details: JSONValue? = nil, requestId: String? = nil) {
        error = Body(code: code, message: message, details: details, requestId: requestId)
    }
}

/// An API failure. `code` is the server's stable snake_case code, or a
/// client-side code for transport problems. `message` is already pt-BR text
/// from the server (or from the catalog for client-side codes).
public struct APIError: Error, Sendable, Equatable {
    public struct Code: RawRepresentable, Hashable, Sendable, ExpressibleByStringLiteral {
        public let rawValue: String
        public init(rawValue: String) { self.rawValue = rawValue }
        public init(stringLiteral value: String) { rawValue = value }

        // Server codes.
        public static let unauthenticated: Code = "unauthenticated"
        public static let sessionExpired: Code = "session_expired"
        public static let deviceMismatch: Code = "device_mismatch"
        public static let stepUpRequired: Code = "step_up_required"
        public static let tenantRequired: Code = "tenant_invalid"
        public static let scanPackageInvalid: Code = "scan_package_invalid"
        public static let apnsNotConfigured: Code = "apns_not_configured"
        public static let invalidToken: Code = "invalid_token"
        public static let invalidGrant: Code = "invalid_grant"
        public static let invalidCredentials: Code = "invalid_credentials"
        public static let invalidCode: Code = "invalid_code"
        /// A wrong second factor on re-authentication (step-up) for a signed-in session.
        public static let mfaInvalidCode: Code = "mfa_invalid_code"
        public static let challengeExpired: Code = "challenge_expired"
        public static let permissionDenied: Code = "permission_denied"
        public static let notFound: Code = "not_found"
        public static let validationFailed: Code = "validation_failed"
        public static let conflict: Code = "conflict"
        public static let rateLimited: Code = "rate_limited"
        public static let spendLimitReached: Code = "spend_limit_reached"
        public static let featureDisabled: Code = "feature_disabled"
        public static let consentRequired: Code = "consent_required"
        public static let uploadExpired: Code = "upload_expired"
        public static let checksumMismatch: Code = "checksum_mismatch"
        /// The server is still checking an uploaded file (malware scan, content sniffing).
        public static let fileNotReady: Code = "file_not_ready"
        /// The server's check refused an uploaded file.
        public static let fileRejected: Code = "file_rejected"
        public static let serverError: Code = "internal_error"
        public static let unavailable: Code = "service_unavailable"
        // Client codes.
        public static let offline: Code = "client_offline"
        public static let timeout: Code = "client_timeout"
        public static let invalidResponse: Code = "client_invalid_response"
        public static let cancelled: Code = "client_cancelled"
        public static let insecureConnection: Code = "client_insecure_connection"
    }

    public var code: Code
    public var message: String
    public var details: JSONValue?
    public var requestId: String?
    public var httpStatus: Int?

    public init(code: Code, message: String, details: JSONValue? = nil, requestId: String? = nil, httpStatus: Int? = nil) {
        self.code = code
        self.message = message
        self.details = details
        self.requestId = requestId
        self.httpStatus = httpStatus
    }

    public init(envelope: APIErrorEnvelope, httpStatus: Int?) {
        self.init(code: Code(rawValue: envelope.error.code), message: envelope.error.message,
                  details: envelope.error.details, requestId: envelope.error.requestId, httpStatus: httpStatus)
    }

    /// Errors worth retrying automatically (with backoff): transport problems,
    /// rate limiting and server-side unavailability. Never validation or
    /// permission errors.
    public var isTransient: Bool {
        switch code {
        case .offline, .timeout, .rateLimited, .serverError, .unavailable: return true
        default:
            if let s = httpStatus { return s == 408 || s == 429 || (500...599).contains(s) }
            return false
        }
    }

    /// A wrong authenticator code, recovery code or passkey answer (sign-in or step-up).
    public var isWrongSecondFactor: Bool {
        code == .invalidCode || code == .mfaInvalidCode
    }

    /// The session is no longer valid: sign the user out (and bring them back to the same
    /// place after signing in). `session_expired` is a refused or reused refresh token,
    /// `device_mismatch` a token presented by another installation.
    public var requiresSignIn: Bool {
        code == .unauthenticated || code == .invalidGrant || code == .sessionExpired || code == .deviceMismatch
    }

    /// Client-side errors with catalog messages.
    public static func client(_ code: Code) -> APIError {
        let key: String
        switch code {
        case .offline: key = "error.offline"
        case .timeout: key = "error.timeout"
        case .cancelled: key = "error.cancelled"
        default: key = "error.invalid_response"
        }
        return APIError(code: code, message: L10n.tr(key))
    }
}
