import Foundation
import XCTest
import Core
import Networking

/// Native push and the realtime connection on the real stack: the APNs provider talks to the
/// local APNs double (HTTP/2, the real provider code), the device token uses the same
/// push-subscription model as Web Push, every notification carries the link of its exact screen,
/// and the realtime client comes back after the connection drops and catches up.
final class LiveUpdatesContractTests: XCTestCase {
    override func setUp() { continueAfterFailure = false }

    func testTheInstallationIsRegisteredAndTheTestPushOpensTheExactScreen() async throws {
        let device = try await Live.shared(Live.Seed.unitManager)
        let user = try await device.userId()
        let status = try await device.api.send(API.Notifications.APNsStatus())
        XCTAssertTrue(status.enabled, "the stack configures APNs (the double)")
        let topic = try Live.env("APNS_TOPICS").split(separator: ",").map(String.init).first ?? ""
        XCTAssertTrue(status.topics.contains(topic), "topics: \(status.topics)")

        let realtime = device.realtime()
        let mine = Collector(await realtime.subscribe(RealtimeChannel.user(user)))
        _ = await mine.next(timeout: 20) { $0.isResync }

        let token = Hex.random(bytes: 32)
        let registered = try await device.api.send(API.Notifications.RegisterAPNs(deviceToken: token, sandbox: true, bundleId: topic, label: "iPhone de teste"),
                                                   options: RequestOptions(idempotencyKey: "apns-\(token)"))
        XCTAssertEqual(registered.status, "active")
        XCTAssertTrue(registered.pushEnabled)
        // Registering again (a relaunch) keeps one device for this installation.
        let again = try await device.api.send(API.Notifications.RegisterAPNs(deviceToken: token, sandbox: true, bundleId: topic, label: "iPhone de teste"),
                                              options: RequestOptions(idempotencyKey: UUID().uuidString.lowercased()))
        XCTAssertEqual(again.id, registered.id)

        // The test notification: realtime first (the in-app badge), then APNs.
        let created = await mine.next(timeout: 30) { $0.eventType == "notification.created" }
        let link = try XCTUnwrap(created?.eventData?["link"]?.string, "the notification reached the person's channel")
        let delivered = try await eventually(timeout: 60) { try APNsDouble.deliveries().contains { $0.token == token } }
        XCTAssertTrue(delivered, "the APNs double never received the push")
        let delivery = try XCTUnwrap(try APNsDouble.deliveries().last { $0.token == token })
        XCTAssertEqual(delivery.topic, topic)
        XCTAssertEqual(delivery.pushType, "alert")
        XCTAssertEqual(delivery.payload["link"]?.string, link)
        XCTAssertNotNil(delivery.payload["aps"]?["alert"]?["title"]?.string)
        // The link opens the exact screen in the app.
        XCTAssertEqual(DeepLinkParser.parse(webLink: link), .notificationSettings)

        // The notification centre: listed, read one, read all.
        let page = try await device.api.send(API.Notifications.List())
        let item = try XCTUnwrap(page.items.first { $0.link == link && $0.isUnread })
        XCTAssertGreaterThan(page.unreadCount, 0)
        let afterOne = try await device.api.send(API.Notifications.MarkRead(notificationId: item.id), options: RequestOptions(idempotencyKey: "read-\(item.id)"))
        XCTAssertEqual(afterOne.unreadCount, page.unreadCount - 1)
        let unreadOnly = try await device.api.send(API.Notifications.List(unreadOnly: true))
        XCTAssertFalse(unreadOnly.items.contains { $0.id == item.id })
        let afterAll = try await device.api.send(API.Notifications.MarkAllRead(), options: RequestOptions(idempotencyKey: UUID().uuidString.lowercased()))
        XCTAssertEqual(afterAll.unreadCount, 0)
        let count = try await device.api.send(API.Notifications.UnreadCount())
        XCTAssertEqual(count.unreadCount, 0)
        await realtime.stop()
    }

