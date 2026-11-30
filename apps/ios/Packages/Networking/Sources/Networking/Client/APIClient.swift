import Foundation
import Core

/// HTTP methods used by the API.
public enum HTTPMethod: String, Sendable {
    case get = "GET", post = "POST", put = "PUT", patch = "PATCH", delete = "DELETE"
}

/// A typed description of one API operation (contracts.md §3: REST under `/v1`,
/// JSON, keyset pagination, `Idempotency-Key` on mutations). The same values drive
/// the request builder of the real client and the routing of the mock.
public protocol Endpoint: Sendable {
    associatedtype Response: Decodable & Sendable
    associatedtype Body: Encodable & Sendable = EmptyBody

    /// Stable operation id from the action registry ("scans.uploads.create").
    var operationId: String { get }
    var method: HTTPMethod { get }
    /// Path below `/v1`, beginning with "/".
    var path: String { get }
    var query: [URLQueryItem] { get }
    var body: Body? { get }
    /// False only for sign-in and token refresh.
    var requiresAuth: Bool { get }
    /// Whether the call needs the clinic tenant headers.
    var requiresTenant: Bool { get }
    /// Whether the server may charge for the call (AI, messages, 3D). Such calls
    /// are only ever made from an explicit user action.
    var incursCost: Bool { get }
}

public extension Endpoint {
    var query: [URLQueryItem] { [] }
    var requiresAuth: Bool { true }
    var requiresTenant: Bool { true }
    var incursCost: Bool { false }
    var isMutation: Bool { method != .get }
}

public extension Endpoint where Body == EmptyBody {
    var body: EmptyBody? { nil }
}

public struct EmptyBody: Codable, Sendable, Equatable {
    public init() {}
}

/// Responses with no content.
public struct EmptyResponse: Codable, Sendable, Equatable {
    public init() {}
}

/// Per-call options.
public struct RequestOptions: Sendable, Equatable {
    /// Required for every mutation; retried mutations reuse the same key so the
    /// server applies them once.
    public var idempotencyKey: String?

    public init(idempotencyKey: String? = nil) {
        self.idempotencyKey = idempotencyKey
    }

    public static let none = RequestOptions()
}

/// Keyset page (contracts.md §3).
public struct Page<Item: Codable & Sendable>: Codable, Sendable {
    public var items: [Item]
    public var nextCursor: String?

    public init(items: [Item], nextCursor: String?) {
        self.items = items
        self.nextCursor = nextCursor
    }
}

/// One part of a multi-part upload, read from a file on disk so the real client
/// can hand it to a background `URLSession` upload task.
public struct UploadPartRequest: Sendable, Equatable {
    public var uploadId: UploadID
    /// 1-based.
    public var partNumber: Int
    public var fileURL: URL
    public var offset: Int64
    public var length: Int64
    public var sha256: String

    public init(uploadId: UploadID, partNumber: Int, fileURL: URL, offset: Int64, length: Int64, sha256: String) {
        self.uploadId = uploadId
        self.partNumber = partNumber
        self.fileURL = fileURL
        self.offset = offset
        self.length = length
        self.sha256 = sha256
    }
}

public struct UploadPartReceipt: Codable, Sendable, Equatable {
    public var partNumber: Int
    public var etag: String
    public var sha256: String

    public init(partNumber: Int, etag: String, sha256: String) {
        self.partNumber = partNumber
        self.etag = etag
        self.sha256 = sha256
    }
}

/// A file to fetch from a short-lived signed URL (e.g. an anatomy layer pack).
public struct DownloadRequest: Sendable, Equatable {
    public var url: URL
    /// Lower-case hex SHA-256 the file must match.
    public var expectedSHA256: String?
    public var destination: URL

    public init(url: URL, expectedSHA256: String?, destination: URL) {
        self.url = url
        self.expectedSHA256 = expectedSHA256
        self.destination = destination
    }
}

/// The app's only door to the server. The mock implements it today; the real
/// URLSession client (build 5B) implements it against `/v1`.
public protocol APIClient: Sendable {
    /// Sends one operation and decodes its response. Throws `APIError`.
    func send<E: Endpoint>(_ endpoint: E, options: RequestOptions) async throws -> E.Response

    /// Uploads one part of a multi-part upload. Throws `APIError`.
    func uploadPart(_ part: UploadPartRequest) async throws -> UploadPartReceipt

    /// Downloads a file to `destination`, verifying its checksum. Throws `APIError`.
    func download(_ request: DownloadRequest) async throws -> URL
}

public extension APIClient {
    func send<E: Endpoint>(_ endpoint: E) async throws -> E.Response {
        try await send(endpoint, options: .none)
    }
}
