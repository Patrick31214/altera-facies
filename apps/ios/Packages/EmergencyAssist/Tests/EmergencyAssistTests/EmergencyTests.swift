import XCTest
@testable import EmergencyAssist
import Core
import Networking
import NetworkingMock

final class TimelineTests: XCTestCase {
    func header(_ clock: ManualClock) -> IncidentHeader {
        IncidentHeader(id: IncidentID(UUID()), sessionId: nil, patientId: nil, protocolId: ProtocolID(rawValue: "p"), protocolVersion: "1",
                       startedAt: clock.now(), context: nil)
    }

    func testEventsAreTimestampedAndOrdered() {
        let clock = ManualClock()
        let ids = UUIDv7Generator(clock: clock)
        var t = EmergencyTimeline(header: header(clock), clock: IncidentClock(startedAt: clock.now(), startMonotonic: clock.monotonicSeconds()))
        t.append(.started, user: nil, ids: ids, appClock: clock)
        clock.advance(by: 29)
        let stop = t.append(.stepCompleted, stepId: "stop", user: nil, ids: ids, appClock: clock)
        clock.advance(by: 163)
        t.append(.stepCompleted, stepId: "signs", user: nil, ids: ids, appClock: clock)
        XCTAssertEqual(stop.elapsedSeconds, 29)
        XCTAssertEqual(t.events.map(\.elapsedSeconds), [0, 29, 192])
        XCTAssertEqual(t.events.map(\.id), t.events.map(\.id).sorted(), "UUIDv7 ids sort by time")
        XCTAssertEqual(Formatting.elapsed(t.clock.elapsed(clock: clock)), "03:12")
    }

    func testReopenAndCompletion() {
        let clock = ManualClock()
        let ids = UUIDv7Generator(clock: clock)
        var t = EmergencyTimeline(header: header(clock), clock: IncidentClock(startedAt: clock.now(), startMonotonic: clock.monotonicSeconds()))
        t.append(.stepCompleted, stepId: "stop", user: nil, ids: ids, appClock: clock)
        XCTAssertNotNil(t.completion(of: "stop"))
        t.append(.stepReopened, stepId: "stop", user: nil, ids: ids, appClock: clock)
        XCTAssertNil(t.completion(of: "stop"))
        XCTAssertEqual(t.events.count, 2, "append-only: reopening adds an event")
        t.append(.callStarted, stepId: "referral", note: "Dr. Paulo Reis", user: nil, ids: ids, appClock: clock)
        XCTAssertNotNil(t.completion(of: "referral"))
    }

    func testElapsedIgnoresWallClockChanges() {
        let clock = ManualClock()
        let c = IncidentClock(startedAt: clock.now(), startMonotonic: clock.monotonicSeconds())
        clock.advance(by: 60)
        clock.setWallClock(clock.now().addingTimeInterval(-3600))
        XCTAssertEqual(c.elapsed(clock: clock), 60)
    }

    func testHyaluronidaseSummary() {
        let now = Date(timeIntervalSince1970: 1_796_000_000)
        func lot(_ code: String, packages: Int, days: Double, location: String?) -> StockLot {
            StockLot(id: LotID(rawValue: code), code: code, productId: ProductID(rawValue: "h"), productName: "Hialuronidase", productKind: .hyaluronidase,
                     remaining: Quantity(Double(packages), .vials), packages: packages, location: location, expiresAt: now.addingTimeInterval(days * 86_400))
        }
        let s = HyaluronidaseSummary.from([lot("A", packages: 2, days: 400, location: "Sala 1"), lot("B", packages: 1, days: 30, location: "Sala 2"),
                                           lot("C", packages: 3, days: -1, location: "Sala 1")], at: now)
        XCTAssertEqual(s.packages, 3, "expired lots never count")
        XCTAssertEqual(s.locations, ["Sala 1", "Sala 2"])
        XCTAssertTrue(s.expiringSoon)
        XCTAssertEqual(s.expiredLots, ["C"])
        XCTAssertEqual(s.nearestExpiry, now.addingTimeInterval(30 * 86_400))
    }
}

@MainActor
final class EmergencyModelTests: XCTestCase {
    final class Provider: RequestContextProvider, @unchecked Sendable {
        let ctx = LockIsolated(RequestContext(accessToken: nil, deviceId: "d", organizationId: nil, clinicId: nil, locale: "pt-BR", appVersion: "1"))
        func requestContext(refreshingIfNeeded: Bool) async throws -> RequestContext { ctx.current }
    }

