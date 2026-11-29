import Foundation
import Core

// MARK: - DTOs

public enum UploadKind: String, Codable, Sendable {
    /// A `.afscan` package (contracts.md §5).
    case scanPackage = "scan_package"
    /// An AR mirror explanation video.
    case explanationVideo = "explanation_video"
    /// A photo attached to an emergency incident.
    case incidentPhoto = "incident_photo"
}

/// Server-side multi-part upload session.
public struct UploadSession: Codable, Sendable, Equatable {
    public var uploadId: UploadID
    public var partSize: Int64
    public var partCount: Int
    public var expiresAt: Date

    public init(uploadId: UploadID, partSize: Int64, partCount: Int, expiresAt: Date) {
        self.uploadId = uploadId
        self.partSize = partSize
        self.partCount = partCount
        self.expiresAt = expiresAt
    }
}

public struct UploadStatus: Codable, Sendable, Equatable {
    public enum State: String, Codable, Sendable { case open, completed, expired }
    public var uploadId: UploadID
    public var state: State
    /// Parts the server already holds, with their receipts (used to resume).
    public var receivedParts: [UploadPartReceipt]

    public init(uploadId: UploadID, state: State, receivedParts: [UploadPartReceipt]) {
        self.uploadId = uploadId
        self.state = state
        self.receivedParts = receivedParts
    }
}

public struct CompletedUpload: Codable, Sendable, Equatable {
    /// The stored object (scan or media) created from the upload.
    public var objectId: String
    public var kind: UploadKind
    public var byteSize: Int64

    public init(objectId: String, kind: UploadKind, byteSize: Int64) {
        self.objectId = objectId
        self.kind = kind
        self.byteSize = byteSize
    }
}

public struct ScanProcessingJob: Codable, Sendable, Equatable {
    public enum State: String, Codable, Sendable { case queued, processing, done, failed }
    public var jobId: String
    public var scanId: String
    public var state: State
    public var estimatedCost: Money?

    public init(jobId: String, scanId: String, state: State, estimatedCost: Money?) {
        self.jobId = jobId
        self.scanId = scanId
        self.state = state
        self.estimatedCost = estimatedCost
    }
}

/// A point planned in the 3D Studio, bound to the ARKit face topology.
///
/// `sites` are the injection sites in ARKit face-anchor space (metres) on the
/// canonical neutral face, one `[x, y, z]` per site; the app binds each to the
/// nearest mesh vertex so it follows expressions.
public struct PlannedPoint: Codable, Sendable, Equatable, Identifiable {
    public var id: PlannedPointID
    /// "T1", "T2"…
    public var label: String
    public var regionId: String
    public var productKind: ProductKind
    public var productName: String?
    public var quantity: Quantity
    public var depth: String?
    public var technique: String?
    public var sites: [[Float]]
    /// The muscle this point treats (muscle ids of `MuscleCatalog`), for the
    /// "Por que aqui?" explanation.
    public var targetMuscleId: String?
    public var plannedBy: String?

    public init(id: PlannedPointID, label: String, regionId: String, productKind: ProductKind, productName: String?,
                quantity: Quantity, depth: String?, technique: String?, sites: [[Float]], targetMuscleId: String?, plannedBy: String?) {
        self.id = id
        self.label = label
        self.regionId = regionId
        self.productKind = productKind
        self.productName = productName
        self.quantity = quantity
        self.depth = depth
        self.technique = technique
        self.sites = sites
        self.targetMuscleId = targetMuscleId
        self.plannedBy = plannedBy
    }
}

/// A licensed anatomy layer pack for the AR mirror (textures in the ARKit face
/// UV layout). `status == .notInstalled` → "Em breve", never faked.
public struct LayerPackInfo: Codable, Sendable, Equatable {
    public var layerId: AnatomyLayerID
    public var status: LayerPackStatus
    public var version: String?
    public var downloadURL: URL?
    public var sha256: String?
    public var byteSize: Int64?
    public var licence: String?

    public init(layerId: AnatomyLayerID, status: LayerPackStatus, version: String? = nil, downloadURL: URL? = nil,
                sha256: String? = nil, byteSize: Int64? = nil, licence: String? = nil) {
        self.layerId = layerId
        self.status = status
        self.version = version
        self.downloadURL = downloadURL
        self.sha256 = sha256
        self.byteSize = byteSize
        self.licence = licence
    }
}

public struct PatientPhoto: Codable, Sendable, Equatable, Identifiable {
    public enum Angle: String, Codable, Sendable { case front, left45 = "left_45", right45 = "right_45" }
    public var id: String
    public var sessionId: SessionID?
    public var takenAt: Date
    public var angle: Angle
    /// Short-lived signed URL.
    public var url: URL
    public var urlExpiresAt: Date

