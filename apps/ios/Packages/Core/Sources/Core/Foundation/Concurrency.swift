import Foundation

/// A value protected by a lock, usable from any isolation domain.
///
/// `Synchronization.Mutex` needs iOS 18; the app supports iOS 17, so this small
/// wrapper around `NSLock` gives the same guarantees on every platform we build for
/// (including Linux, where the logic tests run).
public final class LockIsolated<Value>: @unchecked Sendable {
    private var value: Value
    private let lock = NSLock()

    public init(_ value: Value) {
        self.value = value
    }

    /// Runs `body` with exclusive access to the value.
    @discardableResult
    public func withLock<T>(_ body: (inout Value) throws -> T) rethrows -> T {
        lock.lock()
        defer { lock.unlock() }
        return try body(&value)
    }

    /// A snapshot of the current value.
    public var current: Value {
        withLock { $0 }
    }

    public func set(_ newValue: Value) {
        withLock { $0 = newValue }
    }
}
