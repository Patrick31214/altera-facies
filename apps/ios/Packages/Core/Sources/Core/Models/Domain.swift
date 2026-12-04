import Foundation

// MARK: - People and context

public struct UserProfile: Codable, Hashable, Sendable {
    public var id: UserID
    public var displayName: String
    /// How the professional is addressed ("Dra. Marina").
    public var salutation: String?
    public var email: String
    public var isFounder: Bool

    public init(id: UserID, displayName: String, salutation: String?, email: String, isFounder: Bool = false) {
        self.id = id
        self.displayName = displayName
        self.salutation = salutation
        self.email = email
        self.isFounder = isFounder
    }
}

/// A clinic the professional works in, with the permissions they hold there.
public struct ClinicMembership: Codable, Hashable, Sendable, Identifiable {
    public var organizationId: OrganizationID
    public var organizationName: String
    public var clinicId: ClinicID
    public var clinicName: String
    public var timeZone: String
    public var permissions: PermissionSet

    public var id: ClinicID { clinicId }

    public init(organizationId: OrganizationID, organizationName: String, clinicId: ClinicID, clinicName: String,
                timeZone: String = "America/Sao_Paulo", permissions: PermissionSet) {
        self.organizationId = organizationId
        self.organizationName = organizationName
        self.clinicId = clinicId
        self.clinicName = clinicName
        self.timeZone = timeZone
        self.permissions = permissions
    }
}

public struct PatientSummary: Codable, Hashable, Sendable, Identifiable {
    public var id: PatientID
    public var displayName: String
    /// The opaque reference used outside clinical screens (scan packages carry
    /// this, never a name).
    public var subjectRef: String
    public var consents: [ConsentRecord]

    public init(id: PatientID, displayName: String, subjectRef: String, consents: [ConsentRecord] = []) {
        self.id = id
        self.displayName = displayName
        self.subjectRef = subjectRef
        self.consents = consents
    }

    public func hasConsent(_ purpose: ConsentPurpose, at date: Date) -> Bool {
        consents.contains { $0.purpose == purpose && $0.isValid(at: date) }
    }
}

/// What a patient consented to. The server keeps an open registry of purposes (treatment, data
/// processing, messaging, Care follow-up…, and more as modules add them), so any purpose is kept
/// as received; the app acts on the three below.
public struct ConsentPurpose: RawRepresentable, Codable, Hashable, Sendable, CaseIterable, CustomStringConvertible {
    public let rawValue: String
    public init(rawValue: String) { self.rawValue = rawValue }
    public init(from decoder: any Decoder) throws { rawValue = try decoder.singleValueContainer().decode(String.self) }
    public func encode(to encoder: any Encoder) throws {
        var c = encoder.singleValueContainer()
        try c.encode(rawValue)
    }

    /// 3D capture of the face (TrueDepth or photos) for clinical planning.
    public static let faceCapture = ConsentPurpose(rawValue: "face_capture")
    /// Recording an explanation video that shows the patient's face.
    public static let explanationVideo = ConsentPurpose(rawValue: "explanation_video")
    /// Sending media to the patient through the clinic's channels.
    public static let mediaSharing = ConsentPurpose(rawValue: "media_sharing")

    /// The purposes the app records and shows at the chair.
    public static let allCases: [ConsentPurpose] = [.faceCapture, .explanationVideo, .mediaSharing]

    public var description: String { rawValue }
}

public struct ConsentRecord: Codable, Hashable, Sendable {
    public var purpose: ConsentPurpose
    public var grantedAt: Date
    public var revokedAt: Date?
    public var recordedBy: UserID?

    public init(purpose: ConsentPurpose, grantedAt: Date, revokedAt: Date? = nil, recordedBy: UserID? = nil) {
        self.purpose = purpose
        self.grantedAt = grantedAt
        self.revokedAt = revokedAt
        self.recordedBy = recordedBy
    }

    public func isValid(at date: Date) -> Bool {
        grantedAt <= date && (revokedAt.map { $0 > date } ?? true)
    }
}

/// A clinical session ("sessão 3") with its patient.
public struct SessionContext: Codable, Hashable, Sendable, Identifiable {
    public var id: SessionID
    public var number: Int
    public var patient: PatientSummary
    public var clinicId: ClinicID
    public var professionalName: String?
    public var startsAt: Date
    public var procedureSummary: String?

