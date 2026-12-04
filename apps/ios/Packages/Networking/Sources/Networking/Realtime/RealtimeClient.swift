import Foundation
import Core

/// Realtime channels (the API's `/v1/realtime`): the person's own channel and a unit's topics.
public enum RealtimeChannel {
    public static func user(_ id: UserID) -> String { "user:\(id.rawValue)" }
    public static func clinic(_ org: OrganizationID, _ clinic: ClinicID, topic: String) -> String {
        "clinic:\(org.rawValue):\(clinic.rawValue):\(topic)"
    }

    /// Topics of a unit the app follows.
    public enum Topic {
        public static let face3d = "face3d"
        public static let emergency = "emergency"
        public static let agenda = "agenda"
        public static let stock = "stock"
    }
}

/// What a subscriber receives.
public enum RealtimeMessage: Sendable, Equatable {
    /// A server event on the channel (`type` such as `face3d.reconstruction.progress`).
    case event(type: String, data: JSONValue)
    /// The subscription is (re)established after a connection or reconnection. Events sent
    /// while disconnected are not replayed: reload the state over REST, then follow events.
    case resync
    /// Access to the channel was refused or withdrawn (permissions changed).
    case denied(reason: String)
}

public enum RealtimeConnectionState: Sendable, Equatable {
    case idle, connecting, connected, waiting(retryInSeconds: Double)
}

