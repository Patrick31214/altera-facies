import Foundation
import Core
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif

/// Where the API lives, and whether plain HTTP is allowed (only for a server on this
/// machine: the local API in Debug builds on the Simulator and the Linux contract tests).
public struct APIServer: Sendable, Equatable {
    public let baseURL: URL
    public let allowsLoopbackHTTP: Bool

    public enum ConfigurationError: Error, Equatable, CustomStringConvertible {
        case missing
        case invalid(String)
        case insecure(String)

        public var description: String {
            switch self {
            case .missing: return "API_BASE_URL is not set for this build configuration."
            case .invalid(let v): return "API_BASE_URL is not a valid URL: \(v)"
            case .insecure(let v): return "API_BASE_URL must use https (plain http is accepted only for localhost in Debug): \(v)"
            }
        }
    }

    /// TLS only: `https`, except `http` to a loopback host when `allowsLoopbackHTTP`.
    public init(baseURL raw: String?, allowsLoopbackHTTP: Bool) throws {
        let value = (raw ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        guard !value.isEmpty else { throw ConfigurationError.missing }
        guard let url = URL(string: value), let scheme = url.scheme?.lowercased(), let host = url.host, !host.isEmpty,
              url.query == nil, url.fragment == nil, url.user == nil else {
            throw ConfigurationError.invalid(value)
        }
        switch scheme {
        case "https": break
        case "http" where allowsLoopbackHTTP && Self.isLoopback(host): break
        case "http": throw ConfigurationError.insecure(value)
        default: throw ConfigurationError.invalid(value)
        }
        var trimmed = value
        while trimmed.hasSuffix("/") { trimmed.removeLast() }
        baseURL = URL(string: trimmed)!
        self.allowsLoopbackHTTP = allowsLoopbackHTTP
    }

    public static func isLoopback(_ host: String) -> Bool {
        ["localhost", "127.0.0.1", "::1", "[::1]"].contains(host.lowercased())
    }

    /// The realtime WebSocket URL (`wss://…/v1/realtime`, `ws://` only for loopback HTTP).
    public var realtimeURL: URL {
        var c = URLComponents(url: baseURL, resolvingAgainstBaseURL: false)!
        c.scheme = c.scheme == "https" ? "wss" : "ws"
        c.path = (c.path.hasSuffix("/") ? String(c.path.dropLast()) : c.path) + "/v1/realtime"
        return c.url!
    }
}

/// Sends a request and returns the body and status. `URLSession` in the app; a
/// scripted double in unit tests.
public protocol HTTPTransport: Sendable {
    func data(for request: URLRequest) async throws -> (Data, HTTPURLResponse)
}

/// Uploads one part from a byte range of a file (the background `URLSession` in the
/// app, a foreground upload on Linux and in tests).
public protocol PartUploadTransport: Sendable {
    func upload(_ request: URLRequest, fileURL: URL, offset: Int64, length: Int64) async throws -> (Data, HTTPURLResponse)
}

/// Downloads a URL to a temporary file.
public protocol DownloadTransport: Sendable {
    func download(_ request: URLRequest) async throws -> (URL, HTTPURLResponse)
}

public final class URLSessionTransport: HTTPTransport, PartUploadTransport, DownloadTransport, @unchecked Sendable {
    private let session: URLSession

    /// Ephemeral (no cookies or cache on disk), TLS 1.2+, long-running uploads allowed.
    public init(session: URLSession? = nil) {
        if let session {
            self.session = session
        } else {
            let config = URLSessionConfiguration.ephemeral
            config.httpShouldSetCookies = false
            config.httpCookieAcceptPolicy = .never
            config.urlCache = nil
            config.requestCachePolicy = .reloadIgnoringLocalCacheData
            config.timeoutIntervalForRequest = 30
            config.timeoutIntervalForResource = 15 * 60
            #if !canImport(FoundationNetworking)
            config.waitsForConnectivity = false
            config.tlsMinimumSupportedProtocolVersion = .TLSv12
            #endif
            self.session = URLSession(configuration: config)
        }
    }

    public func data(for request: URLRequest) async throws -> (Data, HTTPURLResponse) {
        let (data, response) = try await session.data(for: request)
        guard let http = response as? HTTPURLResponse else { throw APIError.client(.invalidResponse) }
        return (data, http)
    }

