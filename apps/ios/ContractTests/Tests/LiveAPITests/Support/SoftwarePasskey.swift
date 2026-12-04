import Foundation
import Core

/// A software passkey (ES256) for the contract tests on Linux, where there is no Secure Enclave or
/// CryptoKit: the key, signatures and hashes come from the `openssl` command. It registers like the
/// website's security page does and answers assertions exactly as ASAuthorization hands them to the
/// app (credential id, clientDataJSON, authenticatorData, DER signature, all base64url).
final class SoftwarePasskey: @unchecked Sendable {
    let credentialId: [UInt8] = (0..<16).map { _ in UInt8.random(in: 0...255) }
    private let dir: URL
    private let keyFile: URL
    private let x: [UInt8]
    private let y: [UInt8]
    private var counter: UInt32 = 0
    let rpId: String
    let origin: String

    init(rpId: String = "localhost", origin: String = "http://localhost:3000") throws {
        self.rpId = rpId
        self.origin = origin
        dir = FileManager.default.temporaryDirectory.appendingPathComponent("af-passkey-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        keyFile = dir.appendingPathComponent("key.pem")
        _ = try Self.openssl(["ecparam", "-name", "prime256v1", "-genkey", "-noout", "-out", keyFile.path])
        // The uncompressed public point is the last 65 bytes of the SubjectPublicKeyInfo DER.
        let spki = try Self.openssl(["ec", "-in", keyFile.path, "-pubout", "-outform", "DER"])
        let point = Array(spki.suffix(65))
        precondition(point.first == 0x04, "unexpected public key encoding")
        x = Array(point[1...32])
        y = Array(point[33...64])
    }

    deinit { try? FileManager.default.removeItem(at: dir) }

    var id: String { Base64URL.encode(credentialId) }

    /// The registration response (attestation "none") for `/account/security/passkeys`.
    func register(challenge: String) throws -> JSONValue {
        let clientData = try JSONSerialization.data(withJSONObject: ["type": "webauthn.create", "challenge": challenge, "origin": origin, "crossOrigin": false], options: [.sortedKeys])
        let attestation = CBOR.map([(.text("fmt"), .text("none")), (.text("attStmt"), .map([])), (.text("authData"), .bytes(try authData(attested: true)))]).encoded
        return .object([
            "id": .string(id), "rawId": .string(id), "type": .string("public-key"),
            "response": .object(["clientDataJSON": .string(Base64URL.encode(Array(clientData))),
                                 "attestationObject": .string(Base64URL.encode(attestation)),
                                 "transports": .array([.string("internal")])]),
            "clientExtensionResults": .object([:]), "authenticatorAttachment": .string("platform"),
        ])
    }

    struct Assertion {
        var clientDataJSON: String
        var authenticatorData: String
        var signature: String
    }

    func assert(challenge: String) throws -> Assertion {
        let clientData = Array(try JSONSerialization.data(withJSONObject: ["type": "webauthn.get", "challenge": challenge, "origin": origin, "crossOrigin": false], options: [.sortedKeys]))
        let auth = try authData(attested: false)
        let message = dir.appendingPathComponent("message-\(UUID().uuidString)")
        try Data(auth + (try Self.sha256(clientData))).write(to: message)
        let signature = try Self.openssl(["dgst", "-sha256", "-sign", keyFile.path, message.path])
        return Assertion(clientDataJSON: Base64URL.encode(clientData), authenticatorData: Base64URL.encode(auth), signature: Base64URL.encode(Array(signature)))
    }

    private func authData(attested: Bool) throws -> [UInt8] {
        counter += 1
        var out = try Self.sha256(Array(rpId.utf8))
        out.append(0x01 | 0x04 | (attested ? 0x40 : 0)) // user present, user verified, attested data
        out += withUnsafeBytes(of: counter.bigEndian, Array.init)
        guard attested else { return out }
        out += [UInt8](repeating: 0, count: 16) // AAGUID
        out += [UInt8(credentialId.count >> 8), UInt8(credentialId.count & 0xff)]
        out += credentialId
        out += CBOR.map([(.int(1), .int(2)), (.int(3), .int(-7)), (.int(-1), .int(1)), (.int(-2), .bytes(x)), (.int(-3), .bytes(y))]).encoded
        return out
    }

    static func sha256(_ bytes: [UInt8]) throws -> [UInt8] {
        let file = FileManager.default.temporaryDirectory.appendingPathComponent("af-sha-\(UUID().uuidString)")
        try Data(bytes).write(to: file)
        defer { try? FileManager.default.removeItem(at: file) }
        return Array(try openssl(["dgst", "-sha256", "-binary", file.path]))
    }

    @discardableResult
    static func openssl(_ arguments: [String]) throws -> Data {
        let process = Process()
        process.executableURL = URL(fileURLWithPath: "/usr/bin/env")
        process.arguments = ["openssl"] + arguments
        let out = Pipe(), err = Pipe()
        process.standardOutput = out
        process.standardError = err
        try process.run()
        let data = out.fileHandleForReading.readDataToEndOfFile()
        process.waitUntilExit()
        guard process.terminationStatus == 0 else {
            throw NSError(domain: "openssl", code: Int(process.terminationStatus),
                          userInfo: [NSLocalizedDescriptionKey: String(decoding: err.fileHandleForReading.readDataToEndOfFile(), as: UTF8.self)])
        }
        return data
    }
}

enum Base64URL {
    static func encode(_ bytes: [UInt8]) -> String {
        Data(bytes).base64EncodedString().replacingOccurrences(of: "+", with: "-").replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: "=", with: "")
    }
}

/// Just enough CBOR for WebAuthn "none" attestation: maps, integers, byte and text strings.
indirect enum CBOR {
    case int(Int)
    case bytes([UInt8])
    case text(String)
    case map([(CBOR, CBOR)])

    var encoded: [UInt8] {
        func head(_ major: UInt8, _ n: Int) -> [UInt8] {
            switch n {
            case ..<24: return [major << 5 | UInt8(n)]
            case ..<256: return [major << 5 | 24, UInt8(n)]
            case ..<65536: return [major << 5 | 25, UInt8(n >> 8), UInt8(n & 0xff)]
            default: return [major << 5 | 26] + withUnsafeBytes(of: UInt32(n).bigEndian, Array.init)
            }
        }
        switch self {
        case .int(let v): return v >= 0 ? head(0, v) : head(1, -1 - v)
        case .bytes(let b): return head(2, b.count) + b
        case .text(let s): return head(3, s.utf8.count) + Array(s.utf8)
        case .map(let pairs): return pairs.reduce(head(5, pairs.count)) { $0 + $1.0.encoded + $1.1.encoded }
        }
    }
}
