import Foundation

/// A permission id, as defined in the server's action registry. The server
/// always enforces; the app uses these only to hide what the user cannot do
/// (default deny: anything not granted is hidden).
public struct Permission: RawRepresentable, Hashable, Codable, Sendable, ExpressibleByStringLiteral {
    public let rawValue: String

    public init(rawValue: String) { self.rawValue = rawValue }
    public init(stringLiteral value: String) { self.rawValue = value }

    public init(from decoder: any Decoder) throws {
        rawValue = try decoder.singleValueContainer().decode(String.self)
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.singleValueContainer()
        try c.encode(rawValue)
    }

    // Capabilities used by the mobile app: the server's permission keys (packages/core permission
    // catalog), as `GET /me` lists them per clinic.
    public static let scanCapture: Permission = "face3d.scan.capture"
    public static let scanUpload: Permission = "files.scan_package.upload"
    public static let reconstructionCreate: Permission = "face3d.reconstruction.create"
    public static let reconstructionRead: Permission = "face3d.reconstruction.read"
    public static let consentRecord: Permission = "patients.consent.record"
    public static let mirrorUse: Permission = "face3d.ar_mirror.use"
    public static let mirrorRecord: Permission = "face3d.ar_mirror.record"
    public static let explanationVideoUpload: Permission = "files.explanation_video.upload"
    public static let mediaSendToPatient: Permission = "messaging.media.send"
    public static let plannedPointsRead: Permission = "face3d.map.read"
    public static let recordsDictate: Permission = "voice.dictation.use"
    public static let recordsCreate: Permission = "clinical.record.write"
    public static let emergencyUse: Permission = "emergency.assist.use"
    public static let incidentRead: Permission = "emergency.incident.read"
    public static let incidentRespond: Permission = "emergency.incident.respond"
    public static let stockRead: Permission = "stock.lot.read"
    public static let copilotUse: Permission = "copilot.conversation.use"
    public static let proposalsConfirm: Permission = "ai.proposal.read"
    public static let agendaRead: Permission = "clinical.session.read"
    public static let patientsRead: Permission = "patients.patient.read"
    public static let photosRead: Permission = "patients.photo.read"
}

/// The permissions granted in a clinic. Wildcards are never inferred on the
/// device: only exact ids the server sent count.
public struct PermissionSet: Codable, Hashable, Sendable {
    public private(set) var granted: Set<Permission>

    public init(_ granted: Set<Permission> = []) {
        self.granted = granted
    }

    public init(from decoder: any Decoder) throws {
        granted = try decoder.singleValueContainer().decode(Set<Permission>.self)
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.singleValueContainer()
        try c.encode(granted.map(\.rawValue).sorted())
    }

    public func allows(_ permission: Permission) -> Bool {
        granted.contains(permission)
    }

    public func allowsAll(_ permissions: [Permission]) -> Bool {
        permissions.allSatisfy(allows)
    }

    public static let none = PermissionSet()
}
