import Foundation
import Core
#if canImport(Network)
import Network
#endif

/// Reports whether the device can reach the network.
public protocol ConnectivityMonitoring: Sendable {
    var isOnline: Bool { get }
    /// Emits the current state, then every change.
    func updates() -> AsyncStream<Bool>
}

#if canImport(Network)
/// `NWPathMonitor`-backed connectivity.
public final class NetworkConnectivityMonitor: ConnectivityMonitoring, @unchecked Sendable {
    private let monitor = NWPathMonitor()
    private let queue = DispatchQueue(label: "connectivity")
    private let state = LockIsolated<(online: Bool, listeners: [UUID: AsyncStream<Bool>.Continuation])>((true, [:]))

    public init() {
        monitor.pathUpdateHandler = { [weak self] path in
            guard let self else { return }
            let online = path.status == .satisfied
            let listeners = self.state.withLock { s -> [AsyncStream<Bool>.Continuation] in
                let changed = s.online != online
                s.online = online
                return changed ? Array(s.listeners.values) : []
            }
            listeners.forEach { $0.yield(online) }
        }
        monitor.start(queue: queue)
    }

    deinit {
        monitor.cancel()
    }

    public var isOnline: Bool { state.current.online }

    public func updates() -> AsyncStream<Bool> {
        let id = UUID()
        let (stream, continuation) = AsyncStream<Bool>.makeStream(bufferingPolicy: .bufferingNewest(1))
        let current = state.withLock { s -> Bool in
            s.listeners[id] = continuation
            return s.online
        }
        continuation.yield(current)
        continuation.onTermination = { [weak self] _ in
            self?.state.withLock { $0.listeners[id] = nil }
        }
        return stream
    }
}
#endif

/// Connectivity driven by hand (tests, previews, UI tests).
public final class StaticConnectivity: ConnectivityMonitoring, @unchecked Sendable {
    private let state = LockIsolated<(online: Bool, listeners: [UUID: AsyncStream<Bool>.Continuation])>((true, [:]))

    public init(online: Bool = true) {
        state.withLock { $0.online = online }
    }

    public var isOnline: Bool { state.current.online }

    public func set(online: Bool) {
        let listeners = state.withLock { s -> [AsyncStream<Bool>.Continuation] in
            s.online = online
            return Array(s.listeners.values)
        }
        listeners.forEach { $0.yield(online) }
    }

    public func updates() -> AsyncStream<Bool> {
        let id = UUID()
        let (stream, continuation) = AsyncStream<Bool>.makeStream(bufferingPolicy: .bufferingNewest(1))
        let current = state.withLock { s -> Bool in
            s.listeners[id] = continuation
            return s.online
        }
        continuation.yield(current)
        continuation.onTermination = { [weak self] _ in
            self?.state.withLock { $0.listeners[id] = nil }
        }
        return stream
    }
}
