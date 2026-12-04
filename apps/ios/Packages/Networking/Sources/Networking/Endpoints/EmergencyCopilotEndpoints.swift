import Foundation
import Core

// MARK: - Emergency DTOs

/// A clinic-defined emergency protocol (e.g. suspected vascular occlusion).
/// The content is written and approved by the clinic; the app guides and
/// records, it never diagnoses or prescribes.
public struct EmergencyProtocol: Codable, Sendable, Equatable, Identifiable {
    public struct Step: Codable, Sendable, Equatable, Identifiable {
        public enum Kind: String, Codable, Sendable {
            /// Something to do, ticked when done.
            case action
            /// Signs to assess; may carry photos.
            case assessment
            /// The clinic's written step-by-step protocol, opened in place.
            case protocolReview = "protocol_review"
            /// Shows hyaluronidase stock and expiry.
            case stockCheck = "stock_check"
            /// Calls the referral contact.
            case referralCall = "referral_call"
        }

        public var id: String
        public var kind: Kind
        public var title: String
        public var detail: String?
        /// Instructions shown when the step is opened (protocol_review).
        public var instructions: [String]

        public init(id: String, kind: Kind, title: String, detail: String?, instructions: [String] = []) {
            self.id = id
            self.kind = kind
            self.title = title
            self.detail = detail
            self.instructions = instructions
        }
    }

    public var id: ProtocolID
    public var title: String
    public var version: String
    public var approvedBy: String?
    public var updatedAt: Date
    public var steps: [Step]

    public init(id: ProtocolID, title: String, version: String, approvedBy: String?, updatedAt: Date, steps: [Step]) {
        self.id = id
        self.title = title
        self.version = version
        self.approvedBy = approvedBy
        self.updatedAt = updatedAt
        self.steps = steps
    }
}

public struct ReferralContact: Codable, Sendable, Equatable, Identifiable {
    public var id: ContactID
    public var name: String
    public var role: String
    /// E.164 phone number.
    public var phone: String
    public var isPrimary: Bool

    public init(id: ContactID, name: String, role: String, phone: String, isPrimary: Bool) {
        self.id = id
        self.name = name
        self.role = role
        self.phone = phone
        self.isPrimary = isPrimary
    }
}

/// One entry of the incident timeline. Created on the device with a UUIDv7 id
/// so it can be recorded offline and synced idempotently later.
public struct IncidentEvent: Codable, Sendable, Equatable, Identifiable {
    public enum Kind: String, Codable, Sendable {
        case started
        case stepCompleted = "step_completed"
        case stepReopened = "step_reopened"
        case note
        case photoAttached = "photo_attached"
        case callStarted = "call_started"
        case ended
    }

    public var id: String
    public var incidentId: IncidentID
    public var kind: Kind
    public var stepId: String?
    public var occurredAt: Date
    /// Seconds since the incident started, from the monotonic clock (immune to
    /// device clock changes).
    public var elapsedSeconds: Double
    public var note: String?
    public var recordedBy: UserID?

    public init(id: String, incidentId: IncidentID, kind: Kind, stepId: String?, occurredAt: Date,
                elapsedSeconds: Double, note: String?, recordedBy: UserID?) {
        self.id = id
        self.incidentId = incidentId
        self.kind = kind
        self.stepId = stepId
        self.occurredAt = occurredAt
        self.elapsedSeconds = elapsedSeconds
        self.note = note
        self.recordedBy = recordedBy
    }
}

public struct IncidentHeader: Codable, Sendable, Equatable {
    public var id: IncidentID
    public var sessionId: SessionID?
    public var patientId: PatientID?
    public var protocolId: ProtocolID
    public var protocolVersion: String
    public var startedAt: Date
    /// Region and product context ("lábio superior · AH 0,4 ml").
    public var context: String?

    public init(id: IncidentID, sessionId: SessionID?, patientId: PatientID?, protocolId: ProtocolID, protocolVersion: String, startedAt: Date, context: String?) {
        self.id = id
        self.sessionId = sessionId
        self.patientId = patientId
        self.protocolId = protocolId
        self.protocolVersion = protocolVersion
        self.startedAt = startedAt
        self.context = context
    }
}

public struct AcceptedEvents: Codable, Sendable, Equatable {
    public var accepted: [String]
    public init(accepted: [String]) { self.accepted = accepted }
}

// MARK: - Copilot DTOs

/// A structured block in a Copilot answer, rendered as a card.
public enum CopilotBlock: Codable, Sendable, Equatable {
    public struct StockLine: Codable, Sendable, Equatable {
        public var label: String
        public var needed: String
        public var available: Int
        public var sufficient: Bool
        public init(label: String, needed: String, available: Int, sufficient: Bool) {
            self.label = label
            self.needed = needed
            self.available = available
            self.sufficient = sufficient
        }
    }

    public struct Metric: Codable, Sendable, Equatable {
        public var label: String
        public var value: Money
        public var caption: String?
        public init(label: String, value: Money, caption: String?) {
            self.label = label
            self.value = value
            self.caption = caption
        }
    }

    public struct ListItem: Codable, Sendable, Equatable {
        public var title: String
        public var subtitle: String?
        /// Deep link to the exact place (rule 13).
        public var link: String?
        public init(title: String, subtitle: String?, link: String?) {
            self.title = title
            self.subtitle = subtitle
            self.link = link
        }
    }

    case stockCheck(title: String, lines: [StockLine])
    case metrics(title: String, primary: Metric, secondary: Metric?)
    case list(title: String, items: [ListItem])

