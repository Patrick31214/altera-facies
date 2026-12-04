import XCTest
@testable import Networking
import Core
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif

/// A scripted WebSocket server: every connection gets an inbox the test writes to.
final class FakeConnection: WebSocketConnection, @unchecked Sendable {
    let headers: [String: String]
    let sent = LockIsolated<[String]>([])
    private let inbox: AsyncThrowingStream<String, any Error>
    private let push: AsyncThrowingStream<String, any Error>.Continuation
    private let iterator: LockIsolated<AsyncThrowingStream<String, any Error>.AsyncIterator?>

    init(headers: [String: String]) {
        self.headers = headers
        (inbox, push) = AsyncThrowingStream<String, any Error>.makeStream()
        iterator = LockIsolated(nil)
        iterator.withLock { $0 = inbox.makeAsyncIterator() }
    }

    func server(_ json: String) { push.yield(json) }
    func drop() { push.finish(throwing: WebSocketError.closed(code: 1006)) }

    func send(_ text: String) async throws { sent.withLock { $0.append(text) } }

    func receive() async throws -> String {
        var it = iterator.withLock { $0 }!
        let next = try await it.next()
        iterator.withLock { $0 = it }
        guard let next else { throw WebSocketError.closed(code: 1000) }
        return next
    }

    func close() async { push.finish() }

