import Foundation
import Observation
import Core
import Networking

public struct EmergencyContext: Sendable {
    public var session: SessionContext?
    public var clinicId: ClinicID
    public var userId: UserID?
    public var permissions: PermissionSet
    /// "lábio superior · AH 0,4 ml" when known.
    public var procedureContext: String?

    public init(session: SessionContext?, clinicId: ClinicID, userId: UserID?, permissions: PermissionSet, procedureContext: String?) {
        self.session = session
        self.clinicId = clinicId
        self.userId = userId
        self.permissions = permissions
        self.procedureContext = procedureContext
    }
}

/// Emergency Assist (screen 9). Opening it starts the incident: the clock
/// runs, every step is timestamped, and the timeline is recorded automatically.
/// It works fully offline (cached protocol, stock and contacts; events queued)
/// and syncs when the network returns. It supports the professional's
/// decisions; it does not diagnose or prescribe.
@MainActor
@Observable
public final class EmergencyModel {
    public private(set) var emergencyProtocol: EmergencyProtocol?
    public private(set) var contacts: [ReferralContact] = []
    public private(set) var stock: [StockLot] = []
    /// When the protocol/stock/contacts came from the offline cache.
    public private(set) var cachedAt: Date?
    public private(set) var timeline: EmergencyTimeline?
    public private(set) var pendingSync = 0
    public var errorMessage: String?

    public let context: EmergencyContext
    private let api: any APIClient
    private let store: any DataStore
    private let outbox: Outbox
    private let clock: any AppClock
    private let ids: UUIDv7Generator
    private let uploads: UploadService?

    static let cacheKey = "emergency-cache.json"
    static func timelineKey(_ id: IncidentID) -> String { "incident-\(id.rawValue).json" }
    static let activeKey = "incident-active.json"

    struct Cache: Codable {
        var protocols: [EmergencyProtocol]
        var contacts: [ReferralContact]
        var stock: [StockLot]
        var savedAt: Date
    }

    public init(context: EmergencyContext, api: any APIClient, store: any DataStore, outbox: Outbox, uploads: UploadService? = nil,
                clock: any AppClock = SystemClock()) {
        self.uploads = uploads
        self.context = context
        self.api = api
        self.store = store
        self.outbox = outbox
        self.clock = clock
        self.ids = UUIDv7Generator(clock: clock)
    }

    public var canUse: Bool { context.permissions.allows(.emergencyUse) }
    public var canSeeStock: Bool { context.permissions.allows(.stockRead) }

    // MARK: Start

    /// Loads reference data (network first, cache as fallback) and opens or
    /// resumes the incident.
    public func start(resume incidentId: IncidentID? = nil) async {
        guard canUse else {
            errorMessage = L10n.tr("emergency.error.no_permission")
            return
        }
        resumeOrOpen(incidentId)
        await loadReferenceData()
        await sync()
    }

    private func resumeOrOpen(_ requested: IncidentID?) {
        if let requested, let saved = try? store.loadJSON(EmergencyTimeline.self, Self.timelineKey(requested)) {
            timeline = saved
            return
        }
        if let active = try? store.loadJSON(IncidentID.self, Self.activeKey),
           let saved = try? store.loadJSON(EmergencyTimeline.self, Self.timelineKey(active)), !saved.isEnded {
            timeline = saved
            return
        }
        // A new incident. The protocol id is filled once the protocol is known.
        let id = IncidentID(ids.next())
        let header = IncidentHeader(id: id, sessionId: context.session?.id, patientId: context.session?.patient.id,
                                    protocolId: ProtocolID(rawValue: "pending"), protocolVersion: "", startedAt: clock.now(),
                                    context: context.procedureContext)
        var t = EmergencyTimeline(header: header, clock: IncidentClock(startedAt: clock.now(), startMonotonic: clock.monotonicSeconds()))
        t.append(.started, user: context.userId, ids: ids, appClock: clock)
        timeline = t
        persist()
        try? store.saveJSON(id, Self.activeKey)
    }

    private func loadReferenceData() async {
        do {
            let protocols = try await api.send(API.Emergency.Protocols(clinicId: context.clinicId))
            let contacts = try await api.send(API.Emergency.ReferralContacts(clinicId: context.clinicId))
            let stock = canSeeStock ? try await api.send(API.Stock.Lots(clinicId: context.clinicId, kind: .hyaluronidase)).items : []
            apply(protocols: protocols, contacts: contacts, stock: stock)
            cachedAt = nil
            try? store.saveJSON(Cache(protocols: protocols, contacts: contacts, stock: stock, savedAt: clock.now()), Self.cacheKey)
        } catch {
            if let cache = try? store.loadJSON(Cache.self, Self.cacheKey) {
                apply(protocols: cache.protocols, contacts: cache.contacts, stock: cache.stock)
                cachedAt = cache.savedAt
            } else {
                errorMessage = L10n.tr("emergency.error.no_cache")
            }
        }
    }

