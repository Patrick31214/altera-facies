import Foundation
import Observation
import Core
import Networking

/// An incident that is not on this device (opened from a push or a link about someone
/// else's incident): shown as the server has it, refreshed live, and taken over by a
/// permitted person. Opening it never starts a new incident.
@MainActor
@Observable
public final class RemoteIncidentModel {
    public private(set) var incident: RemoteIncident?
    public private(set) var isLoading = false
    public private(set) var isAcknowledging = false
    public var errorMessage: String?

    public let incidentId: IncidentID
    private let api: any APIClient
    private let permissions: PermissionSet
    private let ids: UUIDv7Generator

    public init(incidentId: IncidentID, api: any APIClient, permissions: PermissionSet, clock: any AppClock = SystemClock()) {
        self.incidentId = incidentId
        self.api = api
        self.permissions = permissions
        ids = UUIDv7Generator(clock: clock)
    }

    public var canRead: Bool { permissions.allows(.incidentRead) || permissions.allows(.incidentRespond) || permissions.allows(.emergencyUse) }
    public var canAcknowledge: Bool {
        guard let incident, permissions.allows(.incidentRespond) else { return false }
        return incident.status == .open && incident.acknowledgedAt == nil
    }

    /// Loads the incident (again after every realtime update or reconnection).
    public func load() async {
        guard canRead else {
            errorMessage = L10n.tr("emergency.error.no_permission")
            return
        }
        isLoading = true
        defer { isLoading = false }
        do {
            incident = try await api.send(API.EmergencyLive.Incident(incidentId: incidentId))
            errorMessage = nil
        } catch let error as APIError {
            errorMessage = error.code == .offline ? L10n.tr("error.offline") : error.message
        } catch {
            errorMessage = L10n.tr("error.generic")
        }
    }

    /// Follows the unit's emergency events; each one about this incident reloads it.
    public func follow(_ events: AsyncStream<RealtimeMessage>) async {
        for await message in events {
            switch message {
            case .resync:
                await load()
            case .event(_, let data):
                if data["incidentId"]?.stringValue == incidentId.rawValue { await load() }
            case .denied:
                return
            }
        }
    }

    /// A named person takes the incident over: the escalation stops.
    public func acknowledge() async {
        guard canAcknowledge, !isAcknowledging else { return }
        isAcknowledging = true
        defer { isAcknowledging = false }
        do {
            incident = try await api.send(API.EmergencyLive.Acknowledge(incidentId: incidentId, eventId: ids.next().uuidString.lowercased()),
                                          options: RequestOptions(idempotencyKey: "acknowledge-\(incidentId.rawValue)"))
        } catch let error as APIError {
            errorMessage = error.message
        } catch {
            errorMessage = L10n.tr("error.generic")
        }
    }

    /// What an event says, in the person's language.
    public func describe(_ event: RemoteIncident.Event) -> String {
        let step = event.stepId.flatMap { id in incident?.protocol.steps.first { $0.id == id }?.title }
        let key = "emergency.remote.event.\(event.kind)"
        let text = L10n.tr(key, ["step": step ?? ""])
        return text == key ? event.kind : text
    }

    /// Whether this device holds the incident's own timeline (then the full Emergency Assist opens).
    public static func isOnThisDevice(_ id: IncidentID, store: any DataStore) -> Bool {
        (try? store.loadJSON(EmergencyTimeline.self, EmergencyModel.timelineKey(id))) != nil
    }
}