    private enum CodingKeys: String, CodingKey { case type, title, lines, primary, secondary, items }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        let title = try c.decode(String.self, forKey: .title)
        switch try c.decode(String.self, forKey: .type) {
        case "stock_check": self = .stockCheck(title: title, lines: try c.decode([StockLine].self, forKey: .lines))
        case "metrics": self = .metrics(title: title, primary: try c.decode(Metric.self, forKey: .primary), secondary: try c.decodeIfPresent(Metric.self, forKey: .secondary))
        case "list": self = .list(title: title, items: try c.decode([ListItem].self, forKey: .items))
        case let other: throw DecodingError.dataCorruptedError(forKey: .type, in: c, debugDescription: "Unknown block \(other)")
        }
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        switch self {
        case .stockCheck(let title, let lines):
            try c.encode("stock_check", forKey: .type); try c.encode(title, forKey: .title); try c.encode(lines, forKey: .lines)
        case .metrics(let title, let primary, let secondary):
            try c.encode("metrics", forKey: .type); try c.encode(title, forKey: .title); try c.encode(primary, forKey: .primary)
            try c.encodeIfPresent(secondary, forKey: .secondary)
        case .list(let title, let items):
            try c.encode("list", forKey: .type); try c.encode(title, forKey: .title); try c.encode(items, forKey: .items)
        }
    }
}

public struct CopilotReply: Codable, Sendable, Equatable {
    public var conversationId: ConversationID
    public var messageId: String
    public var text: String?
    public var blocks: [CopilotBlock]
    /// Actions the AI proposes. Nothing runs until a permitted human confirms.
    public var proposals: [AIProposal]
    public var suggestions: [String]
    public var cost: Money?

    public init(conversationId: ConversationID, messageId: String, text: String?, blocks: [CopilotBlock],
                proposals: [AIProposal], suggestions: [String], cost: Money?) {
        self.conversationId = conversationId
        self.messageId = messageId
        self.text = text
        self.blocks = blocks
        self.proposals = proposals
        self.suggestions = suggestions
        self.cost = cost
    }
}

// MARK: - Endpoints

public extension API {
    enum Emergency {
        public struct Protocols: Endpoint {
            public typealias Response = [EmergencyProtocol]
            public var clinicId: ClinicID
            public init(clinicId: ClinicID) { self.clinicId = clinicId }
            public var operationId: String { "emergency.protocols.list" }
            public var method: HTTPMethod { .get }
            public var path: String { "/clinics/\(clinicId.rawValue)/emergency-protocols" }
        }

        public struct ReferralContacts: Endpoint {
            public typealias Response = [ReferralContact]
            public var clinicId: ClinicID
            public init(clinicId: ClinicID) { self.clinicId = clinicId }
            public var operationId: String { "emergency.contacts.list" }
            public var method: HTTPMethod { .get }
            public var path: String { "/clinics/\(clinicId.rawValue)/referral-contacts" }
        }

        /// Idempotent create (PUT with the client-generated id): safe to replay
        /// from the offline queue.
        public struct OpenIncident: Endpoint {
            public typealias Response = IncidentHeader
            public var body: IncidentHeader?
            public init(header: IncidentHeader) { body = header }
            public var operationId: String { "emergency.incidents.open" }
            public var method: HTTPMethod { .put }
            public var path: String { "/incidents/\(body!.id.rawValue)" }
        }

        public struct AppendEvents: Endpoint {
            public typealias Response = AcceptedEvents
            public struct Body: Encodable, Sendable { public var events: [IncidentEvent] }
            public var incidentId: IncidentID
            public var body: Body?
            public init(incidentId: IncidentID, events: [IncidentEvent]) {
                self.incidentId = incidentId
                body = Body(events: events)
            }
            public var operationId: String { "emergency.incidents.events.append" }
            public var method: HTTPMethod { .post }
            public var path: String { "/incidents/\(incidentId.rawValue)/events" }
        }
    }

    enum Stock {
        public struct Lots: Endpoint {
            public typealias Response = Page<StockLot>
            public var clinicId: ClinicID
            public var kind: ProductKind?
            public var cursor: String?
            public init(clinicId: ClinicID, kind: ProductKind?, cursor: String? = nil) {
                self.clinicId = clinicId
                self.kind = kind
                self.cursor = cursor
            }
            public var operationId: String { "stock.lots.list" }
            public var method: HTTPMethod { .get }
            public var path: String { "/clinics/\(clinicId.rawValue)/stock/lots" }
            public var query: [URLQueryItem] {
                var q = [URLQueryItem(name: "limit", value: "100"), URLQueryItem(name: "inStock", value: "true")]
                if let kind { q.append(URLQueryItem(name: "productKind", value: kind.rawValue)) }
                if let cursor { q.append(URLQueryItem(name: "cursor", value: cursor)) }
                return q
            }
        }
    }

    enum Copilot {
        /// Sends a question. AI call: metered, only from an explicit send.
        public struct Ask: Endpoint {
            public typealias Response = CopilotReply
            public struct Body: Encodable, Sendable {
                public var conversationId: ConversationID?
                public var message: String
                public var inputMode: String
                public var locale: String
                /// Streams the answer to the person's realtime channel (`ai.stream` events with this id).
                public var streamId: String?
            }
            public var body: Body?
            public init(conversationId: ConversationID?, message: String, viaVoice: Bool, locale: String, streamId: String? = nil) {
                body = Body(conversationId: conversationId, message: message, inputMode: viaVoice ? "voice" : "text", locale: locale, streamId: streamId)
            }
            public var operationId: String { "copilot.messages.create" }
            public var method: HTTPMethod { .post }
            public var path: String { "/copilot/messages" }
            public var incursCost: Bool { true }
        }
    }
}
