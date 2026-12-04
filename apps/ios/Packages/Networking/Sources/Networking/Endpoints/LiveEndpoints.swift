import Foundation
import Core

// Build 5B · operations the app uses on the real API beyond the screens' first contract:
// badges, native push registration, live 3D status, step-up re-authentication and
// signing out of every device.

public struct UnreadCount: Codable, Sendable, Equatable {
    public var unreadCount: Int
    public init(unreadCount: Int) { self.unreadCount = unreadCount }
}

/// A notification of the signed-in person (`GET /notifications`). `link` is the website path of
/// the exact screen (the app opens it itself when it has the screen, the website otherwise).
public struct AppNotification: Codable, Sendable, Equatable, Identifiable {
    public enum Priority: String, Codable, Sendable { case low, normal, high, urgent }
    public var id: String
    public var category: String
    public var priority: Priority
    public var title: String
    public var body: String?
    public var link: String
    public var readAt: Date?
    public var createdAt: Date
    public var isUnread: Bool { readAt == nil }

    public init(id: String, category: String, priority: Priority, title: String, body: String?, link: String,
                readAt: Date?, createdAt: Date) {
        self.id = id
        self.category = category
        self.priority = priority
        self.title = title
        self.body = body
        self.link = link
        self.readAt = readAt
        self.createdAt = createdAt
    }
}

public struct NotificationPage: Codable, Sendable, Equatable {
    public var items: [AppNotification]
    public var nextCursor: String?
    public var unreadCount: Int

    public init(items: [AppNotification], nextCursor: String?, unreadCount: Int) {
        self.items = items
        self.nextCursor = nextCursor
        self.unreadCount = unreadCount
    }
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
    public init(enabled: Bool, topics: [String]) {
        self.enabled = enabled
        self.topics = topics
    }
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

        public init(fidelity: String, accuracyMm: Double?, headUrl: String, urlsExpireAt: Date) {
            self.fidelity = fidelity
            self.accuracyMm = accuracyMm
            self.headUrl = headUrl
            self.urlsExpireAt = urlsExpireAt
        }
    }

    public var id: String
    public var state: State
    public var stage: String?
    public var progress: Double
    public var fidelity: String?
    public var accuracyMm: Double?
    public var errorCode: String?
    public var head: Head?

    public init(id: String, state: State, stage: String?, progress: Double, fidelity: String?, accuracyMm: Double?,
                errorCode: String?, head: Head?) {
        self.id = id
        self.state = state
        self.stage = stage
        self.progress = progress
        self.fidelity = fidelity
        self.accuracyMm = accuracyMm
        self.errorCode = errorCode
        self.head = head
    }
}

/// An incident as the server has it (`GET /emergency/incidents/{id}`): opened from a push about
/// someone else's incident, the app shows it live and lets a permitted person take it over.
public struct RemoteIncident: Codable, Sendable, Equatable, Identifiable {
    public struct Step: Codable, Sendable, Equatable, Identifiable {
        public var id: String
        public var title: String
        public var critical: Bool
    }
    public struct ProtocolInfo: Codable, Sendable, Equatable {
        public var title: String
        public var steps: [Step]
    }
    public struct Event: Codable, Sendable, Equatable, Identifiable {
        public var id: String
        public var kind: String
        public var stepId: String?
        public var occurredAt: Date
        public var elapsedSeconds: Double
        public var note: String?
        public var recordedByName: String?
    }
    public enum Status: String, Codable, Sendable { case open, closed }

    public var id: String
    public var status: Status
    public var startedAt: Date
    public var context: String?
    public var `protocol`: ProtocolInfo
    public var patientName: String?
    public var startedByName: String?
    public var acknowledgedAt: Date?
    public var acknowledgedByName: String?
    public var escalationLevel: Int
    public var closedAt: Date?
    public var events: [Event]
}

public struct StepUpResult: Codable, Sendable, Equatable {
    public var stepUpValidUntil: Date
    public init(stepUpValidUntil: Date) { self.stepUpValidUntil = stepUpValidUntil }
}

