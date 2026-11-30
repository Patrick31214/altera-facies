import Foundation
#if canImport(os)
import os
#endif

/// Structured logging. Messages are fixed, non-personal strings; anything that
/// could identify a patient or a user goes in `metadata` marked `.private`, which
/// is redacted in system logs (health data is sensitive personal data under LGPD).
public struct AppLogger: Sendable {
    public enum Level: String, Sendable, Comparable, CaseIterable {
        case debug, info, notice, warning, error, fault

        private var rank: Int { Self.allCases.firstIndex(of: self)! }
        public static func < (l: Level, r: Level) -> Bool { l.rank < r.rank }
    }

    public enum Value: Sendable, Equatable, CustomStringConvertible {
        case `public`(String)
        case `private`(String)

        public var description: String {
            switch self {
            case .public(let s): return s
            case .private: return "<private>"
            }
        }
    }

    public struct Entry: Sendable, Equatable {
        public let level: Level
        public let category: String
        public let message: String
        public let metadata: [String: Value]
    }

    public let subsystem: String
    public let category: String
    private let sink: any LogSink

    public init(subsystem: String = Bundle.main.bundleIdentifier ?? "app", category: String, sink: any LogSink = SystemLogSink.shared) {
        self.subsystem = subsystem
        self.category = category
        self.sink = sink
    }

    public func log(_ level: Level, _ message: StaticString, _ metadata: [String: Value] = [:]) {
        sink.write(Entry(level: level, category: category, message: "\(message)", metadata: metadata), subsystem: subsystem)
    }

    public func debug(_ m: StaticString, _ md: [String: Value] = [:]) { log(.debug, m, md) }
    public func info(_ m: StaticString, _ md: [String: Value] = [:]) { log(.info, m, md) }
    public func notice(_ m: StaticString, _ md: [String: Value] = [:]) { log(.notice, m, md) }
    public func warning(_ m: StaticString, _ md: [String: Value] = [:]) { log(.warning, m, md) }
    public func error(_ m: StaticString, _ md: [String: Value] = [:]) { log(.error, m, md) }
    public func fault(_ m: StaticString, _ md: [String: Value] = [:]) { log(.fault, m, md) }
}

public protocol LogSink: Sendable {
    func write(_ entry: AppLogger.Entry, subsystem: String)
}

/// Writes to the unified logging system (Console.app, sysdiagnose). Private
/// values are passed with `privacy: .private` and never appear in plain text.
public final class SystemLogSink: LogSink, @unchecked Sendable {
    public static let shared = SystemLogSink()

    #if canImport(os)
    private let loggers = LockIsolated<[String: Logger]>([:])
    #endif

    public func write(_ entry: AppLogger.Entry, subsystem: String) {
        #if canImport(os)
        let key = "\(subsystem)|\(entry.category)"
        let logger = loggers.withLock { cache -> Logger in
            if let l = cache[key] { return l }
            let l = Logger(subsystem: subsystem, category: entry.category)
            cache[key] = l
            return l
        }
        let publicPart = entry.metadata
            .compactMap { k, v -> String? in if case .public(let s) = v { return "\(k)=\(s)" } else { return nil } }
            .sorted().joined(separator: " ")
        let privatePart = entry.metadata
            .compactMap { k, v -> String? in if case .private(let s) = v { return "\(k)=\(s)" } else { return nil } }
            .sorted().joined(separator: " ")
        let type: OSLogType
        switch entry.level {
        case .debug: type = .debug
        case .info: type = .info
        case .notice, .warning: type = .default
        case .error: type = .error
        case .fault: type = .fault
        }
        logger.log(level: type, "\(entry.message, privacy: .public) \(publicPart, privacy: .public) \(privatePart, privacy: .private)")
        #else
        // Linux (logic tests only): write public fields to stderr, never private ones.
        let fields = entry.metadata.map { "\($0.key)=\($0.value.description)" }.sorted().joined(separator: " ")
        FileHandle.standardError.write(Data("[\(entry.level.rawValue)] \(entry.category): \(entry.message) \(fields)\n".utf8))
        #endif
    }
}

/// Keeps entries in memory; used by tests to assert what was logged.
public final class MemoryLogSink: LogSink, @unchecked Sendable {
    private let storage = LockIsolated<[AppLogger.Entry]>([])

    public init() {}

    public func write(_ entry: AppLogger.Entry, subsystem: String) {
        storage.withLock { $0.append(entry) }
    }

    public var entries: [AppLogger.Entry] { storage.current }
}
