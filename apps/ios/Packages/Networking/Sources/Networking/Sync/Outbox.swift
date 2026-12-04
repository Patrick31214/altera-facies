import Foundation
import Core

/// A mutation recorded while offline (or before the server answered), replayed
/// in order with its idempotency key so the server applies it exactly once.
public enum OutboxOperation: Codable, Sendable, Equatable {
    case openIncident(IncidentHeader)
    case appendIncidentEvents(IncidentID, [IncidentEvent])

    /// Items with the same group are delivered strictly in order.
    public var group: String {
        switch self {
        case .openIncident(let h): return "incident-\(h.id.rawValue)"
        case .appendIncidentEvents(let id, _): return "incident-\(id.rawValue)"
        }
    }
}

public struct OutboxItem: Codable, Sendable, Equatable, Identifiable {
    public enum State: String, Codable, Sendable { case pending, failed }

    /// UUIDv7: orders the queue and doubles as the idempotency key.
    public var id: String
    public var operation: OutboxOperation
    public var createdAt: Date
    public var attempts: Int
    public var state: State
    public var lastError: String?
}

/// Durable FIFO of offline mutations. Items leave the queue only once the server
/// acknowledged them; a permanent rejection is kept as `failed` and surfaced to
/// the user, never dropped silently.
public actor Outbox {
    private let api: any APIClient
    private let store: any DataStore
    private let clock: any AppClock
    private let ids: UUIDv7Generator
    private var items: [OutboxItem] = []
    private var loaded = false
    private var flushing = false
    private let log = AppLogger(category: "outbox")

    public static let storeKey = "outbox.json"

    public init(api: any APIClient, store: any DataStore, clock: any AppClock = SystemClock()) {
        self.api = api
        self.store = store
        self.clock = clock
        self.ids = UUIDv7Generator(clock: clock)
    }

    @discardableResult
    public func enqueue(_ operation: OutboxOperation) throws -> OutboxItem {
        try loadIfNeeded()
        let item = OutboxItem(id: ids.next().uuidString.lowercased(), operation: operation, createdAt: clock.now(),
                              attempts: 0, state: .pending, lastError: nil)
        items.append(item)
        try save()
        return item
    }

    public func pending() throws -> [OutboxItem] {
        try loadIfNeeded()
        return items
    }

    public var pendingCount: Int {
        (try? loadIfNeeded()).map { items.filter { $0.state == .pending }.count } ?? 0
    }

    public struct FlushResult: Sendable, Equatable {
        public var delivered: Int
        public var remaining: Int
        public var failed: Int
    }

    /// Delivers pending items in order. Stops at the first transient error (the
    /// next flush continues from there); a permanent error marks the item failed
    /// and blocks later items of the same group.
    @discardableResult
    public func flush() async throws -> FlushResult {
        try loadIfNeeded()
        guard !flushing else {
            return FlushResult(delivered: 0, remaining: items.count, failed: items.filter { $0.state == .failed }.count)
        }
        flushing = true
        defer { flushing = false }
        var delivered = 0
        var blockedGroups = Set(items.filter { $0.state == .failed }.map(\.operation.group))
        var index = 0
        while index < items.count {
            let item = items[index]
            if item.state == .failed || blockedGroups.contains(item.operation.group) {
                index += 1
                continue
            }
            do {
                try await deliver(item)
                items.remove(at: index)
                try save()
                delivered += 1
            } catch let error as APIError {
                items[index].attempts += 1
                items[index].lastError = error.message
                // Offline, busy, or the session ended (the person signs in again and the replay
                // continues from here): keep the item pending and stop, preserving the order.
                if error.isTransient || error.requiresSignIn || error.code == .cancelled {
                    try save()
                    break
                }
                items[index].state = .failed
                blockedGroups.insert(item.operation.group)
                try save()
                log.error("Outbox item rejected", ["op": .public(String(describing: item.operation.group)), "code": .public(error.code.rawValue)])
                index += 1
            }
        }
        return FlushResult(delivered: delivered, remaining: items.filter { $0.state == .pending }.count,
                           failed: items.filter { $0.state == .failed }.count)
    }

    /// Puts failed items back in the queue (after the user fixed the cause).
    public func retryFailed() throws {
        try loadIfNeeded()
        for i in items.indices where items[i].state == .failed {
            items[i].state = .pending
        }
        try save()
    }

    private func deliver(_ item: OutboxItem) async throws {
        let options = RequestOptions(idempotencyKey: item.id)
        switch item.operation {
        case .openIncident(let header):
            _ = try await api.send(API.Emergency.OpenIncident(header: header), options: options)
        case .appendIncidentEvents(let incident, let events):
            _ = try await api.send(API.Emergency.AppendEvents(incidentId: incident, events: events), options: options)
        }
    }

    private func loadIfNeeded() throws {
        guard !loaded else { return }
        items = try store.loadJSON([OutboxItem].self, Self.storeKey) ?? []
        loaded = true
    }

    private func save() throws {
        try store.saveJSON(items, Self.storeKey)
    }
}