    func testPagesOfNotificationsFollowTheCursor() async throws {
        let device = try await Live.shared(Live.Seed.owner)
        var seen = Set<String>()
        var cursor: String?
        var pages = 0
        repeat {
            let page = try await device.api.send(API.Notifications.List(cursor: cursor))
            for n in page.items { XCTAssertTrue(seen.insert(n.id).inserted, "notification \(n.id) repeated across pages") }
            cursor = page.nextCursor
            pages += 1
        } while cursor != nil && pages < 50
        XCTAssertLessThan(pages, 50)
    }

    func testRealtimeComesBackAfterTheConnectionDropsAndCatchesUp() async throws {
        let device = try await Live.shared(Live.Seed.owner)
        let m = try await device.membership
        let realtime = device.realtime()
        let channel = RealtimeChannel.clinic(m.organizationId, m.clinicId, topic: RealtimeChannel.Topic.emergency)
        let events = Collector(await realtime.subscribe(channel))
        let states = Collector(await realtime.stateUpdates())
        let first = await events.next(timeout: 20) { $0.isResync }
        XCTAssertNotNil(first)

        // The phone loses the network, then gets it back.
        await realtime.setOnline(false)
        await realtime.setOnline(true)
        let reconnected = await states.next(timeout: 30) { $0 == .connected }
        XCTAssertNotNil(reconnected)
        // After a reconnect the screen is told to read again (events may have been missed).
        let resynced = await events.next(timeout: 30) { $0.isResync }
        XCTAssertNotNil(resynced, "no resync after the reconnect")

        // Live again: an incident opened now is heard.
        let protocols = try await device.api.send(API.Emergency.Protocols(clinicId: m.clinicId))
        let p = try XCTUnwrap(protocols.first)
        let id = IncidentID(rawValue: UUIDv7Generator().next().uuidString.lowercased())
        _ = try await device.api.send(API.Emergency.OpenIncident(header: IncidentHeader(id: id, sessionId: nil, patientId: nil, protocolId: p.id,
                                                                                         protocolVersion: p.version, startedAt: Date(), context: nil)),
                                      options: RequestOptions(idempotencyKey: id.rawValue))
        let heard = await events.next(timeout: 30) { $0.eventType == "emergency.incident.opened" && $0.eventData?["incidentId"]?.string == id.rawValue }
        XCTAssertNotNil(heard)
        let end = IncidentEvent(id: UUIDv7Generator().next().uuidString.lowercased(), incidentId: id, kind: .ended, stepId: nil,
                                occurredAt: Date(), elapsedSeconds: 1, note: nil, recordedBy: nil)
        _ = try await device.api.send(API.Emergency.AppendEvents(incidentId: id, events: [end]), options: RequestOptions(idempotencyKey: end.id))
        await realtime.stop()
    }

    func testAChannelOutsideThePersonsScopeIsDenied() async throws {
        let device = try await Live.shared(Live.Seed.reception)
        let m = try await device.membership
        let realtime = device.realtime()
        // Another person's own channel is never served.
        let other = UserID(rawValue: UUID().uuidString.lowercased())
        let denied = Collector(await realtime.subscribe(RealtimeChannel.user(other)))
        let answer = await denied.next(timeout: 20) { if case .denied = $0 { return true } else { return false } }
        XCTAssertNotNil(answer, "a channel outside the person's scope was not denied")
        // A clinic of another organization neither.
        let foreign = RealtimeChannel.clinic(OrganizationID(rawValue: UUID().uuidString.lowercased()), m.clinicId, topic: RealtimeChannel.Topic.emergency)
        let alsoDenied = Collector(await realtime.subscribe(foreign))
        let second = await alsoDenied.next(timeout: 20) { if case .denied = $0 { return true } else { return false } }
        XCTAssertNotNil(second)
        await realtime.stop()
    }
}
