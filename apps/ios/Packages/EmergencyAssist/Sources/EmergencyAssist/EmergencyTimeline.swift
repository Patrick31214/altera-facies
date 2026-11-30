import Foundation
import Core
import Networking

/// Elapsed time that survives clock changes: the monotonic clock while the
/// device has not rebooted, the wall clock otherwise.
public struct IncidentClock: Codable, Sendable, Equatable {
    public var startedAt: Date
    public var startMonotonic: TimeInterval

    public func elapsed(clock: any AppClock) -> TimeInterval {
        let mono = clock.monotonicSeconds()
        if mono >= startMonotonic { return mono - startMonotonic }
        // The device rebooted (monotonic origin reset): use the wall clock.
        return max(0, clock.now().timeIntervalSince(startedAt))
    }
}

/// The incident record kept on the device: header plus an append-only event
/// list. Every change is written to the encrypted store immediately, so the
/// record survives a crash, a dead battery or no network.
public struct EmergencyTimeline: Codable, Sendable, Equatable {
    public var header: IncidentHeader
    public var clock: IncidentClock
    public private(set) var events: [IncidentEvent]

    public init(header: IncidentHeader, clock: IncidentClock) {
        self.header = header
        self.clock = clock
        self.events = []
    }

    @discardableResult
    public mutating func append(_ kind: IncidentEvent.Kind, stepId: String? = nil, note: String? = nil, user: UserID?,
                                ids: UUIDv7Generator, appClock: any AppClock) -> IncidentEvent {
        let event = IncidentEvent(id: ids.next().uuidString.lowercased(), incidentId: header.id, kind: kind, stepId: stepId,
                                  occurredAt: appClock.now(), elapsedSeconds: (clock.elapsed(clock: appClock) * 10).rounded() / 10,
                                  note: note, recordedBy: user)
        events.append(event)
        return event
    }

    /// The latest completion event of each step (nil if open).
    public func completion(of stepId: String) -> IncidentEvent? {
        var state: IncidentEvent?
        for e in events where e.stepId == stepId {
            switch e.kind {
            case .stepCompleted, .callStarted: state = e
            case .stepReopened: state = nil
            default: break
            }
        }
        return state
    }

    public func photos(for stepId: String) -> [IncidentEvent] {
        events.filter { $0.stepId == stepId && $0.kind == .photoAttached }
    }

    public var isEnded: Bool { events.contains { $0.kind == .ended } }
}

/// Hyaluronidase availability for the stock step.
public struct HyaluronidaseSummary: Sendable, Equatable {
    public var packages: Int
    public var locations: [String]
    /// The earliest expiry among usable lots.
    public var nearestExpiry: Date?
    public var expiringSoon: Bool
    /// Lots present but expired (never counted).
    public var expiredLots: [String]

    public static func from(_ lots: [StockLot], at date: Date) -> HyaluronidaseSummary {
        let hy = lots.filter { $0.productKind == .hyaluronidase && $0.packages > 0 }
        let usable = hy.filter { $0.expiryState(at: date) != .expired }
        var seen = Set<String>()
        let locations = usable.compactMap(\.location).filter { seen.insert($0).inserted }
        let nearest = usable.map(\.expiresAt).min()
        return HyaluronidaseSummary(packages: usable.reduce(0) { $0 + $1.packages }, locations: locations, nearestExpiry: nearest,
                                    expiringSoon: usable.contains { $0.expiryState(at: date) == .expiringSoon },
                                    expiredLots: hy.filter { $0.expiryState(at: date) == .expired }.map(\.code))
    }
}
