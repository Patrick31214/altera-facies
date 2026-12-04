import Foundation
import Core
import Networking

/// What is kept between launches. Tokens live in the Keychain only.
public struct StoredSession: Codable, Sendable, Equatable {
    public var tokens: TokenPair
    public var user: UserProfile
    public var memberships: [ClinicMembership]
    public var selectedClinicId: ClinicID?

    public var selectedMembership: ClinicMembership? {
        memberships.first { $0.clinicId == selectedClinicId } ?? (memberships.count == 1 ? memberships.first : nil)
    }
}

public enum SessionEvent: Sendable, Equatable {
    case signedIn
    case clinicChanged(ClinicID)
    /// The server ended the session (refresh rejected, account locked…).
    case signedOut(reason: SignOutReason)
}

public enum SignOutReason: String, Sendable, Equatable {
    case userInitiated
    case sessionExpired
}

/// Owns the tokens. Provides the request context to the API client and keeps
/// access tokens fresh with a single in-flight refresh (rotation: every refresh
/// returns a new refresh token, and the old one is never reused).
public actor SessionManager: RequestContextProvider {
    public static let sessionKey = "session"
    /// Refresh this long before the access token expires.
    public static let refreshLeeway: TimeInterval = 60

    private let secrets: any SecretStore
    private let clock: any AppClock
    private let deviceId: String
    private let locale: String
    private let appVersion: String
    private var api: (any APIClient)?
    private var session: StoredSession?
    private var refreshTask: Task<TokenPair, any Error>?
    private var listeners: [UUID: AsyncStream<SessionEvent>.Continuation] = [:]
    private let log = AppLogger(category: "auth")

    public init(secrets: any SecretStore, clock: any AppClock = SystemClock(), locale: String, appVersion: String) throws {
        self.secrets = secrets
        self.clock = clock
        self.locale = locale
        self.appVersion = appVersion
        self.deviceId = try DeviceIdentity.deviceId(in: secrets)
        if let data = try secrets.data(for: Self.sessionKey) {
            session = try? JSONCoding.makeDecoder().decode(StoredSession.self, from: data)
        }
    }

    /// The API client is attached after both are created (they reference each other).
    public func attach(api: any APIClient) {
        self.api = api
    }

    public nonisolated var installationDeviceId: String { deviceId }

    public var current: StoredSession? { session }

    public var isSignedIn: Bool {
        guard let session else { return false }
        return session.tokens.refreshTokenExpiresAt > clock.now()
    }

    public func events() -> AsyncStream<SessionEvent> {
        let id = UUID()
        let (stream, continuation) = AsyncStream<SessionEvent>.makeStream()
        listeners[id] = continuation
        continuation.onTermination = { [weak self] _ in Task { await self?.removeListener(id) } }
        return stream
    }

    private func removeListener(_ id: UUID) { listeners[id] = nil }
    private func emit(_ e: SessionEvent) { listeners.values.forEach { $0.yield(e) } }

    // MARK: RequestContextProvider

    public func requestContext(refreshingIfNeeded: Bool) async throws -> RequestContext {
        if refreshingIfNeeded, let s = session, s.tokens.accessTokenExpiresAt.timeIntervalSince(clock.now()) < Self.refreshLeeway {
            _ = try await refresh()
        }
        let membership = session?.selectedMembership
        return RequestContext(accessToken: session?.tokens.accessToken, deviceId: deviceId,
                              organizationId: membership?.organizationId, clinicId: membership?.clinicId,
                              locale: locale, appVersion: appVersion)
    }

    /// The server refused an access token. When the tokens were already rotated since that call
    /// started (several calls refused together), the newer token is used without another refresh;
    /// otherwise the tokens are refreshed once (shared by every caller). A refused refresh signs the
    /// person out: the session was ended on the server (expired, revoked, or signed out elsewhere).
    public func refreshAfterRejection(of rejectedAccessToken: String?) async throws -> Bool {
        guard let current = session?.tokens.accessToken else { return false }
        if let rejectedAccessToken, rejectedAccessToken != current { return true }
        _ = try await refresh()
        return true
    }

    /// Refreshes once even when many calls need it at the same time.
    @discardableResult
    public func refresh() async throws -> TokenPair {
        if let refreshTask { return try await refreshTask.value }
        guard let api, let refreshToken = session?.tokens.refreshToken else {
            throw APIError(code: .unauthenticated, message: L10n.tr("auth.error.session_expired"))
        }
        // The task applies the result inside the actor before any waiting caller
        // resumes, so every caller sees the rotated tokens.
        let task = Task<TokenPair, any Error> { [weak self] in
            do {
                let tokens = try await api.send(API.Auth.Refresh(refreshToken: refreshToken), options: RequestOptions(idempotencyKey: UUID().uuidString))
                try await self?.apply(tokens)
                return tokens
            } catch let error as APIError where error.requiresSignIn {
                await self?.expire()
                throw error
            }
        }
        refreshTask = task
        defer { refreshTask = nil }
        return try await task.value
    }

    private func apply(_ tokens: TokenPair) throws {
        guard var s = session else { return }
        s.tokens = tokens
        try persist(s)
    }

    private func expire() {
        log.notice("Refresh rejected; signing out")
        try? clear()
        emit(.signedOut(reason: .sessionExpired))
    }

    // MARK: Lifecycle

    public func establish(_ result: SignInResult) throws {
        let selected = result.memberships.count == 1 ? result.memberships.first?.clinicId : nil
        try persist(StoredSession(tokens: result.tokens, user: result.user, memberships: result.memberships, selectedClinicId: selected))
        emit(.signedIn)
    }

    public func selectClinic(_ id: ClinicID) throws {
        guard var s = session, s.memberships.contains(where: { $0.clinicId == id }) else { return }
        s.selectedClinicId = id
        try persist(s)
        emit(.clinicChanged(id))
    }

    /// Refreshes the profile and memberships (permissions may have changed).
    public func reloadProfile() async throws {
        guard let api else { return }
        let me = try await api.send(API.Auth.Me())
        guard var s = session else { return }
        s.user = me.user
        s.memberships = me.memberships
        if let selected = s.selectedClinicId, !me.memberships.contains(where: { $0.clinicId == selected }) {
            s.selectedClinicId = me.memberships.count == 1 ? me.memberships.first?.clinicId : nil
        }
        try persist(s)
    }

    public func signOut() async {
        if let api, let token = session?.tokens.refreshToken {
            _ = try? await api.send(API.Auth.SignOut(refreshToken: token), options: RequestOptions(idempotencyKey: UUID().uuidString))
        }
        try? clear()
        emit(.signedOut(reason: .userInitiated))
    }

    private func persist(_ s: StoredSession) throws {
        session = s
        try secrets.set(JSONCoding.makeEncoder().encode(s), for: Self.sessionKey)
    }

    private func clear() throws {
        session = nil
        try secrets.remove(Self.sessionKey)
    }
}
