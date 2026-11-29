import Foundation

/// UUIDv7 (RFC 9562): 48-bit Unix milliseconds, version 7, 12 bits of
/// sub-millisecond counter for monotonic ordering, variant bits and 62 random bits.
/// IDs created on the device (timeline events, idempotency keys, drafts) use it
/// so they sort by creation time on the server, as every other ID does.
public struct UUIDv7Generator: Sendable {
    private struct State {
        var lastMillis: UInt64 = 0
        var counter: UInt16 = 0
    }

    private let clock: any AppClock
    private let state = LockIsolated(State())

    public init(clock: any AppClock = SystemClock()) {
        self.clock = clock
    }

    public func next() -> UUID {
        let millis = UInt64(max(0, clock.now().timeIntervalSince1970 * 1000))
        let (useMillis, counter): (UInt64, UInt16) = state.withLock { state in
            if millis > state.lastMillis {
                state.lastMillis = millis
                state.counter = UInt16.random(in: 0..<0x400)
            } else {
                // Same millisecond (or the wall clock went backwards): keep order
                // by incrementing the counter, rolling into the next millisecond.
                if state.counter >= 0x0FFF {
                    state.lastMillis += 1
                    state.counter = 0
                } else {
                    state.counter += 1
                }
            }
            return (state.lastMillis, state.counter)
        }
        return Self.make(millis: useMillis, counter: counter)
    }

    static func make(millis: UInt64, counter: UInt16) -> UUID {
        var bytes = [UInt8](repeating: 0, count: 16)
        bytes[0] = UInt8(truncatingIfNeeded: millis >> 40)
        bytes[1] = UInt8(truncatingIfNeeded: millis >> 32)
        bytes[2] = UInt8(truncatingIfNeeded: millis >> 24)
        bytes[3] = UInt8(truncatingIfNeeded: millis >> 16)
        bytes[4] = UInt8(truncatingIfNeeded: millis >> 8)
        bytes[5] = UInt8(truncatingIfNeeded: millis)
        bytes[6] = 0x70 | UInt8((counter >> 8) & 0x0F)
        bytes[7] = UInt8(truncatingIfNeeded: counter)
        var random = SystemRandomNumberGenerator()
        for i in 8..<16 { bytes[i] = UInt8.random(in: 0...255, using: &random) }
        bytes[8] = (bytes[8] & 0x3F) | 0x80
        return UUID(uuid: (bytes[0], bytes[1], bytes[2], bytes[3], bytes[4], bytes[5], bytes[6], bytes[7],
                           bytes[8], bytes[9], bytes[10], bytes[11], bytes[12], bytes[13], bytes[14], bytes[15]))
    }

    /// The millisecond timestamp encoded in a UUIDv7, or nil for other versions.
    public static func timestamp(of uuid: UUID) -> Date? {
        let b = uuid.uuid
        guard (b.6 >> 4) == 7 else { return nil }
        let ms = UInt64(b.0) << 40 | UInt64(b.1) << 32 | UInt64(b.2) << 24 | UInt64(b.3) << 16 | UInt64(b.4) << 8 | UInt64(b.5)
        return Date(timeIntervalSince1970: TimeInterval(ms) / 1000)
    }
}

/// A server identifier (a UUIDv7 string). The phantom `Tag` stops an ID of one
/// entity being passed where another is expected.
public struct EntityID<Tag>: RawRepresentable, Hashable, Codable, Sendable, CustomStringConvertible {
    public let rawValue: String

    public init(rawValue: String) {
        self.rawValue = rawValue
    }

    public init(_ uuid: UUID) {
        rawValue = uuid.uuidString.lowercased()
    }

    public init(from decoder: any Decoder) throws {
        rawValue = try decoder.singleValueContainer().decode(String.self)
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.singleValueContainer()
        try c.encode(rawValue)
    }

    public var description: String { rawValue }
}

public enum PatientTag {}
public enum SessionTag {}
public enum ClinicTag {}
public enum OrganizationTag {}
public enum UserTag {}
public enum ProductTag {}
public enum LotTag {}
public enum ProposalTag {}
public enum IncidentTag {}
public enum UploadTag {}
public enum PlannedPointTag {}
public enum ProtocolTag {}
public enum ContactTag {}
public enum AppointmentTag {}
public enum ConversationTag {}

public typealias PatientID = EntityID<PatientTag>
public typealias SessionID = EntityID<SessionTag>
public typealias ClinicID = EntityID<ClinicTag>
public typealias OrganizationID = EntityID<OrganizationTag>
public typealias UserID = EntityID<UserTag>
public typealias ProductID = EntityID<ProductTag>
public typealias LotID = EntityID<LotTag>
public typealias ProposalID = EntityID<ProposalTag>
public typealias IncidentID = EntityID<IncidentTag>
public typealias UploadID = EntityID<UploadTag>
public typealias PlannedPointID = EntityID<PlannedPointTag>
public typealias ProtocolID = EntityID<ProtocolTag>
public typealias ContactID = EntityID<ContactTag>
public typealias AppointmentID = EntityID<AppointmentTag>
public typealias ConversationID = EntityID<ConversationTag>
