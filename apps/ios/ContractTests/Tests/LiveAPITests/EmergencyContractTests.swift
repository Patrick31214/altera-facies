import Foundation
import XCTest
import Core
import Networking
import EmergencyAssist

/// Emergency Assist on the real API: the protocol, contacts and hyaluronidase stock are cached;
/// with the phone offline the incident is still recorded, in order, and replayed exactly once when
/// the connection is back; a colleague follows it live and takes it over.
final class EmergencyContractTests: XCTestCase {
    override func setUp() { continueAfterFailure = false }

    func testReferenceDataIsServedForTheClinic() async throws {
        let device = try await Live.shared(Live.Seed.owner)
        let m = try await device.membership
        let protocols = try await device.api.send(API.Emergency.Protocols(clinicId: m.clinicId))
        let first = try XCTUnwrap(protocols.first, "the clinic has an approved emergency protocol")
        XCTAssertFalse(first.steps.isEmpty)
        XCTAssertFalse(first.version.isEmpty)
        let contacts = try await device.api.send(API.Emergency.ReferralContacts(clinicId: m.clinicId))
        XCTAssertFalse(contacts.isEmpty, "the clinic has referral contacts")
        XCTAssertTrue(contacts.allSatisfy { !$0.phone.isEmpty })
    }

    @MainActor
    func testAnIncidentRecordedOfflineIsReplayedInOrderAndFollowedLiveByAColleague() async throws {
        // The colleague (unit manager) follows the clinic's emergency channel.
        let colleague = try await Live.shared(Live.Seed.unitManager)
        let cm = try await colleague.membership
        let colleagueRealtime = colleague.realtime()
        let channel = RealtimeChannel.clinic(cm.organizationId, cm.clinicId, topic: RealtimeChannel.Topic.emergency)
        let live = Collector(await colleagueRealtime.subscribe(channel))
        let ready = await live.next(timeout: 20) { $0.isResync }
        XCTAssertNotNil(ready, "the colleague's subscription to \(channel) did not start")

        // The professional's phone: its own installation, a transport that can lose the network.
        let transport = SwitchableTransport()
        let phone = try Live.Device(name: "iPhone da Dra. Marina (emergência)", http: transport, parts: transport)
        try await phone.signIn(Live.Seed.owner)
        let m = try await phone.membership
        let session = try await Live.session(phone, patient: "Juliana Prado")
        let store = MemoryDataStore()
        let outbox = Outbox(api: phone.api, store: store)
        let user = try await phone.userId()
        let context = EmergencyContext(session: session, clinicId: m.clinicId, userId: user, permissions: m.permissions,
                                       procedureContext: "Preenchimento de sulco nasogeniano")

        // Online once: the reference data is cached on the device (and this incident is closed).
        let warmUp = EmergencyModel(context: context, api: phone.api, store: store, outbox: outbox)
        await warmUp.start()
        XCTAssertNotNil(warmUp.emergencyProtocol, warmUp.errorMessage ?? "")
        XCTAssertGreaterThan(warmUp.hyaluronidase.packages, 0, "hyaluronidase in stock is shown")
        warmUp.end()
        await warmUp.sync()
        XCTAssertEqual(warmUp.pendingSync, 0)

        // The network is gone: the incident is opened and recorded on the device only.
        transport.offline.withLock { $0 = true }
        let model = EmergencyModel(context: context, api: phone.api, store: store, outbox: outbox)
        await model.start()
        let p = try XCTUnwrap(model.emergencyProtocol, "the cached protocol is used offline")
        XCTAssertNotNil(model.cachedAt, "the screen says the data is from the cache")
        let steps = Array(p.steps.prefix(2))
        for step in steps { model.toggle(step) }
        model.addNote("Palidez e dor intensa na região tratada.")
        await model.sync()
        XCTAssertGreaterThan(model.pendingSync, 0, "the incident waits on the device")
        let incidentId = try XCTUnwrap(model.timeline?.header.id)
        let recorded = try XCTUnwrap(model.timeline?.events)

        // Back online: the outbox replays in order, once.
        transport.offline.withLock { $0 = false }
        await model.sync()
        XCTAssertEqual(model.pendingSync, 0)
        await model.sync()

        let opened = await live.next(timeout: 30) { $0.eventType == "emergency.incident.opened" && $0.eventData?["incidentId"]?.string == incidentId.rawValue }
        XCTAssertNotNil(opened, "the colleague is told an incident started")
        let server = try await colleague.api.send(API.EmergencyLive.Incident(incidentId: incidentId))
        XCTAssertEqual(server.status, .open)
        let fromDevice = server.events.filter { e in recorded.contains { $0.id == e.id } }
        XCTAssertEqual(fromDevice.map(\.id), recorded.map(\.id), "every event arrived once, in the order it was recorded")
        XCTAssertEqual(fromDevice.map(\.kind), ["started", "step_completed", "step_completed", "note"])
        XCTAssertEqual(server.events.filter { $0.kind == "step_completed" }.compactMap(\.stepId), steps.map(\.id))

        // The colleague takes it over; the professional's side hears it live.
        let phoneRealtime = phone.realtime()
        let mine = Collector(await phoneRealtime.subscribe(channel))
        _ = await mine.next(timeout: 20) { $0.isResync }
        let ackId = UUID().uuidString.lowercased()
        let acknowledged = try await colleague.api.send(API.EmergencyLive.Acknowledge(incidentId: incidentId, eventId: ackId),
                                                        options: RequestOptions(idempotencyKey: "ack-\(incidentId.rawValue)"))
        XCTAssertNotNil(acknowledged.acknowledgedAt)
        XCTAssertNotNil(acknowledged.acknowledgedByName)
        let heard = await mine.next(timeout: 30) { $0.eventType == "emergency.incident.acknowledged" }
        XCTAssertNotNil(heard, "the professional sees that help is coming")

        model.end()
        await model.sync()
        let closed = try await eventually(timeout: 20) {
            try await colleague.api.send(API.EmergencyLive.Incident(incidentId: incidentId)).status == .closed
        }
        XCTAssertTrue(closed, "ending on the phone closes the incident")
        await colleagueRealtime.stop()
        await phoneRealtime.stop()
    }

