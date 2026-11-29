import Foundation
import Core
#if canImport(Security)
import Security
#endif

/// Secret storage. On iOS this is the Keychain, with items readable only on this
/// device (never in backups or iCloud Keychain) after its first unlock, so
/// background uploads can still authenticate.
public protocol SecretStore: Sendable {
    func data(for key: String) throws -> Data?
    func set(_ data: Data, for key: String) throws
    /// Secrets are truly deleted (law 3's only exception).
    func remove(_ key: String) throws
}

public enum SecretStoreError: Error, Equatable {
    case unexpectedStatus(Int32)
}

#if canImport(Security)
public struct KeychainStore: SecretStore {
    public let service: String
    public let accessGroup: String?

    public init(service: String, accessGroup: String? = nil) {
        self.service = service
        self.accessGroup = accessGroup
    }

    private func baseQuery(_ key: String) -> [String: Any] {
        var q: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: key,
            kSecUseDataProtectionKeychain as String: true,
        ]
        if let accessGroup { q[kSecAttrAccessGroup as String] = accessGroup }
        return q
    }

    public func data(for key: String) throws -> Data? {
        var q = baseQuery(key)
        q[kSecReturnData as String] = true
        q[kSecMatchLimit as String] = kSecMatchLimitOne
        var out: CFTypeRef?
        let status = SecItemCopyMatching(q as CFDictionary, &out)
        if status == errSecItemNotFound { return nil }
        guard status == errSecSuccess else { throw SecretStoreError.unexpectedStatus(status) }
        return out as? Data
    }

    public func set(_ data: Data, for key: String) throws {
        let attrs: [String: Any] = [
            kSecValueData as String: data,
            kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly,
        ]
        let status = SecItemUpdate(baseQuery(key) as CFDictionary, attrs as CFDictionary)
        if status == errSecItemNotFound {
            var add = baseQuery(key)
            add.merge(attrs) { $1 }
            let addStatus = SecItemAdd(add as CFDictionary, nil)
            guard addStatus == errSecSuccess else { throw SecretStoreError.unexpectedStatus(addStatus) }
        } else if status != errSecSuccess {
            throw SecretStoreError.unexpectedStatus(status)
        }
    }

    public func remove(_ key: String) throws {
        let status = SecItemDelete(baseQuery(key) as CFDictionary)
        guard status == errSecSuccess || status == errSecItemNotFound else { throw SecretStoreError.unexpectedStatus(status) }
    }
}
#endif

/// In-memory secrets for tests and UI tests.
public final class InMemorySecretStore: SecretStore, @unchecked Sendable {
    private let storage = LockIsolated<[String: Data]>([:])
    public init() {}
    public func data(for key: String) throws -> Data? { storage.current[key] }
    public func set(_ data: Data, for key: String) throws { storage.withLock { $0[key] = data } }
    public func remove(_ key: String) throws { storage.withLock { $0[key] = nil } }
}

/// The per-installation device id sent as `X-Device-Id` (contracts.md §3).
/// Created once and kept in the Keychain; refresh tokens are bound to it.
public enum DeviceIdentity {
    public static let key = "device-id"

    public static func deviceId(in store: any SecretStore) throws -> String {
        if let data = try store.data(for: key), let id = String(data: data, encoding: .utf8), UUID(uuidString: id) != nil {
            return id
        }
        let id = UUID().uuidString.lowercased()
        try store.set(Data(id.utf8), for: key)
        return id
    }
}

/// The key that encrypts local clinical data (drafts, emergency timelines).
public struct KeychainDataKeyProvider: SymmetricKeyProvider {
    public static let key = "data-encryption-key"
    private let store: any SecretStore

    public init(store: any SecretStore) {
        self.store = store
    }

    public func dataEncryptionKey() throws -> Data {
        if let existing = try store.data(for: Self.key), existing.count == 32 { return existing }
        var generator = SystemRandomNumberGenerator()
        let key = Data((0..<32).map { _ in UInt8.random(in: 0...255, using: &generator) })
        try store.set(key, for: Self.key)
        return key
    }
}