    private func apply(protocols: [EmergencyProtocol], contacts: [ReferralContact], stock: [StockLot]) {
        emergencyProtocol = protocols.first
        self.contacts = contacts.sorted { $0.isPrimary && !$1.isPrimary }
        self.stock = stock
        if let p = protocols.first, var t = timeline, t.header.protocolId.rawValue == "pending" {
            t.header.protocolId = p.id
            t.header.protocolVersion = p.version
            timeline = t
            persist()
        }
        if let t = timeline, t.header.protocolId.rawValue != "pending" {
            enqueueOpenIfNeeded(t)
        }
    }

    private var openedKey: String { "incident-opened-\(timeline?.header.id.rawValue ?? "").json" }

    private func enqueueOpenIfNeeded(_ t: EmergencyTimeline) {
        guard (try? store.load(openedKey)) == nil else { return }
        try? store.save(Data("1".utf8), for: openedKey)
        enqueue(.openIncident(t.header))
        // Events recorded before the protocol was known go out now, in order.
        if !t.events.isEmpty { enqueue(.appendIncidentEvents(t.header.id, t.events)) }
    }

    /// Outbox writes are chained so they reach the queue in recording order.
    private var chain: Task<Void, Never>?

    private func enqueue(_ operation: OutboxOperation) {
        let previous = chain
        chain = Task { [outbox, weak self] in
            await previous?.value
            do {
                try await outbox.enqueue(operation)
            } catch {
                self?.errorMessage = L10n.tr("emergency.error.storage")
            }
            _ = try? await outbox.flush()
            let pending = await outbox.pendingCount
            self?.pendingSync = pending
        }
    }

    // MARK: Steps

    public var elapsed: TimeInterval {
        timeline?.clock.elapsed(clock: clock) ?? 0
    }

    public func isDone(_ step: EmergencyProtocol.Step) -> Bool {
        timeline?.completion(of: step.id) != nil
    }

    public func completionTime(_ step: EmergencyProtocol.Step) -> Date? {
        timeline?.completion(of: step.id)?.occurredAt
    }

    public func toggle(_ step: EmergencyProtocol.Step) {
        record(isDone(step) ? .stepReopened : .stepCompleted, stepId: step.id)
    }

    /// Calling the referral contact is recorded with its time.
    public func callStarted(_ contact: ReferralContact, step: EmergencyProtocol.Step?) {
        record(.callStarted, stepId: step?.id, note: contact.name)
    }

    public func photoAttached(mediaReference: String, step: EmergencyProtocol.Step) {
        record(.photoAttached, stepId: step.id, note: mediaReference)
    }

    /// Attaches a photo of the signs: queued for upload (works offline) and
    /// recorded on the timeline with its upload reference.
    public func attachPhoto(jpeg: Data, step: EmergencyProtocol.Step) async {
        guard let uploads, let patient = context.session?.patient.id else { return }
        let url = FileManager.default.temporaryDirectory.appendingPathComponent("incident-\(UUID().uuidString).jpg")
        do {
            try jpeg.write(to: url, options: .atomic)
            let job = try await uploads.enqueue(fileURL: url, kind: .incidentPhoto, patientId: patient, sessionId: context.session?.id,
                                                contentType: "image/jpeg",
                                                metadata: ["incidentId": timeline?.header.id.rawValue ?? "", "stepId": step.id])
            photoAttached(mediaReference: "upload:\(job.id.uuidString.lowercased())", step: step)
        } catch {
            try? FileManager.default.removeItem(at: url)
            errorMessage = L10n.tr("emergency.error.photo")
        }
    }

    public func addNote(_ text: String) {
        let t = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !t.isEmpty else { return }
        record(.note, note: t)
    }

    public func end() {
        record(.ended)
        try? store.remove(Self.activeKey)
    }

    private func record(_ kind: IncidentEvent.Kind, stepId: String? = nil, note: String? = nil) {
        guard var t = timeline, !t.isEnded else { return }
        let event = t.append(kind, stepId: stepId, note: note, user: context.userId, ids: ids, appClock: clock)
        timeline = t
        persist()
        if t.header.protocolId.rawValue != "pending" {
            enqueue(.appendIncidentEvents(t.header.id, [event]))
        }
    }

    private func persist() {
        guard let t = timeline else { return }
        do {
            try store.saveJSON(t, Self.timelineKey(t.header.id))
        } catch {
            errorMessage = L10n.tr("emergency.error.storage")
        }
    }

    // MARK: Sync

    /// Sends queued events (called on changes and when the network returns).
    public func sync() async {
        await chain?.value
        _ = try? await outbox.flush()
        pendingSync = await outbox.pendingCount
    }

    // MARK: Derived data

    public var hyaluronidase: HyaluronidaseSummary {
        HyaluronidaseSummary.from(stock, at: clock.now())
    }

    public var primaryContact: ReferralContact? { contacts.first }
}