    func subscriptions() -> [String] {
        sent.current.filter { $0.contains(#""type":"subscribe""#) }
    }
}

final class FakeConnector: WebSocketConnector, @unchecked Sendable {
    let connections = LockIsolated<[FakeConnection]>([])
    let urls = LockIsolated<[URL]>([])

    func connect(url: URL, headers: [String: String]) async throws -> any WebSocketConnection {
        let c = FakeConnection(headers: headers)
        urls.withLock { $0.append(url) }
        connections.withLock { $0.append(c) }
        return c
    }

    func waitFor(_ count: Int) async throws -> FakeConnection {
        for _ in 0..<500 {
            if connections.current.count >= count { return connections.current[count - 1] }
            try await Task.sleep(nanoseconds: 5_000_000)
        }
        struct NeverOpened: Error {}
        XCTFail("connection \(count) never opened")
        throw NeverOpened()
    }
}

func eventually(_ condition: @Sendable () -> Bool) async throws {
    for _ in 0..<500 {
        if condition() { return }
        try await Task.sleep(nanoseconds: 5_000_000)
    }
    XCTFail("condition never became true")
}

final class RealtimeClientTests: XCTestCase {
    let server = try! APIServer(baseURL: "https://api.example.com", allowsLoopbackHTTP: false)

    func makeClient(_ connector: FakeConnector, context: RotatingContext = RotatingContext()) -> RealtimeClient {
        RealtimeClient(server: server, context: context, connector: connector, sleeper: InstantSleeper(),
                       retry: RetryPolicy(baseDelay: 0.01, maxDelay: 0.01, maxAttempts: .max), pingInterval: 3600)
    }

    func testSubscribeReceiveAndResumeAfterADrop() async throws {
        let connector = FakeConnector()
        let realtime = makeClient(connector)
        let channel = RealtimeChannel.clinic(OrganizationID(rawValue: "org-1"), ClinicID(rawValue: "cli-1"), topic: RealtimeChannel.Topic.face3d)
        XCTAssertEqual(channel, "clinic:org-1:cli-1:face3d")
        let stream = await realtime.subscribe(channel)
        var messages = stream.makeAsyncIterator()

        let first = try await connector.waitFor(1)
        XCTAssertEqual(connector.urls.current.first?.absoluteString, "wss://api.example.com/v1/realtime")
        XCTAssertEqual(first.headers["Authorization"], "Bearer at_1")
        XCTAssertEqual(first.headers["X-Device-Id"], "device-1")
        XCTAssertEqual(first.headers["X-Client"], "ios/1.0.0 (1)")
        first.server(#"{"type":"ready","userId":"u1"}"#)
        try await eventually { first.subscriptions() == [#"{"type":"subscribe","channel":"clinic:org-1:cli-1:face3d"}"#] }
        first.server(#"{"type":"subscribed","channel":"clinic:org-1:cli-1:face3d"}"#)
        let resync = await messages.next()
        XCTAssertEqual(resync, .resync)
        first.server(#"{"type":"event","channel":"clinic:org-1:cli-1:face3d","event":{"type":"face3d.reconstruction.progress","data":{"progress":0.5}}}"#)
        let event = await messages.next()
        XCTAssertEqual(event, .event(type: "face3d.reconstruction.progress", data: .object(["progress": .number(0.5)])))
        // Events of other channels are not delivered here.
        first.server(#"{"type":"event","channel":"user:u1","event":{"type":"notification.created","data":{}}}"#)

        // The connection drops: the client reconnects, resubscribes and tells the screen to resync.
        first.drop()
        let second = try await connector.waitFor(2)
        second.server(#"{"type":"ready","userId":"u1"}"#)
        try await eventually { second.subscriptions().count == 1 }
        second.server(#"{"type":"subscribed","channel":"clinic:org-1:cli-1:face3d"}"#)
        let again = await messages.next()
        XCTAssertEqual(again, .resync)
        let state = await realtime.state
        XCTAssertEqual(state, .connected)
        await realtime.stop()
        let ended = await messages.next()
        XCTAssertNil(ended)
    }

    func testRevokedChannelIsReportedAsDenied() async throws {
        let connector = FakeConnector()
        let realtime = makeClient(connector)
        var messages = await realtime.subscribe("user:u1").makeAsyncIterator()
        let c = try await connector.waitFor(1)
        c.server(#"{"type":"ready","userId":"u1"}"#)
        c.server(#"{"type":"error","channel":"user:u1","reason":"forbidden"}"#)
        let denied = await messages.next()
        XCTAssertEqual(denied, .denied(reason: "forbidden"))
        await realtime.stop()
    }

    func testExpiredSessionRefreshesAndReconnectsWithTheNewToken() async throws {
        let connector = FakeConnector()
        let context = RotatingContext()
        let realtime = makeClient(connector, context: context)
        // Keep the stream alive: a dropped stream unsubscribes (and closes the connection).
        let stream = await realtime.subscribe("user:u1")
        let c = try await connector.waitFor(1)
        c.server(#"{"type":"ready","userId":"u1"}"#)
        c.server(#"{"type":"error","reason":"session_expired"}"#)
        let second = try await connector.waitFor(2)
        XCTAssertEqual(context.refreshes.current, 1)
        XCTAssertEqual(second.headers["Authorization"], "Bearer at_2")
        await realtime.stop()
        withExtendedLifetime(stream) {}
    }

    func testLastListenerLeavingUnsubscribesAndCloses() async throws {
        let connector = FakeConnector()
        let realtime = makeClient(connector)
        var task: Task<Void, Never>? = nil
        let stream = await realtime.subscribe("user:u1")
        task = Task { for await _ in stream {} }
        let c = try await connector.waitFor(1)
        c.server(#"{"type":"ready","userId":"u1"}"#)
        try await eventually { c.subscriptions().count == 1 }
        task?.cancel()
        try await eventually { c.sent.current.contains(#"{"type":"unsubscribe","channel":"user:u1"}"#) }
        let channels = await realtime.channels
        XCTAssertEqual(channels, [])
    }

    func testGoingOfflineClosesAndComingBackReconnects() async throws {
        let connector = FakeConnector()
        let realtime = makeClient(connector)
        var messages = await realtime.subscribe("user:u1").makeAsyncIterator()
        let c = try await connector.waitFor(1)
        c.server(#"{"type":"ready","userId":"u1"}"#)
        c.server(#"{"type":"subscribed","channel":"user:u1"}"#)
        _ = await messages.next()
        await realtime.setOnline(false)
        try await eventually { connector.connections.current.count == 1 }
        await realtime.setOnline(true)
        let second = try await connector.waitFor(2)
        second.server(#"{"type":"ready","userId":"u1"}"#)
        second.server(#"{"type":"subscribed","channel":"user:u1"}"#)
        let resync = await messages.next()
        XCTAssertEqual(resync, .resync)
        await realtime.stop()
    }

    func testChannelNamesAreEscapedInMessages() {
        XCTAssertEqual(RealtimeClient.message("subscribe", #"a"b\c"#), #"{"type":"subscribe","channel":"a\"b\\c"}"#)
    }
}