    func make(store: MemoryDataStore = MemoryDataStore(), outboxStore: MemoryDataStore = MemoryDataStore(), clock: ManualClock = ManualClock(start: Date()),
              api existing: MockAPIClient? = nil) async throws -> (EmergencyModel, MockAPIClient) {
        let api = existing ?? MockAPIClient(configuration: .instant, clock: clock)
        if existing == nil {
            let p = Provider()
            api.attach(contextProvider: p)
            let ch = try await api.send(API.Auth.SignIn(email: "marina@aurora.dev", password: "Aurora#2026", deviceName: "t"), options: RequestOptions(idempotencyKey: UUID().uuidString))
            let r = try await api.send(API.Auth.VerifyTOTP(challengeId: ch.challengeId, code: TOTP.code(secretBase32: "JBSWY3DPEHPK3PXP", at: clock.now())!), options: RequestOptions(idempotencyKey: UUID().uuidString))
            p.ctx.withLock { $0.accessToken = r.tokens.accessToken; $0.organizationId = r.memberships[0].organizationId; $0.clinicId = r.memberships[0].clinicId }
        }
        let session = DevelopmentSeed.sessions(day: clock.now(), now: clock.now())[0]
        let ctx = EmergencyContext(session: session, clinicId: DevelopmentSeed.clinicId, userId: UserID(rawValue: "u"),
                                   permissions: DevelopmentSeed.allMobilePermissions, procedureContext: "lábio superior · AH 0,4 ml")
        return (EmergencyModel(context: ctx, api: api, store: store, outbox: Outbox(api: api, store: outboxStore, clock: clock), clock: clock), api)
    }

    func testOnlineIncidentIsRecordedAndSynced() async throws {
        let clock = ManualClock(start: Date())
        let (model, api) = try await make(clock: clock)
        await model.start()
        let proto = try XCTUnwrap(model.emergencyProtocol)
        XCTAssertEqual(proto.steps.count, 5)
        XCTAssertEqual(model.hyaluronidase.packages, 2)
        XCTAssertEqual(model.primaryContact?.name, "Dr. Paulo Reis")
        clock.advance(by: 29)
        model.toggle(proto.steps[0])
        clock.advance(by: 40)
        model.callStarted(model.primaryContact!, step: proto.steps[4])
        model.end()
        await model.sync()
        XCTAssertEqual(model.pendingSync, 0)
        let id = model.timeline!.header.id
        let server = await api.server.recordedIncidentEvents(id)
        XCTAssertEqual(server.map(\.kind), [.started, .stepCompleted, .callStarted, .ended])
        let header = await api.server.incident(id)
        XCTAssertEqual(header?.protocolVersion, "2026.2")
        XCTAssertEqual(header?.context, "lábio superior · AH 0,4 ml")
    }

    func testOfflineUsesCacheAndSyncsLater() async throws {
        let clock = ManualClock(start: Date())
        let store = MemoryDataStore(), outboxStore = MemoryDataStore()
        // First run online fills the cache.
        let (first, api) = try await make(store: store, outboxStore: outboxStore, clock: clock)
        await first.start()
        first.end()
        await first.sync()

        api.setOffline(true)
        let (second, _) = try await make(store: store, outboxStore: outboxStore, clock: clock, api: api)
        await second.start()
        XCTAssertNotNil(second.cachedAt, "reference data came from the offline cache")
        XCTAssertNotNil(second.emergencyProtocol)
        XCTAssertNotEqual(second.timeline?.header.id, first.timeline?.header.id, "a new incident after the previous ended")
        second.toggle(second.emergencyProtocol!.steps[0])
        await second.sync()
        XCTAssertGreaterThan(second.pendingSync, 0)

        api.setOffline(false)
        await second.sync()
        XCTAssertEqual(second.pendingSync, 0)
        let events = await api.server.recordedIncidentEvents(second.timeline!.header.id)
        XCTAssertEqual(events.map(\.kind), [.started, .stepCompleted])
    }

    func testRelaunchResumesTheActiveIncident() async throws {
        let clock = ManualClock(start: Date())
        let store = MemoryDataStore()
        let (first, api) = try await make(store: store, clock: clock)
        await first.start()
        first.toggle(first.emergencyProtocol!.steps[0])
        clock.advance(by: 120)
        let (second, _) = try await make(store: store, clock: clock, api: api)
        await second.start()
        XCTAssertEqual(second.timeline?.header.id, first.timeline?.header.id)
        XCTAssertTrue(second.isDone(second.emergencyProtocol!.steps[0]))
        XCTAssertEqual(second.elapsed, 120, accuracy: 0.001)
    }

    func testNoPermission() async throws {
        let clock = ManualClock(start: Date())
        let api = MockAPIClient(configuration: .instant, clock: clock)
        let model = EmergencyModel(context: EmergencyContext(session: nil, clinicId: DevelopmentSeed.clinicId, userId: nil, permissions: PermissionSet([.agendaRead]), procedureContext: nil),
                                   api: api, store: MemoryDataStore(), outbox: Outbox(api: api, store: MemoryDataStore()), clock: clock)
        await model.start()
        XCTAssertNil(model.timeline)
        XCTAssertEqual(model.errorMessage, L10n.tr("emergency.error.no_permission"))
    }
}
