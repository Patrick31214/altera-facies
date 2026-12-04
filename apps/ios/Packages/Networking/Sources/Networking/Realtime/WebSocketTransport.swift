import Foundation
import Core
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif
#if canImport(Glibc)
import Glibc
#endif

/// One open WebSocket (text frames only: the realtime protocol is JSON).
public protocol WebSocketConnection: Sendable {
    func send(_ text: String) async throws
    /// The next text message; throws when the connection closes.
    func receive() async throws -> String
    func close() async
}

public protocol WebSocketConnector: Sendable {
    func connect(url: URL, headers: [String: String]) async throws -> any WebSocketConnection
}

public enum WebSocketError: Error, Equatable {
    case handshakeFailed(Int)
    case closed(code: Int)
    case protocolError
    case unsupported(String)
}

#if !canImport(FoundationNetworking)
/// `URLSessionWebSocketTask` (iOS, iPadOS, macOS): TLS (`wss`) by `APIServer`'s rules.
public final class URLSessionWebSocketConnector: WebSocketConnector, @unchecked Sendable {
    private let session: URLSession

    public init() {
        let config = URLSessionConfiguration.ephemeral
        config.httpShouldSetCookies = false
        config.tlsMinimumSupportedProtocolVersion = .TLSv12
        session = URLSession(configuration: config)
    }

    public func connect(url: URL, headers: [String: String]) async throws -> any WebSocketConnection {
        var request = URLRequest(url: url)
        request.timeoutInterval = 20
        for (k, v) in headers { request.setValue(v, forHTTPHeaderField: k) }
        let task = session.webSocketTask(with: request)
        task.maximumMessageSize = 1 << 20
        task.resume()
        return Connection(task: task)
    }

    final class Connection: WebSocketConnection, @unchecked Sendable {
        let task: URLSessionWebSocketTask
        init(task: URLSessionWebSocketTask) { self.task = task }

        func send(_ text: String) async throws { try await task.send(.string(text)) }

        func receive() async throws -> String {
            switch try await task.receive() {
            case .string(let s): return s
            case .data(let d): return String(decoding: d, as: UTF8.self)
            @unknown default: throw WebSocketError.protocolError
            }
        }

        func close() async { task.cancel(with: .normalClosure, reason: nil) }
    }
}
#endif

#if canImport(Glibc)
/// A minimal RFC 6455 client over a POSIX socket, for the Linux contract tests (swift-corelibs
/// `URLSession` has no WebSocket support). Plain `ws://` to a loopback host only: it never
/// carries anything off the machine, so it is not a way around TLS.
public final class PosixWebSocketConnector: WebSocketConnector, Sendable {
    public init() {}

    public func connect(url: URL, headers: [String: String]) async throws -> any WebSocketConnection {
        guard url.scheme == "ws", let host = url.host, APIServer.isLoopback(host) else {
            throw WebSocketError.unsupported("only ws:// to a loopback host")
        }
        let port = url.port ?? 80
        let path = url.path.isEmpty ? "/" : url.path + (url.query.map { "?\($0)" } ?? "")
        return try await withCheckedThrowingContinuation { continuation in
            DispatchQueue.global().async {
                do {
                    continuation.resume(returning: try PosixWebSocketConnection(host: host, port: port, path: path, headers: headers))
                } catch {
                    continuation.resume(throwing: error)
                }
            }
        }
    }
}

final class PosixWebSocketConnection: WebSocketConnection, @unchecked Sendable {
    private let fd: Int32
    private let reader = DispatchQueue(label: "ws.reader")
    private let writeLock = NSLock()
    private var buffer: [UInt8] = []
    private let closed = LockIsolated(false)

    init(host: String, port: Int, path: String, headers: [String: String]) throws {
        var hints = addrinfo()
        hints.ai_family = AF_UNSPEC
        hints.ai_socktype = Int32(SOCK_STREAM.rawValue)
        var result: UnsafeMutablePointer<addrinfo>?
        let name = host == "localhost" ? "127.0.0.1" : host.trimmingCharacters(in: CharacterSet(charactersIn: "[]"))
        guard getaddrinfo(name, String(port), &hints, &result) == 0, let info = result else { throw WebSocketError.handshakeFailed(0) }
        defer { freeaddrinfo(result) }
        let s = socket(info.pointee.ai_family, info.pointee.ai_socktype, info.pointee.ai_protocol)
        guard s >= 0 else { throw WebSocketError.handshakeFailed(0) }
        guard Glibc.connect(s, info.pointee.ai_addr, info.pointee.ai_addrlen) == 0 else {
            Glibc.close(s)
            throw URLError(.cannotConnectToHost)
        }
        fd = s
        var key = [UInt8](repeating: 0, count: 16)
        for i in key.indices { key[i] = UInt8.random(in: 0...255) }
        var request = "GET \(path) HTTP/1.1\r\nHost: \(host):\(port)\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n"
        request += "Sec-WebSocket-Key: \(Data(key).base64EncodedString())\r\nSec-WebSocket-Version: 13\r\n"
        for (k, v) in headers where !k.contains("\r") && !v.contains("\r") && !v.contains("\n") { request += "\(k): \(v)\r\n" }
        request += "\r\n"
        try writeAll(Array(request.utf8))
        // Read the response head.
        var head: [UInt8] = []
        while !(head.count >= 4 && head.suffix(4) == [13, 10, 13, 10]) {
            let b = try readExactly(1)
            head.append(b[0])
            if head.count > 16_384 { throw WebSocketError.protocolError }
        }
        let status = String(decoding: head, as: UTF8.self).split(separator: " ").dropFirst().first.flatMap { Int($0) } ?? 0
        guard status == 101 else {
            Glibc.close(fd)
            throw WebSocketError.handshakeFailed(status)
        }
    }

