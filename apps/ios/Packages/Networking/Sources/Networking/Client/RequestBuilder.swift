import Foundation
import Core
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif

/// Who is calling and for which clinic. Built by the Auth session for each call.
public struct RequestContext: Sendable, Equatable {
    public var accessToken: String?
    /// UUID generated per installation, kept in the Keychain (contracts.md §3).
    public var deviceId: String
    public var organizationId: OrganizationID?
    public var clinicId: ClinicID?
    /// "pt-BR", "en" or "es".
    public var locale: String
    public var appVersion: String

    public init(accessToken: String?, deviceId: String, organizationId: OrganizationID?, clinicId: ClinicID?,
                locale: String, appVersion: String) {
        self.accessToken = accessToken
        self.deviceId = deviceId
        self.organizationId = organizationId
        self.clinicId = clinicId
        self.locale = locale
        self.appVersion = appVersion
    }
}

public protocol RequestContextProvider: Sendable {
    /// The current context. With `refreshingIfNeeded`, an access token about to
    /// expire is refreshed first (never for the sign-in and refresh calls
    /// themselves). Signed out: a context without a token.
    func requestContext(refreshingIfNeeded: Bool) async throws -> RequestContext

    /// The server refused `rejectedAccessToken` (expired early, or the session was revoked):
    /// refresh unless a newer token already replaced it. Returns true when a newer token is
    /// available; throws when the session is over (the provider signs the user out).
    func refreshAfterRejection(of rejectedAccessToken: String?) async throws -> Bool
}

public extension RequestContextProvider {
    func refreshAfterRejection(of rejectedAccessToken: String?) async throws -> Bool { false }
}

/// Builds `URLRequest`s exactly as contracts.md §3 specifies. Used by the real
/// client (build 5B); fully implemented and tested now so the wire format is
/// fixed before the client exists.
public struct HTTPRequestBuilder: Sendable {
    public let baseURL: URL

    public init(baseURL: URL) {
        self.baseURL = baseURL
    }

    public enum BuildError: Error, Equatable {
        case missingAccessToken
        case missingTenant
        case missingIdempotencyKey
        case invalidPath(String)
    }

    public func build<E: Endpoint>(_ endpoint: E, context: RequestContext, options: RequestOptions) throws -> URLRequest {
        guard endpoint.path.hasPrefix("/"), !endpoint.path.contains(".."), !endpoint.path.contains("//") else {
            throw BuildError.invalidPath(endpoint.path)
        }
        var components = URLComponents(url: baseURL.appendingPathComponent("v1"), resolvingAgainstBaseURL: false)!
        components.percentEncodedPath = components.percentEncodedPath + Self.encodePath(endpoint.path)
        if !endpoint.query.isEmpty {
            components.queryItems = endpoint.query
        }
        var request = URLRequest(url: components.url!)
        request.httpMethod = endpoint.method.rawValue
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        request.setValue(context.locale, forHTTPHeaderField: "Accept-Language")
        request.setValue(context.deviceId, forHTTPHeaderField: "X-Device-Id")
        request.setValue("ios/\(context.appVersion)", forHTTPHeaderField: "X-Client")

        if endpoint.requiresAuth {
            guard let token = context.accessToken, !token.isEmpty else { throw BuildError.missingAccessToken }
            request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        }
        if endpoint.requiresTenant {
            guard let org = context.organizationId, let clinic = context.clinicId else { throw BuildError.missingTenant }
            request.setValue(org.rawValue, forHTTPHeaderField: "X-Org-Id")
            request.setValue(clinic.rawValue, forHTTPHeaderField: "X-Clinic-Id")
        }
        if endpoint.isMutation {
            guard let key = options.idempotencyKey, !key.isEmpty else { throw BuildError.missingIdempotencyKey }
            request.setValue(key, forHTTPHeaderField: "Idempotency-Key")
        }
        if let body = endpoint.body {
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            request.httpBody = try JSONCoding.makeEncoder().encode(body)
        }
        return request
    }

    /// Decodes a response body, mapping the error envelope to `APIError`.
    public static func decode<R: Decodable>(_ type: R.Type, data: Data, status: Int) throws -> R {
        if (200...299).contains(status) {
            if R.self == EmptyResponse.self, data.isEmpty {
                return EmptyResponse() as! R
            }
            do {
                return try JSONCoding.makeDecoder().decode(R.self, from: data)
            } catch {
                // The body does not match the contract: keep why (for logs and diagnostics), never the body itself.
                var err = APIError.client(.invalidResponse)
                err.details = .string(String(describing: error))
                err.httpStatus = status
                throw err
            }
        }
        if let envelope = try? JSONCoding.makeDecoder().decode(APIErrorEnvelope.self, from: data) {
            throw APIError(envelope: envelope, httpStatus: status)
        }
        var err = APIError.client(.invalidResponse)
        err.httpStatus = status
        throw err
    }

    static func encodePath(_ path: String) -> String {
        path.split(separator: "/", omittingEmptySubsequences: false).map {
            String($0).addingPercentEncoding(withAllowedCharacters: .urlPathAllowed.subtracting(CharacterSet(charactersIn: "/?#"))) ?? String($0)
        }.joined(separator: "/")
    }
}
