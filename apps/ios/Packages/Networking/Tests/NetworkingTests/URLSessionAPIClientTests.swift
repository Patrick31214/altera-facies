import XCTest
@testable import Networking
import Core
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif

/// A scripted HTTP transport: answers requests in order and records them.
final class ScriptedTransport: HTTPTransport, PartUploadTransport, DownloadTransport, @unchecked Sendable {
    enum Reply {
        case json(Int, String)
        case failure(any Error)
    }

    let replies: LockIsolated<[Reply]>
    let requests = LockIsolated<[URLRequest]>([])

    init(_ replies: [Reply]) { self.replies = LockIsolated(replies) }

    func data(for request: URLRequest) async throws -> (Data, HTTPURLResponse) {
        requests.withLock { $0.append(request) }
        let reply = replies.withLock { r -> Reply in r.isEmpty ? .json(500, "{}") : r.removeFirst() }
        switch reply {
        case .failure(let error): throw error
        case .json(let status, let body):
            let response = HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: "HTTP/1.1",
                                           headerFields: ["Content-Type": "application/json"])!
            return (Data(body.utf8), response)
        }
    }

    func upload(_ request: URLRequest, fileURL: URL, offset: Int64, length: Int64) async throws -> (Data, HTTPURLResponse) {
        var r = request
        r.httpBody = try FileSlice.read(fileURL, offset: offset, length: length)
        return try await data(for: r)
    }

    func download(_ request: URLRequest) async throws -> (URL, HTTPURLResponse) {
        let (data, response) = try await self.data(for: request)
        let tmp = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try data.write(to: tmp)
        return (tmp, response)
    }

    var count: Int { requests.current.count }
    func request(_ i: Int) -> URLRequest { requests.current[i] }
}

/// A context provider whose token can be rotated after a rejection.
final class RotatingContext: RequestContextProvider, @unchecked Sendable {
    let state = LockIsolated(RequestContext(accessToken: "at_1", deviceId: "device-1", organizationId: OrganizationID(rawValue: "org-1"),
                                            clinicId: ClinicID(rawValue: "cli-1"), locale: "pt-BR", appVersion: "1.0.0 (1)"))
    let refreshes = LockIsolated(0)
    let canRefresh: Bool

    init(canRefresh: Bool = true) { self.canRefresh = canRefresh }

    func requestContext(refreshingIfNeeded: Bool) async throws -> RequestContext { state.current }

    func refreshAfterRejection(of rejectedAccessToken: String?) async throws -> Bool {
        refreshes.withLock { $0 += 1 }
        guard canRefresh else { return false }
        state.withLock { $0.accessToken = "at_2" }
        return true
    }
}

struct Thing: Codable, Sendable, Equatable { var id: String }

struct ReadThing: Endpoint {
    typealias Response = Thing
    var operationId: String { "things.get" }
    var method: HTTPMethod { .get }
    var path: String { "/things/1" }
}

struct CreateThing: Endpoint {
    typealias Response = Thing
    var body: Thing? = Thing(id: "new")
    var operationId: String { "things.create" }
    var method: HTTPMethod { .post }
    var path: String { "/things" }
}

struct PublicWrite: Endpoint {
    typealias Response = Thing
    var body: Thing? = Thing(id: "x")
    var operationId: String { "auth.sign_in" }
    var method: HTTPMethod { .post }
    var path: String { "/auth/sign-in" }
    var requiresAuth: Bool { false }
    var requiresTenant: Bool { false }
}

struct ListThings: Endpoint {
    typealias Response = Page<Thing>
    var cursor: String?
    var operationId: String { "things.list" }
    var method: HTTPMethod { .get }
    var path: String { "/things" }
    var query: [URLQueryItem] { cursor.map { [URLQueryItem(name: "cursor", value: $0)] } ?? [] }
}

final class APIServerTests: XCTestCase {
    func testHTTPSIsAccepted() throws {
        let s = try APIServer(baseURL: "https://api.example.com/", allowsLoopbackHTTP: false)
        XCTAssertEqual(s.baseURL.absoluteString, "https://api.example.com")
        XCTAssertEqual(s.realtimeURL.absoluteString, "wss://api.example.com/v1/realtime")
    }