    public func upload(_ request: URLRequest, fileURL: URL, offset: Int64, length: Int64) async throws -> (Data, HTTPURLResponse) {
        let body = try FileSlice.read(fileURL, offset: offset, length: length)
        let (data, response) = try await session.upload(for: request, from: body)
        guard let http = response as? HTTPURLResponse else { throw APIError.client(.invalidResponse) }
        return (data, http)
    }

    public func download(_ request: URLRequest) async throws -> (URL, HTTPURLResponse) {
        #if canImport(FoundationNetworking)
        // swift-corelibs-foundation: read into memory, then write a temporary file.
        let (data, response) = try await session.data(for: request)
        guard let http = response as? HTTPURLResponse else { throw APIError.client(.invalidResponse) }
        let tmp = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try data.write(to: tmp, options: .atomic)
        return (tmp, http)
        #else
        let (url, response) = try await session.download(for: request)
        guard let http = response as? HTTPURLResponse else { throw APIError.client(.invalidResponse) }
        // The system removes the file when this call returns: keep it.
        let tmp = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.moveItem(at: url, to: tmp)
        return (tmp, http)
        #endif
    }
}

/// Reads a byte range of a file.
enum FileSlice {
    static func read(_ url: URL, offset: Int64, length: Int64) throws -> Data {
        let handle = try FileHandle(forReadingFrom: url)
        defer { try? handle.close() }
        try handle.seek(toOffset: UInt64(offset))
        let data = try handle.read(upToCount: Int(length)) ?? Data()
        guard data.count == Int(length) else { throw APIError.client(.invalidResponse) }
        return data
    }
}

/// The real client of the API (contracts.md §3 and §8): JSON over HTTPS under `/v1`,
/// bearer tokens bound to this installation, the error envelope, an idempotency key on
/// every write, retries with exponential backoff only where repeating is safe, keyset
/// pagination and cancellation (cancelling the calling task cancels the request).
public final class URLSessionAPIClient: APIClient, Sendable {
    public let server: APIServer
    private let builder: HTTPRequestBuilder
    private let context: any RequestContextProvider
    private let http: any HTTPTransport
    private let parts: any PartUploadTransport
    private let downloads: any DownloadTransport
    private let retry: RetryPolicy
    private let sleeper: any Sleeper
    private let ids: UUIDv7Generator
    private let log = AppLogger(category: "api")

    public init(server: APIServer, context: any RequestContextProvider, http: any HTTPTransport = URLSessionTransport(),
                parts: (any PartUploadTransport)? = nil, downloads: (any DownloadTransport)? = nil,
                retry: RetryPolicy = RetryPolicy(baseDelay: 0.5, maxDelay: 8, maxAttempts: 4), sleeper: any Sleeper = TaskSleeper()) {
        self.server = server
        self.builder = HTTPRequestBuilder(baseURL: server.baseURL)
        self.context = context
        self.http = http
        let fallback = (http as? URLSessionTransport) ?? URLSessionTransport()
        self.parts = parts ?? fallback
        self.downloads = downloads ?? fallback
        self.retry = retry
        self.sleeper = sleeper
        self.ids = UUIDv7Generator()
    }

    // MARK: APIClient

    public func send<E: Endpoint>(_ endpoint: E, options: RequestOptions) async throws -> E.Response {
        var options = options
        // Every write carries an idempotency key; a retry reuses the same key, so the server applies it once.
        if endpoint.isMutation, (options.idempotencyKey ?? "").isEmpty {
            options.idempotencyKey = ids.next().uuidString.lowercased()
        }
        let safeToRepeat = Self.isSafeToRepeat(endpoint)
        var attempt = 0
        var refreshed = false
        while true {
            attempt += 1
            var usedToken: String?
            do {
                let ctx = try await context.requestContext(refreshingIfNeeded: endpoint.requiresAuth)
                usedToken = ctx.accessToken
                let request = try build(endpoint, context: ctx, options: options)
                let (data, response) = try await perform(request)
                return try HTTPRequestBuilder.decode(E.Response.self, data: data, status: response.statusCode)
            } catch let error as APIError {
                // The access token was refused: refresh once (rotation) and repeat the call. A session
                // the server ended makes the refresh fail, and the provider signs the person out.
                if endpoint.requiresAuth, !refreshed, usedToken != nil, Self.refusesToken(error) {
                    refreshed = true
                    if try await context.refreshAfterRejection(of: usedToken) { continue }
                }
                guard safeToRepeat, error.isTransient, error.code != .offline, attempt < retry.maxAttempts else { throw error }
                try await backoff(attempt: attempt, error: error)
            }
        }
    }