public struct StepUpPasskeyOptions: Codable, Sendable, Equatable {
    public var challengeId: String
    public var options: JSONValue
}

public struct RevokedSessions: Codable, Sendable, Equatable {
    public var revoked: Int
    public init(revoked: Int) { self.revoked = revoked }
}

/// The server's check of an uploaded file (malware scan, content sniffing): actions on the file
/// answer `file_not_ready` until it ends.
public struct UploadedFileCheck: Codable, Sendable, Equatable {
    public enum Status: String, Codable, Sendable { case processing, available, quarantined, rejected }
    public var uploadId: UploadID
    public var objectId: String
    public var kind: String
    public var status: Status
    public var reason: String?

    public init(uploadId: UploadID, objectId: String, kind: String, status: Status, reason: String?) {
        self.uploadId = uploadId
        self.objectId = objectId
        self.kind = kind
        self.status = status
        self.reason = reason
    }
}

public extension API.Uploads {
    /// Where the server's check of a completed upload stands (only the uploader can ask).
    struct FileCheck: Endpoint {
        public typealias Response = UploadedFileCheck
        public var uploadId: UploadID
        public init(uploadId: UploadID) { self.uploadId = uploadId }
        public var operationId: String { "uploads.file.get" }
        public var method: HTTPMethod { .get }
        public var path: String { "/uploads/\(uploadId.rawValue)/file" }
    }
}

public extension API {
    enum Notifications {
        /// The person's notifications, newest first (keyset pagination).
        public struct List: Endpoint {
            public typealias Response = NotificationPage
            public var cursor: String?
            public var unreadOnly: Bool
            public init(cursor: String? = nil, unreadOnly: Bool = false) {
                self.cursor = cursor
                self.unreadOnly = unreadOnly
            }
            public var operationId: String { "notifications.list" }
            public var method: HTTPMethod { .get }
            public var path: String { "/notifications" }
            public var requiresTenant: Bool { false }
            public var query: [URLQueryItem] {
                var q = [URLQueryItem(name: "limit", value: "30")]
                if let cursor { q.append(URLQueryItem(name: "cursor", value: cursor)) }
                if unreadOnly { q.append(URLQueryItem(name: "unread", value: "true")) }
                return q
            }
        }

        public struct MarkRead: Endpoint {
            public typealias Response = Networking.UnreadCount
            public var notificationId: String
            public init(notificationId: String) { self.notificationId = notificationId }
            public var body: EmptyBody? { EmptyBody() }
            public var operationId: String { "notifications.read" }
            public var method: HTTPMethod { .post }
            public var path: String { "/notifications/\(notificationId)/read" }
            public var requiresTenant: Bool { false }
        }

        public struct MarkAllRead: Endpoint {
            public typealias Response = Networking.UnreadCount
            public init() {}
            public var body: EmptyBody? { EmptyBody() }
            public var operationId: String { "notifications.read_all" }
            public var method: HTTPMethod { .post }
            public var path: String { "/notifications/read-all" }
            public var requiresTenant: Bool { false }
        }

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

    enum EmergencyLive {
        public struct Incident: Endpoint {
            public typealias Response = RemoteIncident
            public var incidentId: IncidentID
            public init(incidentId: IncidentID) { self.incidentId = incidentId }
            public var operationId: String { "emergency.incidents.get" }
            public var method: HTTPMethod { .get }
            public var path: String { "/emergency/incidents/\(incidentId.rawValue)" }
        }

        /// A named person takes the incident over (stops the escalation; law 10).
        public struct Acknowledge: Endpoint {
            public typealias Response = RemoteIncident
            public struct Body: Encodable, Sendable { public var eventId: String }
            public var incidentId: IncidentID
            public var body: Body?
            public init(incidentId: IncidentID, eventId: String) {
                self.incidentId = incidentId
                body = Body(eventId: eventId)
            }
            public var operationId: String { "emergency.incidents.acknowledge" }
            public var method: HTTPMethod { .post }
            public var path: String { "/emergency/incidents/\(incidentId.rawValue)/acknowledge" }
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