    func send(_ text: String) async throws {
        try sendFrame(opcode: 0x1, payload: Array(text.utf8))
    }

    func receive() async throws -> String {
        try await withCheckedThrowingContinuation { continuation in
            reader.async {
                do { continuation.resume(returning: try self.readMessage()) } catch { continuation.resume(throwing: error) }
            }
        }
    }

    func close() async {
        let already = closed.withLock { c -> Bool in
            defer { c = true }
            return c
        }
        if already { return }
        try? sendFrame(opcode: 0x8, payload: [0x03, 0xE8])
        shutdown(fd, Int32(SHUT_RDWR))
        Glibc.close(fd)
    }

    deinit {
        if !closed.current { Glibc.close(fd) }
    }

    // MARK: Frames

    private func readMessage() throws -> String {
        var message: [UInt8] = []
        while true {
            let h = try readExactly(2)
            let fin = h[0] & 0x80 != 0
            let opcode = h[0] & 0x0F
            var length = Int(h[1] & 0x7F)
            if length == 126 {
                let l = try readExactly(2)
                length = Int(l[0]) << 8 | Int(l[1])
            } else if length == 127 {
                let l = try readExactly(8)
                length = l.reduce(0) { $0 << 8 | Int($1) }
            }
            guard length <= 1 << 20 else { throw WebSocketError.protocolError }
            let masked = h[1] & 0x80 != 0
            let mask = masked ? try readExactly(4) : []
            var payload = length > 0 ? try readExactly(length) : []
            if masked { for i in payload.indices { payload[i] ^= mask[i % 4] } }
            switch opcode {
            case 0x0, 0x1, 0x2:
                message += payload
                if fin { return String(decoding: message, as: UTF8.self) }
            case 0x8:
                let code = payload.count >= 2 ? Int(payload[0]) << 8 | Int(payload[1]) : 1005
                throw WebSocketError.closed(code: code)
            case 0x9:
                try sendFrame(opcode: 0xA, payload: payload)
            case 0xA:
                continue
            default:
                throw WebSocketError.protocolError
            }
        }
    }

    private func sendFrame(opcode: UInt8, payload: [UInt8]) throws {
        var frame: [UInt8] = [0x80 | opcode]
        if payload.count < 126 {
            frame.append(0x80 | UInt8(payload.count))
        } else if payload.count < 65_536 {
            frame += [UInt8(0x80 | 126), UInt8(payload.count >> 8), UInt8(payload.count & 0xFF)]
        } else {
            frame.append(0x80 | 127)
            for shift in stride(from: 56, through: 0, by: -8) { frame.append(UInt8((payload.count >> shift) & 0xFF)) }
        }
        let mask = (0..<4).map { _ in UInt8.random(in: 0...255) }
        frame += mask
        frame += payload.enumerated().map { $0.element ^ mask[$0.offset % 4] }
        writeLock.lock()
        defer { writeLock.unlock() }
        try writeAll(frame)
    }

    private func writeAll(_ bytes: [UInt8]) throws {
        var sent = 0
        while sent < bytes.count {
            let n = bytes[sent...].withUnsafeBytes { Glibc.send(fd, $0.baseAddress, $0.count, Int32(MSG_NOSIGNAL)) }
            if n <= 0 { throw WebSocketError.closed(code: 1006) }
            sent += n
        }
    }

    private func readExactly(_ count: Int) throws -> [UInt8] {
        while buffer.count < count {
            var chunk = [UInt8](repeating: 0, count: 64 * 1024)
            let n = chunk.withUnsafeMutableBytes { recv(fd, $0.baseAddress, $0.count, 0) }
            if n <= 0 { throw WebSocketError.closed(code: 1006) }
            buffer += chunk[0..<n]
        }
        let out = Array(buffer[0..<count])
        buffer.removeFirst(count)
        return out
    }
}
#endif

/// The platform's WebSocket connector.
public func defaultWebSocketConnector() -> any WebSocketConnector {
    #if canImport(FoundationNetworking)
    return PosixWebSocketConnector()
    #else
    return URLSessionWebSocketConnector()
    #endif
}