    public func uploadPart(_ part: UploadPartRequest) async throws -> UploadPartReceipt {
        let endpoint = UploadPartEndpoint(uploadId: part.uploadId, partNumber: part.partNumber)
        // PUT of the same bytes is idempotent: the key names the part and its checksum.
        let options = RequestOptions(idempotencyKey: "part-\(part.uploadId.rawValue)-\(part.partNumber)-\(part.sha256.prefix(16))")
        var attempt = 0
        var refreshed = false
        while true {
            attempt += 1
            var usedToken: String?
            do {
                let ctx = try await context.requestContext(refreshingIfNeeded: true)
                usedToken = ctx.accessToken
                var built = try build(endpoint, context: ctx, options: options)
                built.setValue("application/octet-stream", forHTTPHeaderField: "Content-Type")
                built.setValue(part.sha256, forHTTPHeaderField: "X-Content-SHA256")
                built.setValue(String(part.length), forHTTPHeaderField: "Content-Length")
                built.timeoutInterval = 120
                let request = built
                let (data, response) = try await mapTransport { try await self.parts.upload(request, fileURL: part.fileURL, offset: part.offset, length: part.length) }
                return try HTTPRequestBuilder.decode(UploadPartReceipt.self, data: data, status: response.statusCode)
            } catch let error as APIError {
                if !refreshed, usedToken != nil, Self.refusesToken(error) {
                    refreshed = true
                    if try await context.refreshAfterRejection(of: usedToken) { continue }
                }
                guard error.isTransient, error.code != .offline, attempt < retry.maxAttempts else { throw error }
                try await backoff(attempt: attempt, error: error)
            }
        }
    }

    public func download(_ request: DownloadRequest) async throws -> URL {
        guard request.url.scheme == "https" || (server.allowsLoopbackHTTP && request.url.scheme == "http" && APIServer.isLoopback(request.url.host ?? "")) else {
            throw APIError.client(.invalidResponse)
        }
        var built = URLRequest(url: request.url)
        built.timeoutInterval = 120
        let urlRequest = built
        let (tmp, response) = try await mapTransport { try await self.downloads.download(urlRequest) }
        defer { try? FileManager.default.removeItem(at: tmp) }
        guard (200...299).contains(response.statusCode) else {
            let data = (try? Data(contentsOf: tmp)) ?? Data()
            _ = try HTTPRequestBuilder.decode(EmptyResponse.self, data: data, status: response.statusCode)
            throw APIError.client(.invalidResponse)
        }
        if let expected = request.expectedSHA256 {
            let actual = try SHA256Hasher.hex(fileAt: tmp)
            guard actual == expected.lowercased() else { throw APIError(code: .checksumMismatch, message: L10n.tr("upload.error.checksum")) }
        }
        let fm = FileManager.default
        try fm.createDirectory(at: request.destination.deletingLastPathComponent(), withIntermediateDirectories: true)
        if fm.fileExists(atPath: request.destination.path) { try fm.removeItem(at: request.destination) }
        try fm.copyItem(at: tmp, to: request.destination)
        return request.destination
    }

    // MARK: Pagination

    /// Every item of a keyset-paginated list, page by page, in server order.
    public func pages<E: Endpoint, Item>(_ first: E, next: @escaping @Sendable (String) -> E) -> AsyncThrowingStream<[Item], any Error>
    where E.Response == Page<Item> {
        AsyncThrowingStream { continuation in
            let task = Task {
                do {
                    var endpoint = first
                    while true {
                        let page = try await self.send(endpoint)
                        continuation.yield(page.items)
                        guard let cursor = page.nextCursor, !cursor.isEmpty else { break }
                        endpoint = next(cursor)
                    }
                    continuation.finish()
                } catch {
                    continuation.finish(throwing: error)
                }
            }
            continuation.onTermination = { _ in task.cancel() }
        }
    }