    func testReceptionCannotTakeOverAnIncident() async throws {
        let owner = try await Live.shared(Live.Seed.owner)
        let m = try await owner.membership
        let protocols = try await owner.api.send(API.Emergency.Protocols(clinicId: m.clinicId))
        let p = try XCTUnwrap(protocols.first)
        let id = IncidentID(rawValue: UUIDv7Generator().next().uuidString.lowercased())
        let header = IncidentHeader(id: id, sessionId: nil, patientId: nil, protocolId: p.id, protocolVersion: p.version, startedAt: Date(), context: nil)
        _ = try await owner.api.send(API.Emergency.OpenIncident(header: header), options: RequestOptions(idempotencyKey: id.rawValue))
        let reception = try await Live.shared(Live.Seed.reception)
        try await XCTAssertAPIError(.permissionDenied) {
            try await reception.api.send(API.EmergencyLive.Acknowledge(incidentId: id, eventId: UUID().uuidString.lowercased()),
                                         options: RequestOptions(idempotencyKey: UUID().uuidString.lowercased()))
        }
        let end = IncidentEvent(id: UUIDv7Generator().next().uuidString.lowercased(), incidentId: id, kind: .ended, stepId: nil,
                                occurredAt: Date(), elapsedSeconds: 1, note: nil, recordedBy: nil)
        let accepted = try await owner.api.send(API.Emergency.AppendEvents(incidentId: id, events: [end]), options: RequestOptions(idempotencyKey: end.id))
        XCTAssertEqual(accepted.accepted, [end.id])
    }
}
