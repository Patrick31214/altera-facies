import Foundation
#if canImport(CryptoKit)
import CryptoKit
#endif

/// Small keyed blob storage for drafts, journals and caches kept on the device.
public protocol DataStore: Sendable {
    func load(_ key: String) throws -> Data?
    func save(_ data: Data, for key: String) throws
    /// Removes a local copy (only for data already synced or superseded; records
    /// themselves are never hard-deleted on the server).
    func remove(_ key: String) throws
    func keys() throws -> [String]
}

public enum DataStoreError: Error, Equatable {
    case invalidKey(String)
    case corrupted(String)
}

/// Files in a directory, one per key, written atomically. On iOS the files get
/// `completeUntilFirstUserAuthentication` protection so background uploads and
/// emergency logging keep working with the screen locked, while data stays
/// encrypted at rest until the device is first unlocked after boot.
public final class FileDataStore: DataStore, @unchecked Sendable {
    public let directory: URL
    private let lock = NSLock()

    public init(directory: URL) throws {
        self.directory = directory
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        #if os(iOS)
        try (directory as NSURL).setResourceValue(URLFileProtection.completeUntilFirstUserAuthentication, forKey: .fileProtectionKey)
        #endif
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        var dir = directory
        try? dir.setResourceValues(values)
    }

    /// A store under Application Support/<name>.
    public static func applicationSupport(_ name: String) throws -> FileDataStore {
        let base = try FileManager.default.url(for: .applicationSupportDirectory, in: .userDomainMask, appropriateFor: nil, create: true)
        return try FileDataStore(directory: base.appendingPathComponent(name, isDirectory: true))
    }

    private func url(for key: String) throws -> URL {
        guard !key.isEmpty, key.count <= 200,
              key.allSatisfy({ $0.isLetter || $0.isNumber || "-_.".contains($0) }),
              !key.hasPrefix(".") else {
            throw DataStoreError.invalidKey(key)
        }
        return directory.appendingPathComponent(key, isDirectory: false)
    }

    public func load(_ key: String) throws -> Data? {
        let url = try url(for: key)
        lock.lock(); defer { lock.unlock() }
        guard FileManager.default.fileExists(atPath: url.path) else { return nil }
        return try Data(contentsOf: url)
    }

    public func save(_ data: Data, for key: String) throws {
        let url = try url(for: key)
        lock.lock(); defer { lock.unlock() }
        #if os(iOS)
        try data.write(to: url, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
        #else
        try data.write(to: url, options: [.atomic])
        #endif
    }

    public func remove(_ key: String) throws {
        let url = try url(for: key)
        lock.lock(); defer { lock.unlock() }
        if FileManager.default.fileExists(atPath: url.path) {
            try FileManager.default.removeItem(at: url)
        }
    }

    public func keys() throws -> [String] {
        lock.lock(); defer { lock.unlock() }
        return try FileManager.default.contentsOfDirectory(atPath: directory.path).filter { !$0.hasPrefix(".") }.sorted()
    }
}

/// Supplies the device-bound key used to encrypt local health data. The Auth
/// package provides one backed by the Keychain.
public protocol SymmetricKeyProvider: Sendable {
    /// 32 random bytes, created once per installation.
    func dataEncryptionKey() throws -> Data
}

#if canImport(CryptoKit)
/// Field-level encryption on top of file protection: every blob is sealed with
/// AES-256-GCM using a Keychain-held key, so clinical drafts and emergency
/// timelines stay unreadable even in an unencrypted device backup.
public final class EncryptedDataStore: DataStore, @unchecked Sendable {
    private let base: any DataStore
    private let keyProvider: any SymmetricKeyProvider

    public init(base: any DataStore, keyProvider: any SymmetricKeyProvider) {
        self.base = base
        self.keyProvider = keyProvider
    }

    private func key() throws -> SymmetricKey {
        SymmetricKey(data: try keyProvider.dataEncryptionKey())
    }

    public func load(_ key: String) throws -> Data? {
        guard let sealed = try base.load(key) else { return nil }
        do {
            let box = try AES.GCM.SealedBox(combined: sealed)
            return try AES.GCM.open(box, using: try self.key(), authenticating: Data(key.utf8))
        } catch {
            throw DataStoreError.corrupted(key)
        }
    }

    public func save(_ data: Data, for key: String) throws {
        let box = try AES.GCM.seal(data, using: try self.key(), authenticating: Data(key.utf8))
        guard let combined = box.combined else { throw DataStoreError.corrupted(key) }
        try base.save(combined, for: key)
    }

    public func remove(_ key: String) throws { try base.remove(key) }
    public func keys() throws -> [String] { try base.keys() }
}
#endif

/// An in-memory store for previews and tests.
public final class MemoryDataStore: DataStore, @unchecked Sendable {
    private let storage = LockIsolated<[String: Data]>([:])

    public init() {}

    public func load(_ key: String) throws -> Data? { storage.current[key] }
    public func save(_ data: Data, for key: String) throws { storage.withLock { $0[key] = data } }
    public func remove(_ key: String) throws { storage.withLock { $0[key] = nil } }
    public func keys() throws -> [String] { storage.current.keys.sorted() }
}

public extension DataStore {
    func loadJSON<T: Decodable>(_ type: T.Type, _ key: String) throws -> T? {
        guard let data = try load(key) else { return nil }
        return try JSONCoding.makeDecoder().decode(type, from: data)
    }

    func saveJSON<T: Encodable>(_ value: T, _ key: String) throws {
        try save(JSONCoding.makeEncoder().encode(value), for: key)
    }
}