    public init(id: SessionID, number: Int, patient: PatientSummary, clinicId: ClinicID,
                professionalName: String?, startsAt: Date, procedureSummary: String?) {
        self.id = id
        self.number = number
        self.patient = patient
        self.clinicId = clinicId
        self.professionalName = professionalName
        self.startsAt = startsAt
        self.procedureSummary = procedureSummary
    }
}

// MARK: - Anatomy (contracts.md §6, §7)

public enum AnatomyLayerID: String, Codable, Sendable, CaseIterable {
    case skin
    case fat
    case smasLigaments = "smas_ligaments"
    case muscles
    case arteries
    case veins
    case nerves
    case bone
    case riskZones = "risk_zones"
    case plannedPoints = "planned_points"

    public var labelKey: String { "anatomy.layer.\(rawValue)" }
}

public enum FaceSourceID: String, Codable, Sendable, CaseIterable {
    case patientScan = "patient_scan"
    case patientPhotos = "patient_photos"
    case modelFemale = "model_female"
    case modelMale = "model_male"

    public var labelKey: String { "face.source.\(rawValue)" }
}

/// Installation state of a licensed layer pack (contracts.md: `not_installed`
/// is shown as "Em breve" and is never faked).
public enum LayerPackStatus: String, Codable, Sendable {
    case installed
    case notInstalled = "not_installed"
    case downloading
}

// MARK: - Stock

public struct StockLot: Codable, Hashable, Sendable, Identifiable {
    public var id: LotID
    public var code: String
    public var productId: ProductID
    public var productName: String
    public var productKind: ProductKind
    /// Remaining quantity in the product's stock unit.
    public var remaining: Quantity
    /// Number of sealed packages (vials, syringes) left.
    public var packages: Int
    public var location: String?
    public var expiresAt: Date

    public init(id: LotID, code: String, productId: ProductID, productName: String, productKind: ProductKind,
                remaining: Quantity, packages: Int, location: String?, expiresAt: Date) {
        self.id = id
        self.code = code
        self.productId = productId
        self.productName = productName
        self.productKind = productKind
        self.remaining = remaining
        self.packages = packages
        self.location = location
        self.expiresAt = expiresAt
    }

    public enum ExpiryState: String, Sendable {
        case valid, expiringSoon, expired
    }

    /// Expired at or after the expiry instant; "soon" within `soonDays` days.
    public func expiryState(at date: Date, soonDays: Int = 60) -> ExpiryState {
        if expiresAt <= date { return .expired }
        if expiresAt.timeIntervalSince(date) <= TimeInterval(soonDays) * 86_400 { return .expiringSoon }
        return .valid
    }
}

// MARK: - AI proposals (contracts.md §3)

public struct AIProposal: Codable, Hashable, Sendable, Identifiable {
    public enum Status: String, Codable, Sendable {
        case pending, confirmed, rejected, executed, failed, expired
    }

    public var id: ProposalID
    public var actionId: String
    public var input: JSONValue
    public var rationale: String
    /// Human-readable summary of what will happen if confirmed.
    public var summary: String
    /// Consequences the UI must show before confirmation (stock, messages, costs).
    public var effects: [String]
    public var cost: Money?
    public var status: Status
    public var createdAt: Date
    /// Why the confirmed action did not run (status `failed`): the server's error code.
    public var errorCode: String?

    public init(id: ProposalID, actionId: String, input: JSONValue, rationale: String, summary: String,
                effects: [String], cost: Money?, status: Status, createdAt: Date, errorCode: String? = nil) {
        self.id = id
        self.actionId = actionId
        self.input = input
        self.rationale = rationale
        self.summary = summary
        self.effects = effects
        self.cost = cost
        self.status = status
        self.createdAt = createdAt
        self.errorCode = errorCode
    }

    /// What to tell the person when the confirmed action did not run.
    public var failureText: String? {
        guard status == .failed else { return nil }
        if let errorCode {
            let key = "proposal.failed.\(errorCode)"
            let text = L10n.tr(key)
            if text != key { return text }
        }
        return L10n.tr("proposal.failed")
    }
}