    func testPlainHTTPOnlyForLoopbackWhenAllowed() throws {
        let local = try APIServer(baseURL: "http://localhost:4000", allowsLoopbackHTTP: true)
        XCTAssertEqual(local.realtimeURL.absoluteString, "ws://localhost:4000/v1/realtime")
        XCTAssertNoThrow(try APIServer(baseURL: "http://127.0.0.1:4000", allowsLoopbackHTTP: true))
        XCTAssertThrowsError(try APIServer(baseURL: "http://localhost:4000", allowsLoopbackHTTP: false)) {
            XCTAssertEqual($0 as? APIServer.ConfigurationError, .insecure("http://localhost:4000"))
        }
        XCTAssertThrowsError(try APIServer(baseURL: "http://api.example.com", allowsLoopbackHTTP: true)) {
            XCTAssertEqual($0 as? APIServer.ConfigurationError, .insecure("http://api.example.com"))
        }
    }

    func testMissingAndInvalidValuesFailClearly() {
        XCTAssertThrowsError(try APIServer(baseURL: nil, allowsLoopbackHTTP: false)) {
            XCTAssertEqual($0 as? APIServer.ConfigurationError, .missing)
            XCTAssertTrue(String(describing: $0).contains("API_BASE_URL"))
        }
        XCTAssertThrowsError(try APIServer(baseURL: "  ", allowsLoopbackHTTP: false)) {
            XCTAssertEqual($0 as? APIServer.ConfigurationError, .missing)
        }
        XCTAssertThrowsError(try APIServer(baseURL: "ftp://api.example.com", allowsLoopbackHTTP: true))
        XCTAssertThrowsError(try APIServer(baseURL: "https://api.example.com?x=1", allowsLoopbackHTTP: false))
        XCTAssertThrowsError(try APIServer(baseURL: "https://user@api.example.com", allowsLoopbackHTTP: false))
    }
}

final class URLSessionAPIClientTests: XCTestCase {
    let server = try! APIServer(baseURL: "https://api.example.com", allowsLoopbackHTTP: false)

    func client(_ transport: ScriptedTransport, context: RotatingContext = RotatingContext(), sleeper: InstantSleeper = InstantSleeper(),
                attempts: Int = 4) -> URLSessionAPIClient {
        URLSessionAPIClient(server: server, context: context, http: transport, parts: transport, downloads: transport,
                            retry: RetryPolicy(baseDelay: 0.5, maxDelay: 8, maxAttempts: attempts), sleeper: sleeper)
    }

