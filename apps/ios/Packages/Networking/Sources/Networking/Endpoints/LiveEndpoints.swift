import Foundation
import Core

// Build 5B · operations the app uses on the real API beyond the screens' first contract:
// badges, native push registration, live 3D status, step-up re-authentication and
// signing out of every device.

public struct UnreadCount: Codable, Sendable, Equatable {
    public var unreadCount: Int
}

public struct APNsDevice: Codable, Sendable, Equatable {
    public var id: String
    public var label: String
    public var platform: String?
    public var status: String
    public var pushEnabled: Bool
}

public struct APNsStatus: Codable, Sendable, Equatable {
    public var enabled: Bool
    public var topics: [String]
}

/// A 3D reconstruction as the app follows it (the subset of `GET /face3d/reconstructions/{id}` it shows).
public struct ReconstructionStatus: Codable, Sendable, Equatable {
    public enum State: String, Codable, Sendable {
        case queued, submitted, running, storing, succeeded, failed, cancelled

        /// The app's four states (contracts.md §8 ScanProcessingJob).
        public var jobState: ScanProcessingJob.State {
            switch self {
            case .queued, .submitted: return .queued
            case .running, .storing: return .processing
            case .succeeded: return .done
            case .failed, .cancelled: return .failed
            }
        }

        public var isFinal: Bool { self == .succeeded || self == .failed || self == .cancelled }
    }

    public struct Head: Codable, Sendable, Equatable {
        public var fidelity: String
        public var accuracyMm: Double?
        public var headUrl: String
        public var urlsExpireAt: Date
    }

    public var id: String
    public var state: State
    public var stage: String?
    public var progress: Double
    public var fidelity: String?
    public var accuracyMm: Double?
    public var errorCode: String?
    public var head: Head?
}

public struct StepUpResult: Codable, Sendable, Equatable {
    public var stepUpValidUntil: Date
}

public struct StepUpPasskeyOptions: Codable, Sendable, Equatable {
    public var challengeId: String
    public var options: JSONValue
}

public struct RevokedSessions: Codable, Sendable, Equatable {
    public var revoked: Int
}

public extension API {
    enum Notifications {
        /// The badge count (unread notifications).
        public struct UnreadCount: Endpoint {
            public typealias Response = Networking.UnreadCount
            public init() {}
            public var operationId: String { "notifications.unread_count" }
            public var method: HTTPMethod { .get }
            public var path: String { "/notifications/unread-count" }
            public var requiresTenant: Bool { false }
        }

        /// Whether this server sends app notifications (APNs configured).
        public struct APNsStatus: Endpoint {
            public typealias Response = Networking.APNsStatus
            public init() {}
            public var operationId: String { "ios.notifications.apns_status" }
            public var method: HTTPMethod { .get }
            public var path: String { "/notifications/apns" }
            public var requiresTenant: Bool { false }
        }

        /// Registers this installation's APNs token (one device per installation, like Web Push).
        public struct RegisterAPNs: Endpoint {
            public typealias Response = APNsDevice
            public struct Body: Encodable, Sendable {
                public var deviceToken: String
                public var environment: String
                public var topic: String
                public var label: String?
            }
            public var body: Body?
            public init(deviceToken: String, sandbox: Bool, bundleId: String, label: String?) {
                body = Body(deviceToken: deviceToken, environment: sandbox ? "sandbox" : "production", topic: bundleId, label: label)
            }
            public var operationId: String { "ios.notifications.apns_register" }
            public var method: HTTPMethod { .post }
            public var path: String { "/notifications/devices/apns" }
            public var requiresTenant: Bool { false }
        }
    }

    enum Face3D {
        /// The live state of a reconstruction (followed over realtime, read again after a reconnect).
        public struct Reconstruction: Endpoint {
            public typealias Response = ReconstructionStatus
            public var reconstructionId: String
            public var includeHead: Bool
            public init(reconstructionId: String, includeHead: Bool = false) {
                self.reconstructionId = reconstructionId
                self.includeHead = includeHead
            }
            public var operationId: String { "face3d.reconstruction.get" }
            public var method: HTTPMethod { .get }
            public var path: String { "/face3d/reconstructions/\(reconstructionId)" }
            public var query: [URLQueryItem] { [URLQueryItem(name: "include", value: includeHead ? "head" : "none")] }
        }
    }

    enum Security {
        /// Re-authentication before a sensitive action (the server answers `step_up_required`).
        public struct StepUp: Endpoint {
            public typealias Response = StepUpResult
            public struct Body: Encodable, Sendable {
                public var method: String
                public var code: String?
                public var challengeId: String?
                public var response: JSONValue?
            }
            public var body: Body?
            public init(totp code: String) { body = Body(method: "totp", code: code, challengeId: nil, response: nil) }
            public init(recoveryCode code: String) { body = Body(method: "recovery_code", code: code, challengeId: nil, response: nil) }
            public init(passkeyChallengeId: String, response: JSONValue) {
                body = Body(method: "webauthn", code: nil, challengeId: passkeyChallengeId, response: response)
            }
            public var operationId: String { "auth.step_up" }
            public var method: HTTPMethod { .post }
            public var path: String { "/auth/step-up" }
            public var requiresTenant: Bool { false }
        }

        public struct StepUpPasskeyOptions: Endpoint {
            public typealias Response = Networking.StepUpPasskeyOptions
            public init() {}
            public var body: EmptyBody? { EmptyBody() }
            public var operationId: String { "auth.step_up.passkey_options" }
            public var method: HTTPMethod { .post }
            public var path: String { "/auth/step-up/passkey/options" }
            public var requiresTenant: Bool { false }
        }

        /// Ends every other session of this person (then the app signs out here too).
        public struct RevokeOtherSessions: Endpoint {
            public typealias Response = RevokedSessions
            public init() {}
            public var body: EmptyBody? { EmptyBody() }
            public var operationId: String { "account.sessions.revoke_others" }
            public var method: HTTPMethod { .post }
            public var path: String { "/account/sessions/revoke-others" }
            public var requiresTenant: Bool { false }
        }
    }
}