    public init(id: String, sessionId: SessionID?, takenAt: Date, angle: Angle, url: URL, urlExpiresAt: Date) {
        self.id = id
        self.sessionId = sessionId
        self.takenAt = takenAt
        self.angle = angle
        self.url = url
        self.urlExpiresAt = urlExpiresAt
    }
}

public struct ProposalResult: Codable, Sendable, Equatable {
    public var proposal: AIProposal
    /// The executed action's output (e.g. the created record id).
    public var result: JSONValue?

    public init(proposal: AIProposal, result: JSONValue?) {
        self.proposal = proposal
        self.result = result
    }
}

// MARK: - Endpoints

public extension API {
    enum Agenda {
        /// Sessions for a day in the clinic's time zone ("YYYY-MM-DD").
        public struct Sessions: Endpoint {
            public typealias Response = Page<SessionContext>
            public var clinicId: ClinicID
            public var day: String
            public var limit: Int
            public var cursor: String?
            public init(clinicId: ClinicID, day: String, limit: Int = 50, cursor: String? = nil) {
                self.clinicId = clinicId
                self.day = day
                self.limit = limit
                self.cursor = cursor
            }
            public var operationId: String { "agenda.sessions.list" }
            public var method: HTTPMethod { .get }
            public var path: String { "/clinics/\(clinicId.rawValue)/sessions" }
            public var query: [URLQueryItem] {
                var q = [URLQueryItem(name: "date", value: day), URLQueryItem(name: "limit", value: String(limit))]
                if let cursor { q.append(URLQueryItem(name: "cursor", value: cursor)) }
                return q
            }
        }

        public struct Session: Endpoint {
            public typealias Response = SessionContext
            public var id: SessionID
            public init(id: SessionID) { self.id = id }
            public var operationId: String { "sessions.get" }
            public var method: HTTPMethod { .get }
            public var path: String { "/sessions/\(id.rawValue)" }
        }
    }

    enum Consents {
        /// Records that the patient consented, as attested by the professional.
        public struct Record: Endpoint {
            public typealias Response = ConsentRecord
            public struct Body: Encodable, Sendable { public var purpose: ConsentPurpose; public var sessionId: SessionID?; public var textVersion: String }
            public var patientId: PatientID
            public var body: Body?
            public init(patientId: PatientID, purpose: ConsentPurpose, sessionId: SessionID?, textVersion: String) {
                self.patientId = patientId
                body = Body(purpose: purpose, sessionId: sessionId, textVersion: textVersion)
            }
            public var operationId: String { "consents.record" }
            public var method: HTTPMethod { .post }
            public var path: String { "/patients/\(patientId.rawValue)/consents" }
        }
    }

    enum Uploads {
        public struct Create: Endpoint {
            public typealias Response = UploadSession
            public struct Body: Encodable, Sendable {
                public var kind: UploadKind
                public var patientId: PatientID
                public var sessionId: SessionID?
                public var contentType: String
                public var byteSize: Int64
                public var sha256: String
                public var metadata: [String: String]
            }
            public var body: Body?
            public init(kind: UploadKind, patientId: PatientID, sessionId: SessionID?, contentType: String, byteSize: Int64, sha256: String, metadata: [String: String]) {
                body = Body(kind: kind, patientId: patientId, sessionId: sessionId, contentType: contentType, byteSize: byteSize, sha256: sha256, metadata: metadata)
            }
            public var operationId: String { "uploads.create" }
            public var method: HTTPMethod { .post }
            public var path: String { "/uploads" }
        }

        public struct Status: Endpoint {
            public typealias Response = UploadStatus
            public var uploadId: UploadID
            public init(uploadId: UploadID) { self.uploadId = uploadId }
            public var operationId: String { "uploads.get" }
            public var method: HTTPMethod { .get }
            public var path: String { "/uploads/\(uploadId.rawValue)" }
        }

        public struct Complete: Endpoint {
            public typealias Response = CompletedUpload
            public struct Body: Encodable, Sendable { public var parts: [UploadPartReceipt] }
            public var uploadId: UploadID
            public var body: Body?
            public init(uploadId: UploadID, parts: [UploadPartReceipt]) {
                self.uploadId = uploadId
                body = Body(parts: parts)
            }
            public var operationId: String { "uploads.complete" }
            public var method: HTTPMethod { .post }
            public var path: String { "/uploads/\(uploadId.rawValue)/complete" }
        }
    }