    func testReadsCarryHeadersAndNoIdempotencyKey() async throws {
        let t = ScriptedTransport([.json(200, #"{"id":"1"}"#)])
        let thing = try await client(t).send(ReadThing())
        XCTAssertEqual(thing, Thing(id: "1"))
        let r = t.request(0)
        XCTAssertEqual(r.url?.absoluteString, "https://api.example.com/v1/things/1")
        XCTAssertEqual(r.value(forHTTPHeaderField: "Authorization"), "Bearer at_1")
        XCTAssertEqual(r.value(forHTTPHeaderField: "X-Clinic-Id"), "cli-1")
        XCTAssertEqual(r.value(forHTTPHeaderField: "X-Client"), "ios/1.0.0 (1)")
        XCTAssertNil(r.value(forHTTPHeaderField: "Idempotency-Key"))
    }

    func testEveryWriteGetsAKeyAndRetriesReuseIt() async throws {
        let sleeper = InstantSleeper()
        let t = ScriptedTransport([
            .json(503, #"{"error":{"code":"service_unavailable","message":"Indisponível"}}"#),
            .failure(URLError(.timedOut)),
            .json(201, #"{"id":"new"}"#),
        ])
        let thing = try await client(t, sleeper: sleeper).send(CreateThing())
        XCTAssertEqual(thing.id, "new")
        XCTAssertEqual(t.count, 3)
        let keys = (0..<3).compactMap { t.request($0).value(forHTTPHeaderField: "Idempotency-Key") }
        XCTAssertEqual(keys.count, 3)
        XCTAssertEqual(Set(keys).count, 1, "a retry repeats the same idempotency key")
        XCTAssertEqual(keys[0].count, 36)
        XCTAssertEqual(sleeper.slept.current.count, 2)
    }

    func testCallerKeyIsKept() async throws {
        let t = ScriptedTransport([.json(201, #"{"id":"new"}"#)])
        _ = try await client(t).send(CreateThing(), options: RequestOptions(idempotencyKey: "outbox-key-1"))
        XCTAssertEqual(t.request(0).value(forHTTPHeaderField: "Idempotency-Key"), "outbox-key-1")
    }

    func testSignInStepsAreNeverRepeated() async throws {
        let t = ScriptedTransport([.json(503, #"{"error":{"code":"service_unavailable","message":"Indisponível"}}"#)])
        do {
            _ = try await client(t).send(PublicWrite())
            XCTFail("expected an error")
        } catch let error as APIError {
            XCTAssertEqual(error.code, .unavailable)
            XCTAssertEqual(error.httpStatus, 503)
        }
        XCTAssertEqual(t.count, 1)
    }

    func testErrorEnvelopeIsDecodedAndNotRetried() async throws {
        let t = ScriptedTransport([.json(422, #"{"error":{"code":"validation_failed","message":"Dados inválidos","details":{"field":"name"},"requestId":"req_1"}}"#)])
        do {
            _ = try await client(t).send(CreateThing())
            XCTFail("expected an error")
        } catch let error as APIError {
            XCTAssertEqual(error.code, .validationFailed)
            XCTAssertEqual(error.message, "Dados inválidos")
            XCTAssertEqual(error.requestId, "req_1")
            XCTAssertEqual(error.details, .object(["field": .string("name")]))
        }
        XCTAssertEqual(t.count, 1)
    }

    func testRejectedTokenIsRefreshedOnceAndTheCallRepeated() async throws {
        let context = RotatingContext()
        let t = ScriptedTransport([
            .json(401, #"{"error":{"code":"unauthenticated","message":"Sessão expirada"}}"#),
            .json(200, #"{"id":"1"}"#),
        ])
        _ = try await client(t, context: context).send(ReadThing())
        XCTAssertEqual(context.refreshes.current, 1)
        XCTAssertEqual(t.request(1).value(forHTTPHeaderField: "Authorization"), "Bearer at_2")
    }

    func testEndedSessionIsReported() async throws {
        let context = RotatingContext(canRefresh: false)
        let t = ScriptedTransport([.json(401, #"{"error":{"code":"unauthenticated","message":"Sessão expirada"}}"#)])
        do {
            _ = try await client(t, context: context).send(ReadThing())
            XCTFail("expected an error")
        } catch let error as APIError {
            XCTAssertEqual(error.code, .unauthenticated)
            XCTAssertTrue(error.requiresSignIn)
        }
        XCTAssertEqual(t.count, 1)
    }

    func testOfflineFailsAtOnceForTheOutbox() async throws {
        let t = ScriptedTransport([.failure(URLError(.notConnectedToInternet))])
        do {
            _ = try await client(t).send(ReadThing())
            XCTFail("expected an error")
        } catch let error as APIError {
            XCTAssertEqual(error.code, .offline)
        }
        XCTAssertEqual(t.count, 1)
    }

    func testTLSFailuresAreNotRetried() async throws {
        let t = ScriptedTransport([.failure(URLError(.serverCertificateUntrusted))])
        do {
            _ = try await client(t).send(ReadThing())
            XCTFail("expected an error")
        } catch let error as APIError {
            XCTAssertEqual(error.code, .insecureConnection)
        }
        XCTAssertEqual(t.count, 1)
    }

    func testRetriesStopAtTheLimitAndHonourRetryAfter() async throws {
        let sleeper = InstantSleeper()
        let busy = ScriptedTransport.Reply.json(429, #"{"error":{"code":"rate_limited","message":"Aguarde","details":{"retryAfterSeconds":6}}}"#)
        let t = ScriptedTransport([busy, busy, busy])
        do {
            _ = try await client(t, sleeper: sleeper, attempts: 3).send(ReadThing())
            XCTFail("expected an error")
        } catch let error as APIError {
            XCTAssertEqual(error.code, .rateLimited)
        }
        XCTAssertEqual(t.count, 3)
        XCTAssertEqual(sleeper.slept.current.count, 2)
        XCTAssertTrue(sleeper.slept.current.allSatisfy { $0 >= 6 })
    }

    func testCancellationStopsTheCall() async throws {
        let t = ScriptedTransport([.json(200, #"{"id":"1"}"#)])
        let c = client(t)
        let task = Task { () -> Thing in
            withUnsafeCurrentTask { $0?.cancel() }
            return try await c.send(ReadThing())
        }
        do {
            _ = try await task.value
            XCTFail("expected cancellation")
        } catch let error as APIError {
            XCTAssertEqual(error.code, .cancelled)
        }
        XCTAssertEqual(t.count, 0)
    }

    func testKeysetPagesFollowTheCursor() async throws {
        let t = ScriptedTransport([
            .json(200, #"{"items":[{"id":"a"},{"id":"b"}],"nextCursor":"c2"}"#),
            .json(200, #"{"items":[{"id":"c"}],"nextCursor":null}"#),
        ])
        var all: [Thing] = []
        for try await page in client(t).pages(ListThings(), next: { ListThings(cursor: $0) }) { all += page }
        XCTAssertEqual(all.map(\.id), ["a", "b", "c"])
        XCTAssertEqual(t.request(1).url?.query, "cursor=c2")
    }

    func testPartUploadCarriesChecksumAndStableKey() async throws {
        let dir = TestEnv.tempDir()
        let file = dir.appendingPathComponent("scan.afscan")
        try Data((0..<100).map { UInt8($0) }).write(to: file)
        let t = ScriptedTransport([
            .failure(URLError(.networkConnectionLost)),
            .json(200, #"{"partNumber":2,"etag":"e2","sha256":"abcdef0123456789abcdef"}"#),
        ])
        let part = UploadPartRequest(uploadId: UploadID(rawValue: "up_1"), partNumber: 2, fileURL: file, offset: 50, length: 40, sha256: "abcdef0123456789abcdef")
        // A lost connection is offline: the upload service schedules the retry, the client does not repeat.
        do {
            _ = try await client(t).uploadPart(part)
            XCTFail("expected offline")
        } catch let error as APIError {
            XCTAssertEqual(error.code, .offline)
        }
        _ = try await client(t).uploadPart(part)
        let r = t.request(1)
        XCTAssertEqual(r.httpMethod, "PUT")
        XCTAssertEqual(r.url?.path, "/v1/uploads/up_1/parts/2")
        XCTAssertEqual(r.value(forHTTPHeaderField: "X-Content-SHA256"), "abcdef0123456789abcdef")
        XCTAssertEqual(r.value(forHTTPHeaderField: "Idempotency-Key"), "part-up_1-2-abcdef0123456789")
        XCTAssertEqual(t.request(0).value(forHTTPHeaderField: "Idempotency-Key"), r.value(forHTTPHeaderField: "Idempotency-Key"))
        XCTAssertEqual(r.httpBody, Data((50..<90).map { UInt8($0) }))
    }

    func testDownloadsAreVerifiedAndTLSOnly() async throws {
        let dir = TestEnv.tempDir()
        let body = #"{"id":"1"}"#
        let t = ScriptedTransport([.json(200, body), .json(200, body)])
        let c = client(t)
        let good = SHA256Hasher.hex(Data(body.utf8))
        let url = try await c.download(DownloadRequest(url: URL(string: "https://cdn.example.com/layers/skin.pack")!,
                                                      expectedSHA256: good, destination: dir.appendingPathComponent("skin.pack")))
        XCTAssertEqual(try Data(contentsOf: url), Data(body.utf8))
        do {
            _ = try await c.download(DownloadRequest(url: URL(string: "https://cdn.example.com/layers/skin.pack")!,
                                                     expectedSHA256: String(repeating: "0", count: 64), destination: dir.appendingPathComponent("bad.pack")))
            XCTFail("expected a checksum error")
        } catch let error as APIError {
            XCTAssertEqual(error.code, .checksumMismatch)
        }
        do {
            _ = try await c.download(DownloadRequest(url: URL(string: "http://cdn.example.com/x")!, expectedSHA256: nil, destination: dir.appendingPathComponent("x")))
            XCTFail("plain http must be refused")
        } catch let error as APIError {
            XCTAssertEqual(error.code, .invalidResponse)
        }
        XCTAssertEqual(t.count, 2)
    }
}
