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

    // Capabilities used by the mobile app.
    public static let scanCapture: Permission = "scans.capture"
    public static let scanUpload: Permission = "scans.upload"
    public static let consentRecord: Permission = "consents.record"
    public static let mirrorUse: Permission = "ar_mirror.use"
    public static let mirrorRecord: Permission = "ar_mirror.record_video"
    public static let mediaSendToPatient: Permission = "patients.media.send"
    public static let plannedPointsRead: Permission = "treatment_plans.read"
    public static let recordsDictate: Permission = "records.dictate"
    public static let recordsCreate: Permission = "records.create"
    public static let emergencyUse: Permission = "emergency.use"
    public static let stockRead: Permission = "stock.read"
    public static let copilotUse: Permission = "copilot.use"
    public static let proposalsConfirm: Permission = "ai.proposals.confirm"
    public static let agendaRead: Permission = "agenda.read"
    public static let patientsRead: Permission = "patients.read"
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