    enum Scans {
        /// Starts 3D reconstruction. Costs money: only from an explicit tap.
        public struct Process: Endpoint {
            public typealias Response = ScanProcessingJob
            public var scanId: String
            public init(scanId: String) { self.scanId = scanId }
            public var operationId: String { "scans.process" }
            public var method: HTTPMethod { .post }
            public var path: String { "/scans/\(scanId)/process" }
            public var incursCost: Bool { true }
        }
    }

    enum Mirror {
        public struct PlannedPoints: Endpoint {
            public typealias Response = [PlannedPoint]
            public var sessionId: SessionID
            public init(sessionId: SessionID) { self.sessionId = sessionId }
            public var operationId: String { "treatment_plans.points.list" }
            public var method: HTTPMethod { .get }
            public var path: String { "/sessions/\(sessionId.rawValue)/planned-points" }
        }

        public struct LayerPacks: Endpoint {
            public typealias Response = [LayerPackInfo]
            public init() {}
            public var operationId: String { "anatomy.layer_packs.list" }
            public var method: HTTPMethod { .get }
            public var path: String { "/anatomy/layer-packs" }
            public var query: [URLQueryItem] { [URLQueryItem(name: "platform", value: "ios_arkit_face")] }
        }

        public struct StandardPhotos: Endpoint {
            public typealias Response = Page<PatientPhoto>
            public var patientId: PatientID
            public var cursor: String?
            public init(patientId: PatientID, cursor: String? = nil) {
                self.patientId = patientId
                self.cursor = cursor
            }
            public var operationId: String { "patients.photos.list" }
            public var method: HTTPMethod { .get }
            public var path: String { "/patients/\(patientId.rawValue)/photos" }
            public var query: [URLQueryItem] {
                var q = [URLQueryItem(name: "kind", value: "standardized"), URLQueryItem(name: "limit", value: "30")]
                if let cursor { q.append(URLQueryItem(name: "cursor", value: cursor)) }
                return q
            }
        }

        /// Sends an uploaded explanation video to the patient (portal + the
        /// clinic's message channel). A human action, never automatic.
        public struct SendToPatient: Endpoint {
            public typealias Response = EmptyResponse
            public struct Body: Encodable, Sendable { public var mediaId: String; public var note: String? }
            public var patientId: PatientID
            public var body: Body?
            public init(patientId: PatientID, mediaId: String, note: String?) {
                self.patientId = patientId
                body = Body(mediaId: mediaId, note: note)
            }
            public var operationId: String { "patients.media.send" }
            public var method: HTTPMethod { .post }
            public var path: String { "/patients/\(patientId.rawValue)/media/send" }
            public var incursCost: Bool { true }
        }
    }

    enum Records {
        /// Structures a dictation into a draft. AI call: metered, explicit only.
        public struct Structure: Endpoint {
            public typealias Response = ClinicalRecordDraft
            public struct Body: Encodable, Sendable { public var sessionId: SessionID?; public var transcript: String; public var locale: String }
            public var body: Body?
            public init(sessionId: SessionID?, transcript: String, locale: String) {
                body = Body(sessionId: sessionId, transcript: transcript, locale: locale)
            }
            public var operationId: String { "records.drafts.structure" }
            public var method: HTTPMethod { .post }
            public var path: String { "/records/drafts/structure" }
            public var incursCost: Bool { true }
        }
    }

    enum Proposals {
        /// Creates a proposal; executes nothing (contracts.md §3).
        public struct Create: Endpoint {
            public typealias Response = AIProposal
            public struct Body: Encodable, Sendable { public var actionId: String; public var input: JSONValue; public var rationale: String }
            public var body: Body?
            public init(actionId: String, input: JSONValue, rationale: String) {
                body = Body(actionId: actionId, input: input, rationale: rationale)
            }
            public var operationId: String { "ai.proposals.create" }
            public var method: HTTPMethod { .post }
            public var path: String { "/ai/proposals" }
        }

        /// A permitted human confirms; the backend runs the action as them.
        public struct Confirm: Endpoint {
            public typealias Response = ProposalResult
            public var id: ProposalID
            public init(id: ProposalID) { self.id = id }
            public var operationId: String { "ai.proposals.confirm" }
            public var method: HTTPMethod { .post }
            public var path: String { "/ai/proposals/\(id.rawValue)/confirm" }
        }

        public struct Reject: Endpoint {
            public typealias Response = AIProposal
            public struct Body: Encodable, Sendable { public var reason: String? }
            public var id: ProposalID
            public var body: Body?
            public init(id: ProposalID, reason: String?) {
                self.id = id
                body = Body(reason: reason)
            }
            public var operationId: String { "ai.proposals.reject" }
            public var method: HTTPMethod { .post }
            public var path: String { "/ai/proposals/\(id.rawValue)/reject" }
        }
    }
}