/// The realtime connection: authenticated with the session's bearer token and this
/// installation's id, it subscribes to the channels screens ask for, answers with events, and
/// reconnects with backoff (resubscribing every channel and telling subscribers to resync).
public actor RealtimeClient {
    private let url: URL
    private let context: any RequestContextProvider
    private let connector: any WebSocketConnector
    private let sleeper: any Sleeper
    private let retry: RetryPolicy
    private let pingInterval: Double
    private let log = AppLogger(category: "realtime")

    private var listeners: [String: [UUID: AsyncStream<RealtimeMessage>.Continuation]] = [:]
    private var stateListeners: [UUID: AsyncStream<RealtimeConnectionState>.Continuation] = [:]
    private var connection: (any WebSocketConnection)?
    private var loop: Task<Void, Never>?
    private var online = true
    private var generation = 0
    public private(set) var state: RealtimeConnectionState = .idle

    public init(server: APIServer, context: any RequestContextProvider, connector: any WebSocketConnector = defaultWebSocketConnector(),
                sleeper: any Sleeper = TaskSleeper(), retry: RetryPolicy = RetryPolicy(baseDelay: 1, maxDelay: 30, maxAttempts: .max),
                pingInterval: Double = 25) {
        self.url = server.realtimeURL
        self.context = context
        self.connector = connector
        self.sleeper = sleeper
        self.retry = retry
        self.pingInterval = pingInterval
    }

    // MARK: Public API

    /// Follows a channel. The stream starts with `.resync` once subscribed; finishing the
    /// stream (leaving the screen) unsubscribes when no one else follows the channel.
    public func subscribe(_ channel: String) -> AsyncStream<RealtimeMessage> {
        let id = UUID()
        let (stream, continuation) = AsyncStream<RealtimeMessage>.makeStream(bufferingPolicy: .bufferingNewest(256))
        let isNew = listeners[channel]?.isEmpty ?? true
        listeners[channel, default: [:]][id] = continuation
        continuation.onTermination = { [weak self] _ in Task { await self?.removeListener(channel: channel, id: id) } }
        if isNew, let connection, state == .connected {
            Task { try? await connection.send(Self.message("subscribe", channel)) }
        }
        startIfNeeded()
        return stream
    }

    public func stateUpdates() -> AsyncStream<RealtimeConnectionState> {
        let id = UUID()
        let (stream, continuation) = AsyncStream<RealtimeConnectionState>.makeStream(bufferingPolicy: .bufferingNewest(1))
        stateListeners[id] = continuation
        continuation.yield(state)
        continuation.onTermination = { [weak self] _ in Task { await self?.removeStateListener(id) } }
        return stream
    }

    /// Connectivity changes: offline closes the socket; online reconnects at once.
    public func setOnline(_ isOnline: Bool) {
        let wasOffline = !online
        online = isOnline
        if !isOnline {
            Task { await self.connection?.close() }
        } else if wasOffline {
            restart()
        }
    }

    /// Reconnects now (after sign-in, a clinic change or a refreshed token).
    public func restart() {
        loop?.cancel()
        loop = nil
        let old = connection
        connection = nil
        Task { await old?.close() }
        startIfNeeded()
    }

    /// Closes everything (sign-out).
    public func stop() async {
        loop?.cancel()
        loop = nil
        await connection?.close()
        connection = nil
        for channel in listeners.values { channel.values.forEach { $0.finish() } }
        listeners = [:]
        set(.idle)
    }

    public var channels: [String] { listeners.filter { !$0.value.isEmpty }.map(\.key).sorted() }

    // MARK: Connection loop

    private func startIfNeeded() {
        guard loop == nil, !listeners.isEmpty else { return }
        generation += 1
        let g = generation
        loop = Task { [weak self] in
            await self?.run()
            await self?.ended(g)
        }
    }

    private func ended(_ g: Int) {
        if g == generation { loop = nil }
    }

    private func run() async {
        var attempt = 0
        while !Task.isCancelled, !listeners.isEmpty {
            guard online else {
                set(.idle)
                return
            }
            set(.connecting)
            do {
                let ctx = try await context.requestContext(refreshingIfNeeded: true)
                guard let token = ctx.accessToken else { set(.idle); return }
                let conn = try await connector.connect(url: url, headers: [
                    "Authorization": "Bearer \(token)",
                    "X-Device-Id": ctx.deviceId,
                    "X-Client": "ios/\(ctx.appVersion)",
                    "Accept-Language": ctx.locale,
                ])
                connection = conn
                let pinger = Task { [pingInterval] in
                    var n = 0
                    while !Task.isCancelled {
                        try? await Task.sleep(nanoseconds: UInt64(pingInterval * 1_000_000_000))
                        n += 1
                        try? await conn.send("{\"type\":\"ping\",\"id\":\"\(n)\"}")
                    }
                }
                defer { pinger.cancel() }
                try await read(conn, token: token, onReady: { attempt = 0 })
            } catch is CancellationError {
                return
            } catch let error as APIError where error.requiresSignIn {
                log.notice("Realtime stopped: the session ended")
                set(.idle)
                return
            } catch {
                log.info("Realtime disconnected", ["error": .public(String(describing: error))])
            }
            connection = nil
            if Task.isCancelled { return }
            attempt += 1
            let delay = retry.delay(forAttempt: attempt)
            set(.waiting(retryInSeconds: delay))
            do { try await sleeper.sleep(seconds: delay) } catch { return }
        }
        set(.idle)
    }

    private func read(_ conn: any WebSocketConnection, token: String, onReady: () -> Void) async throws {
        while !Task.isCancelled {
            let text = try await conn.receive()
            guard let data = text.data(using: .utf8), let msg = try? JSONDecoder().decode(ServerMessage.self, from: data) else { continue }
            switch msg.type {
            case "ready":
                onReady()
                set(.connected)
                for channel in channels { try await conn.send(Self.message("subscribe", channel)) }
            case "subscribed":
                if let c = msg.channel { deliver(c, .resync) }
            case "event":
                if let c = msg.channel, let e = msg.event { deliver(c, .event(type: e.type, data: e.data ?? .null)) }
            case "revoked":
                if let c = msg.channel { deliver(c, .denied(reason: "revoked")) }
            case "error":
                if let c = msg.channel {
                    deliver(c, .denied(reason: msg.reason ?? "error"))
                } else if msg.reason == "session_expired" || msg.reason == "unauthenticated" {
                    // The token expired or was revoked: refresh (or end the session), then reconnect.
                    _ = try await context.refreshAfterRejection(of: token)
                    throw WebSocketError.closed(code: 4401)
                }
            default:
                continue
            }
        }
        throw CancellationError()
    }

    // MARK: Helpers

    private struct ServerMessage: Decodable {
        struct Event: Decodable {
            var type: String
            var data: JSONValue?
        }
        var type: String
        var channel: String?
        var event: Event?
        var reason: String?
    }

    static func message(_ type: String, _ channel: String) -> String {
        let escaped = channel.replacingOccurrences(of: "\\", with: "\\\\").replacingOccurrences(of: "\"", with: "\\\"")
        return "{\"type\":\"\(type)\",\"channel\":\"\(escaped)\"}"
    }

    private func deliver(_ channel: String, _ message: RealtimeMessage) {
        listeners[channel]?.values.forEach { $0.yield(message) }
    }

    private func set(_ s: RealtimeConnectionState) {
        guard state != s else { return }
        state = s
        stateListeners.values.forEach { $0.yield(s) }
    }

    private func removeListener(channel: String, id: UUID) {
        listeners[channel]?[id] = nil
        if listeners[channel]?.isEmpty == true {
            listeners[channel] = nil
            if let connection, state == .connected {
                Task { try? await connection.send(Self.message("unsubscribe", channel)) }
            }
        }
        if listeners.isEmpty {
            loop?.cancel()
            loop = nil
            let old = connection
            connection = nil
            Task { await old?.close() }
            set(.idle)
        }
    }

    private func removeStateListener(_ id: UUID) { stateListeners[id] = nil }
}
