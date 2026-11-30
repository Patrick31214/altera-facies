import Foundation

/// The source of time for every feature, injectable so tests are deterministic.
public protocol AppClock: Sendable {
    /// Wall-clock time (UTC). Used for records and API timestamps.
    func now() -> Date
    /// Monotonic seconds since an arbitrary origin. Used for elapsed-time
    /// counters, which must never jump when the user or the network changes
    /// the device clock.
    func monotonicSeconds() -> TimeInterval
}

public struct SystemClock: AppClock {
    public init() {}

    public func now() -> Date { Date() }

    public func monotonicSeconds() -> TimeInterval {
        ProcessInfo.processInfo.systemUptime
    }
}

/// A clock driven by hand, for tests and previews.
public final class ManualClock: AppClock, @unchecked Sendable {
    private let state: LockIsolated<(date: Date, mono: TimeInterval)>

    public init(start: Date = Date(timeIntervalSince1970: 1_796_000_000), monotonic: TimeInterval = 1_000) {
        state = LockIsolated((start, monotonic))
    }

    public func now() -> Date { state.current.date }
    public func monotonicSeconds() -> TimeInterval { state.current.mono }

    public func advance(by seconds: TimeInterval) {
        state.withLock {
            $0.date = $0.date.addingTimeInterval(seconds)
            $0.mono += seconds
        }
    }

    /// Changes only the wall clock, as when the user edits the device time.
    public func setWallClock(_ date: Date) {
        state.withLock { $0.date = date }
    }
}
