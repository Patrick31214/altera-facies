import Foundation
import Core
import Networking
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif

/// The real transport, with a switch that makes the device offline (no request leaves it), as when
/// the phone loses its connection in the middle of an emergency.
final class SwitchableTransport: HTTPTransport, PartUploadTransport, @unchecked Sendable {
    private let base = URLSessionTransport()
    let offline = LockIsolated(false)
    let sent = LockIsolated<[String]>([])

    func data(for request: URLRequest) async throws -> (Data, HTTPURLResponse) {
        if offline.current { throw URLError(.notConnectedToInternet) }
        sent.withLock { $0.append("\(request.httpMethod ?? "GET") \(request.url?.path ?? "")") }
        return try await base.data(for: request)
    }

    func upload(_ request: URLRequest, fileURL: URL, offset: Int64, length: Int64) async throws -> (Data, HTTPURLResponse) {
        if offline.current { throw URLError(.notConnectedToInternet) }
        return try await base.upload(request, fileURL: fileURL, offset: offset, length: length)
    }
}

/// The real transport that can hold the server's answer after the request reached it, as when the
/// person leaves the screen while the answer is on its way: the caller's cancellation ends the wait.
final class AnswerHoldingTransport: HTTPTransport, @unchecked Sendable {
    private let base = URLSessionTransport()
    let holding = LockIsolated(false)
    let held = LockIsolated(0)

    func data(for request: URLRequest) async throws -> (Data, HTTPURLResponse) {
        let answer = try await base.data(for: request)
        if holding.current {
            held.withLock { $0 += 1 }
            try await Task.sleep(nanoseconds: 120_000_000_000)
        }
        return answer
    }
}

/// Part uploads over the real transport; the connection is cut while sending part `cutAt` (the
/// first `cutAt - 1` parts reach the server), and stays cut, as when the app is closed or the
/// phone leaves coverage in the middle of an upload.
final class CuttingPartTransport: PartUploadTransport, @unchecked Sendable {
    private let base = URLSessionTransport()
    let cutAt: Int
    let delivered = LockIsolated<[Int]>([])
    let cuts = LockIsolated(0)

    init(cutAt: Int) { self.cutAt = cutAt }

    func upload(_ request: URLRequest, fileURL: URL, offset: Int64, length: Int64) async throws -> (Data, HTTPURLResponse) {
        let part = Int(request.url?.lastPathComponent ?? "") ?? 0
        if part >= cutAt {
            cuts.withLock { $0 += 1 }
            throw URLError(.networkConnectionLost)
        }
        let result = try await base.upload(request, fileURL: fileURL, offset: offset, length: length)
        delivered.withLock { $0.append(part) }
        return result
    }
}

/// Counts every part that reaches the server.
final class CountingPartTransport: PartUploadTransport, @unchecked Sendable {
    private let base = URLSessionTransport()
    let delivered = LockIsolated<[Int]>([])

    func upload(_ request: URLRequest, fileURL: URL, offset: Int64, length: Int64) async throws -> (Data, HTTPURLResponse) {
        let result = try await base.upload(request, fileURL: fileURL, offset: offset, length: length)
        delivered.withLock { $0.append(Int(request.url?.lastPathComponent ?? "") ?? 0) }
        return result
    }
}

/// A sleeper that never wakes up while `held` (the app was closed during a backoff), otherwise
/// sleeps briefly.
final class HeldSleeper: Sleeper, @unchecked Sendable {
    let held = LockIsolated(true)
    func sleep(seconds: Double) async throws {
        while held.current {
            try Task.checkCancellation()
            try await Task.sleep(nanoseconds: 100_000_000)
        }
        try await Task.sleep(nanoseconds: 50_000_000)
    }
}

struct ShortSleeper: Sleeper {
    func sleep(seconds: Double) async throws {
        try await Task.sleep(nanoseconds: UInt64(min(seconds, 0.3) * 1_000_000_000))
    }
}

/// The local APNs double (HTTP/2 without TLS, as `start.sh` runs it): what it received, read with
/// curl (Foundation on Linux does not speak cleartext HTTP/2).
enum APNsDouble {
    struct Delivery: Decodable, Sendable {
        let token: String
        let topic: String
        let pushType: String
        let payload: JSONValue
    }

    static func deliveries() throws -> [Delivery] {
        let url = try Live.env("APNS_DOUBLE_URL")
        let process = Process()
        process.executableURL = URL(fileURLWithPath: "/usr/bin/env")
        process.arguments = ["curl", "-fsS", "--http2-prior-knowledge", "\(url)/deliveries"]
        let out = Pipe()
        process.standardOutput = out
        process.standardError = Pipe()
        try process.run()
        let data = out.fileHandleForReading.readDataToEndOfFile()
        process.waitUntilExit()
        guard process.terminationStatus == 0 else { throw APIError(code: "apns_double", message: "the APNs double did not answer at \(url)") }
        return try JSONDecoder().decode([Delivery].self, from: data)
    }
}

/// What the scripted model received (the AI double keeps every request).
enum AIDouble {
    static func requests() async throws -> [JSONValue] {
        let url = try URL(string: Live.env("ANTHROPIC_DOUBLE_URL") + "/__requests")!
        let (data, _) = try await URLSessionTransport().data(for: URLRequest(url: url))
        return try JSONDecoder().decode([JSONValue].self, from: data)
    }
}

extension Live.Device {
    /// A raw-bytes PUT with the app's headers (used only to install a Founder pack in a test).
    func putBytes(path: String, body: Data, sha256: String) async throws -> JSONValue {
        let ctx = try await session.requestContext(refreshingIfNeeded: true)
        var request = URLRequest(url: server.baseURL.appendingPathComponent("v1" + path))
        request.httpMethod = "PUT"
        request.httpBody = body
        request.setValue("application/octet-stream", forHTTPHeaderField: "Content-Type")
        request.setValue(sha256, forHTTPHeaderField: "X-Content-SHA256")
        request.setValue("Bearer \(ctx.accessToken ?? "")", forHTTPHeaderField: "Authorization")
        request.setValue(ctx.deviceId, forHTTPHeaderField: "X-Device-Id")
        request.setValue("ios/\(ctx.appVersion)", forHTTPHeaderField: "X-Client")
        request.setValue(UUID().uuidString.lowercased(), forHTTPHeaderField: "Idempotency-Key")
        let (data, response) = try await URLSessionTransport().data(for: request)
        return try HTTPRequestBuilder.decode(JSONValue.self, data: data, status: response.statusCode)
    }
}

enum Hex {
    static func random(bytes: Int) -> String {
        (0..<bytes).map { _ in String(format: "%02x", UInt8.random(in: 0...255)) }.joined()
    }
}