    // MARK: Internals

    /// Reads are always safe to repeat; writes are when the server stores the answer for the
    /// idempotency key (signed-in calls). Sign-in steps and token refresh are never repeated.
    static func isSafeToRepeat<E: Endpoint>(_ endpoint: E) -> Bool {
        endpoint.method == .get || endpoint.requiresAuth
    }

    private func build<E: Endpoint>(_ endpoint: E, context: RequestContext, options: RequestOptions) throws -> URLRequest {
        do {
            return try builder.build(endpoint, context: context, options: options)
        } catch HTTPRequestBuilder.BuildError.missingAccessToken {
            throw APIError(code: .unauthenticated, message: L10n.tr("auth.error.session_expired"))
        } catch HTTPRequestBuilder.BuildError.missingTenant {
            throw APIError(code: .tenantRequired, message: L10n.tr("error.clinic_required"))
        }
    }

    private func perform(_ request: URLRequest) async throws -> (Data, HTTPURLResponse) {
        try await mapTransport { try await self.http.data(for: request) }
    }

    /// Maps transport failures to the client error codes (offline, timeout, cancelled).
    private func mapTransport<T: Sendable>(_ body: @Sendable () async throws -> T) async throws -> T {
        do {
            try Task.checkCancellation()
            return try await body()
        } catch let error as APIError {
            throw error
        } catch is CancellationError {
            throw APIError.client(.cancelled)
        } catch let error as URLError {
            throw Self.map(error)
        } catch {
            let ns = error as NSError
            if ns.domain == NSURLErrorDomain {
                #if canImport(FoundationNetworking)
                throw Self.map(URLError(URLError.Code(rawValue: ns.code) ?? .unknown))
                #else
                throw Self.map(URLError(URLError.Code(rawValue: ns.code)))
                #endif
            }
            throw APIError.client(.invalidResponse)
        }
    }

    /// The server answered that the access token is no longer good (expired early, or its
    /// session expired or was revoked), as opposed to a refusal of the request itself.
    static func refusesToken(_ error: APIError) -> Bool {
        error.httpStatus == 401 && (error.code == .unauthenticated || error.code == .sessionExpired)
    }

    static func map(_ error: URLError) -> APIError {
        switch error.code {
        case .cancelled: return .client(.cancelled)
        case .timedOut: return .client(.timeout)
        case .notConnectedToInternet, .networkConnectionLost, .cannotConnectToHost, .cannotFindHost, .dnsLookupFailed,
             .internationalRoamingOff, .dataNotAllowed, .callIsActive:
            return .client(.offline)
        case .secureConnectionFailed, .serverCertificateUntrusted, .serverCertificateHasBadDate,
             .serverCertificateNotYetValid, .serverCertificateHasUnknownRoot, .clientCertificateRejected,
             .appTransportSecurityRequiresSecureConnection:
            return APIError(code: .insecureConnection, message: L10n.tr("error.insecure_connection"))
        default: return .client(.invalidResponse)
        }
    }

    private func backoff(attempt: Int, error: APIError) async throws {
        var delay = retry.delay(forAttempt: attempt)
        if case .object(let details)? = error.details, case .number(let after)? = details["retryAfterSeconds"] {
            delay = max(delay, min(after, retry.maxDelay))
        }
        log.info("Retrying after a transient error", ["code": .public(error.code.rawValue), "attempt": .public(String(attempt))])
        do {
            try await sleeper.sleep(seconds: delay)
        } catch {
            throw APIError.client(.cancelled)
        }
    }
}

/// `PUT /uploads/{id}/parts/{n}` (binary body; see `UploadService`).
struct UploadPartEndpoint: Endpoint {
    typealias Response = UploadPartReceipt
    var uploadId: UploadID
    var partNumber: Int
    var operationId: String { "uploads.parts.put" }
    var method: HTTPMethod { .put }
    var path: String { "/uploads/\(uploadId.rawValue)/parts/\(partNumber)" }
    var requiresTenant: Bool { true }
}
