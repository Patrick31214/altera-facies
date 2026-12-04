import Foundation
import Core
import Networking

/// The complete development implementation of `APIClient`. It behaves like the
/// server contract says: bearer tokens with 15-minute lifetime and rotating,
/// device-bound refresh tokens; tenant headers checked against memberships;
/// default-deny permissions per operation; mandatory idempotency keys on
/// mutations with replay; keyset pages; the error envelope; AI proposals that
/// execute only on confirmation. Requests and responses go through JSON, so the
/// wire format is exercised exactly as with the real client.
public final class MockAPIClient: APIClient, @unchecked Sendable {
    public struct Configuration: Sendable {
        /// Simulated network latency per call.
        public var latency: Double
        /// Simulated latency per uploaded MiB.
        public var uploadSecondsPerMiB: Double
        public init(latency: Double = 0.25, uploadSecondsPerMiB: Double = 0.15) {
            self.latency = latency
            self.uploadSecondsPerMiB = uploadSecondsPerMiB
        }
        public static let instant = Configuration(latency: 0, uploadSecondsPerMiB: 0)
    }

    public let server: MockServer
    private let configuration: Configuration
    private let state = LockIsolated<(offline: Bool, provider: (any RequestContextProvider)?, failures: [String: [(skip: Int, error: APIError)]])>((false, nil, [:]))

    public init(configuration: Configuration = Configuration(), clock: any AppClock = SystemClock()) {
        self.configuration = configuration
        self.server = MockServer(clock: clock)
    }

    /// The auth session provides tokens and tenant headers, as it will for the
    /// real client.
    public func attach(contextProvider: any RequestContextProvider) {
        state.withLock { $0.provider = contextProvider }
    }

    public func setOffline(_ offline: Bool) {
        state.withLock { $0.offline = offline }
    }

    /// Makes a later call of `operationId` fail with `error` (tests, UI tests):
    /// the next one, or the one after `afterSuccesses` successful calls.
    public func failNext(_ operationId: String, with error: APIError, afterSuccesses: Int = 0) {
        state.withLock { $0.failures[operationId, default: []].append((afterSuccesses, error)) }
    }

    private func preflight(_ operationId: String, refreshing: Bool = true) async throws -> RequestContext? {
        if configuration.latency > 0 {
            try? await Task.sleep(nanoseconds: UInt64(configuration.latency * 1_000_000_000))
        }
        let (offline, provider, injected) = state.withLock { s -> (Bool, (any RequestContextProvider)?, APIError?) in
            var err: APIError?
            if var list = s.failures[operationId], !list.isEmpty {
                if list[0].skip > 0 {
                    list[0].skip -= 1
                } else {
                    err = list.removeFirst().error
                }
                s.failures[operationId] = list
            }
            return (s.offline, s.provider, err)
        }
        if offline { throw APIError.client(.offline) }
        if let injected { throw injected }
        return try await provider?.requestContext(refreshingIfNeeded: refreshing)
    }

    public func send<E: Endpoint>(_ endpoint: E, options: RequestOptions) async throws -> E.Response {
        let context = try await preflight(endpoint.operationId, refreshing: endpoint.requiresAuth)
        let body = try endpoint.body.map { try JSONCoding.makeEncoder().encode($0) }
        let request = MockServer.Request(operationId: endpoint.operationId, method: endpoint.method.rawValue, path: endpoint.path,
                                         query: Dictionary(endpoint.query.compactMap { q in q.value.map { (q.name, $0) } }, uniquingKeysWith: { a, _ in a }),
                                         body: body, idempotencyKey: options.idempotencyKey, context: context,
                                         requiresAuth: endpoint.requiresAuth, requiresTenant: endpoint.requiresTenant, isMutation: endpoint.isMutation)
        let (status, data) = await server.handle(request)
        return try HTTPRequestBuilder.decode(E.Response.self, data: data, status: status)
    }

    public func uploadPart(_ part: UploadPartRequest) async throws -> UploadPartReceipt {
        let context = try await preflight("uploads.parts.put")
        let handle = try FileHandle(forReadingFrom: part.fileURL)
        defer { try? handle.close() }
        try handle.seek(toOffset: UInt64(part.offset))
        let data = try handle.read(upToCount: Int(part.length)) ?? Data()
        if configuration.uploadSecondsPerMiB > 0 {
            try? await Task.sleep(nanoseconds: UInt64(Double(data.count) / 1_048_576 * configuration.uploadSecondsPerMiB * 1_000_000_000))
        }
        let (status, response) = await server.putPart(uploadId: part.uploadId, partNumber: part.partNumber, data: data,
                                                       declaredSHA256: part.sha256, context: context)
        return try HTTPRequestBuilder.decode(UploadPartReceipt.self, data: response, status: status)
    }

    public func download(_ request: DownloadRequest) async throws -> URL {
        _ = try await preflight("downloads.get")
        guard let data = await server.downloadable(request.url) else {
            throw APIError(code: .notFound, message: L10n.tr("error.not_found"), httpStatus: 404)
        }
        if let expected = request.expectedSHA256, SHA256Hasher.hex(data) != expected.lowercased() {
            throw APIError(code: .checksumMismatch, message: L10n.tr("upload.error.checksum"))
        }
        try FileManager.default.createDirectory(at: request.destination.deletingLastPathComponent(), withIntermediateDirectories: true)
        try data.write(to: request.destination, options: .atomic)
        return request.destination
    }
}

/// The in-memory server behind `MockAPIClient`.
public actor MockServer {
    public struct Request: Sendable {
        var operationId: String
        var method: String
        var path: String
        var query: [String: String]
        var body: Data?
        var idempotencyKey: String?
        var context: RequestContext?
        var requiresAuth: Bool
        var requiresTenant: Bool
        var isMutation: Bool
    }

    struct AccessToken { var userId: UserID; var expiresAt: Date }
    struct RefreshToken { var userId: UserID; var deviceId: String?; var family: String; var expiresAt: Date; var used: Bool }
    struct Challenge { var userId: UserID; var expiresAt: Date; var failures: Int; var enrollmentSecret: String? }
    struct PendingUpload { var session: UploadSession; var kind: UploadKind; var byteSize: Int64; var sha256: String; var parts: [Int: Data]; var completed: CompletedUpload? }

    private let clock: any AppClock
    private var accounts: [DevelopmentSeed.Account]
    private var accessTokens: [String: AccessToken] = [:]
    private var refreshTokens: [String: RefreshToken] = [:]
    private var challenges: [String: Challenge] = [:]
    private var idempotent: [String: (Int, Data)] = [:]
    private var uploads: [String: PendingUpload] = [:]
    private var media: [String: UploadKind] = [:]
    /// Scripted answers of the server's file check (tests); empty means the file is available at once.
    private var scriptedFileChecks: [UploadedFileCheck.Status] = []
    public private(set) var fileCheckCalls = 0

    /// The next file checks answer these statuses in order (tests of the upload service).
    public func scriptFileChecks(_ statuses: [UploadedFileCheck.Status]) { scriptedFileChecks = statuses }
    /// Reconstructions started from scans, with their start time (they progress with the clock).
    private var reconstructions: [String: Date] = [:]
    private var proposals: [String: AIProposal] = [:]
    private var stock: [StockLot]
    private var consents: [String: [ConsentRecord]] = [:]
    private var incidents: [String: IncidentHeader] = [:]
    /// Each account's notifications (seeded on first read).
    private var notifications: [String: [AppNotification]] = [:]
    private var incidentEvents: [String: [String: IncidentEvent]] = [:]
    private var records: [String: ClinicalRecordDraft] = [:]
    private var sentMedia: [(PatientID, String)] = []
    private var downloads: [URL: Data] = [:]
    private let ids: UUIDv7Generator

    public init(clock: any AppClock) {
        self.clock = clock
        self.accounts = DevelopmentSeed.accounts()
        self.stock = DevelopmentSeed.stock(now: clock.now())
        self.ids = UUIDv7Generator(clock: clock)
    }

    // MARK: Inspection (tests)

    /// Makes a file downloadable (tests of the layer-pack installer).
    public func registerDownload(_ url: URL, data: Data) { downloads[url] = data }
    func downloadable(_ url: URL) -> Data? { downloads[url] }

    public func recordedIncidentEvents(_ id: IncidentID) -> [IncidentEvent] {
        (incidentEvents[id.rawValue] ?? [:]).values.sorted { ($0.occurredAt, $0.id) < ($1.occurredAt, $1.id) }
    }
    public func incident(_ id: IncidentID) -> IncidentHeader? { incidents[id.rawValue] }
    public func createdRecords() -> [ClinicalRecordDraft] { Array(records.values) }
    public func currentStock() -> [StockLot] { stock }
    public func mediaSent() -> [String] { sentMedia.map(\.1) }
    public func storedUploadBytes(_ objectId: String) -> Int64? {
        uploads.values.first { $0.completed?.objectId == objectId }.map { $0.byteSize }
    }
    public func expireAccessTokens() {
        for k in accessTokens.keys { accessTokens[k]?.expiresAt = clock.now().addingTimeInterval(-1) }
    }
    public func expireUpload(_ id: UploadID) {
        uploads[id.rawValue]?.session.expiresAt = clock.now().addingTimeInterval(-1)
    }

    // MARK: Dispatch

    func handle(_ r: Request) -> (Int, Data) {
        do {
            if r.isMutation {
                guard let key = r.idempotencyKey, !key.isEmpty else {
                    throw Self.error(400, "validation_failed", "A chave de idempotência é obrigatória.")
                }
                let scoped = "\(r.operationId)|\(r.path)|\(key)"
                if let cached = idempotent[scoped] { return cached }
                let result = try route(r)
                let response = (200, try JSONCoding.makeEncoder().encode(result))
                idempotent[scoped] = response
                return response
            }
            return (200, try JSONCoding.makeEncoder().encode(try route(r)))
        } catch let e as HTTPFailure {
            return (e.status, (try? JSONCoding.makeEncoder().encode(e.envelope)) ?? Data())
        } catch {
            let env = APIErrorEnvelope(code: "internal_error", message: "Erro interno.", requestId: requestId())
            return (500, (try? JSONCoding.makeEncoder().encode(env)) ?? Data())
        }
    }

    struct HTTPFailure: Error { var status: Int; var envelope: APIErrorEnvelope }

    static func error(_ status: Int, _ code: String, _ message: String, details: JSONValue? = nil) -> HTTPFailure {
        HTTPFailure(status: status, envelope: APIErrorEnvelope(code: code, message: message, details: details, requestId: "req_mock"))
    }

    private func requestId() -> String { "req_" + ids.next().uuidString.lowercased().prefix(13) }

    private func decode<T: Decodable>(_ type: T.Type, _ r: Request) throws -> T {
        guard let body = r.body, let value = try? JSONCoding.makeDecoder().decode(T.self, from: body) else {
            throw Self.error(400, "validation_failed", "Dados inválidos.")
        }
        return value
    }

    private func segment(_ r: Request, _ index: Int) -> String {
        let parts = r.path.split(separator: "/").map(String.init)
        return index < parts.count ? parts[index] : ""
    }

    // MARK: Auth helpers

    private func authenticate(_ r: Request) throws -> (DevelopmentSeed.Account, ClinicMembership?) {
        guard let token = r.context?.accessToken, let access = accessTokens[token] else {
            throw Self.error(401, "unauthenticated", "Sessão expirada. Entre novamente.")
        }
        guard access.expiresAt > clock.now() else {
            throw Self.error(401, "invalid_token", "Token expirado.")
        }
        guard let account = accounts.first(where: { $0.user.id == access.userId }) else {
            throw Self.error(401, "unauthenticated", "Sessão expirada. Entre novamente.")
        }
        guard r.requiresTenant else { return (account, nil) }
        guard let org = r.context?.organizationId, let clinic = r.context?.clinicId,
              let membership = account.memberships.first(where: { $0.organizationId == org && $0.clinicId == clinic }) else {
            throw Self.error(403, "permission_denied", "Você não tem acesso a esta clínica.")
        }
        return (account, membership)
    }

    private func require(_ permission: Permission, _ membership: ClinicMembership?) throws {
        guard membership?.permissions.allows(permission) == true else {
            throw Self.error(403, "permission_denied", "Você não tem permissão para esta ação.", details: .object(["permission": .string(permission.rawValue)]))
        }
    }

    private func issueTokens(for userId: UserID, deviceId: String?, family: String? = nil) -> TokenPair {
        let now = clock.now()
        let access = "at_" + ids.next().uuidString.lowercased()
        let refresh = "rt_" + ids.next().uuidString.lowercased()
        accessTokens[access] = AccessToken(userId: userId, expiresAt: now.addingTimeInterval(15 * 60))
        refreshTokens[refresh] = RefreshToken(userId: userId, deviceId: deviceId, family: family ?? ids.next().uuidString,
                                              expiresAt: now.addingTimeInterval(30 * 86_400), used: false)
        return TokenPair(accessToken: access, accessTokenExpiresAt: now.addingTimeInterval(15 * 60),
                         refreshToken: refresh, refreshTokenExpiresAt: now.addingTimeInterval(30 * 86_400))
    }

    private func challenge(_ id: String) throws -> Challenge {
        guard let c = challenges[id] else { throw Self.error(400, "challenge_expired", "A verificação expirou. Entre novamente.") }
        guard c.expiresAt > clock.now() else {
            challenges[id] = nil
            throw Self.error(400, "challenge_expired", "A verificação expirou. Entre novamente.")
        }
        guard c.failures < 5 else { throw Self.error(429, "rate_limited", "Muitas tentativas. Aguarde alguns minutos.") }
        return c
    }

    private func completeSignIn(challengeId: String, userId: UserID, r: Request, recoveryCodes: [String]? = nil, remaining: Int? = nil) -> SignInResult {
        challenges[challengeId] = nil
        let account = accounts.first { $0.user.id == userId }!
        return SignInResult(tokens: issueTokens(for: userId, deviceId: r.context?.deviceId), user: account.user,
                            memberships: account.memberships, recoveryCodes: recoveryCodes, remainingRecoveryCodes: remaining)
    }

    private func failCode(_ challengeId: String) -> HTTPFailure {
        challenges[challengeId]?.failures += 1
        return Self.error(400, "invalid_code", "Código inválido.")
    }

    // MARK: Routes

    private func notificationsOf(_ user: UserID) -> [AppNotification] {
        if let existing = notifications[user.rawValue] { return existing }
        let now = clock.now()
        let reconstruction = "dev-reconstruction-1"
        reconstructions[reconstruction] = now.addingTimeInterval(-3600)
        let seeded = [
            AppNotification(id: "dev-notification-1", category: "face3d.reconstruction_finished", priority: .normal,
                            title: "O rosto 3D está pronto", body: nil, link: "/estudio-3d?reconstrucao=\(reconstruction)",
                            readAt: nil, createdAt: now.addingTimeInterval(-1800)),
            AppNotification(id: "dev-notification-2", category: "agenda.reminder", priority: .low,
                            title: "Sua agenda de hoje está pronta", body: "Abra o app para ver as sessões.", link: "/agenda",
                            readAt: now.addingTimeInterval(-7000), createdAt: now.addingTimeInterval(-7200)),
        ]
        notifications[user.rawValue] = seeded
        return seeded
    }

    /// A development reconstruction: queued for a second, then the engine's stages, done after six seconds.
    static func reconstruction(id: String, elapsed: TimeInterval, includeHead: Bool, now: Date) -> ReconstructionStatus {
        let stages = ["reading_package", "fusion", "registration", "non_rigid", "detail", "accuracy"]
        if elapsed < 1 {
            return ReconstructionStatus(id: id, state: .queued, stage: "queued", progress: 0, fidelity: nil, accuracyMm: nil, errorCode: nil, head: nil)
        }
        if elapsed < 6 {
            let fraction = (elapsed - 1) / 5
            let stage = stages[min(stages.count - 1, Int(fraction * Double(stages.count)))]
            return ReconstructionStatus(id: id, state: .running, stage: stage, progress: (fraction * 100).rounded() / 100,
                                        fidelity: nil, accuracyMm: nil, errorCode: nil, head: nil)
        }
        let head = includeHead
            ? ReconstructionStatus.Head(fidelity: "truedepth", accuracyMm: 0.8, headUrl: "https://files.invalid/\(id)/head.glb", urlsExpireAt: now.addingTimeInterval(300))
            : nil
        return ReconstructionStatus(id: id, state: .succeeded, stage: "done", progress: 1, fidelity: "truedepth", accuracyMm: 0.8, errorCode: nil, head: head)
    }

    private func route(_ r: Request) throws -> any Encodable {
        switch r.operationId {
        case "auth.sign_in":
            struct B: Decodable { var email: String; var password: String }
            let b = try decode(B.self, r)
            guard let index = accounts.firstIndex(where: { $0.user.email.lowercased() == b.email.lowercased().trimmingCharacters(in: .whitespaces) }),
                  accounts[index].password == b.password else {
                throw Self.error(401, "invalid_credentials", "E-mail ou senha incorretos.")
            }
            let account = accounts[index]
            let id = "ch_" + ids.next().uuidString.lowercased()
            let expires = clock.now().addingTimeInterval(5 * 60)
            if let _ = account.totpSecret {
                challenges[id] = Challenge(userId: account.user.id, expiresAt: expires, failures: 0, enrollmentSecret: nil)
                var methods: [SecondFactorMethod] = [.totp]
                if !account.passkeyCredentialIds.isEmpty { methods.append(.passkey) }
                methods.append(.recoveryCode)
                return SignInChallenge(status: .secondFactorRequired, challengeId: id, methods: methods, enrollment: nil, expiresAt: expires)
            }
            var random = SystemRandomNumberGenerator()
            let secret = Base32.encode((0..<20).map { _ in UInt8.random(in: 0...255, using: &random) })
            challenges[id] = Challenge(userId: account.user.id, expiresAt: expires.addingTimeInterval(10 * 60), failures: 0, enrollmentSecret: secret)
            let label = account.user.email.addingPercentEncoding(withAllowedCharacters: .alphanumerics) ?? "conta"
            return SignInChallenge(status: .enrollmentRequired, challengeId: id, methods: [.totp],
                                   enrollment: TOTPEnrollment(secret: secret, otpauthURI: "otpauth://totp/\(label)?secret=\(secret)&digits=6&period=30"),
                                   expiresAt: expires.addingTimeInterval(10 * 60))

        case "auth.totp.verify":
            struct B: Decodable { var challengeId: String; var code: String }
            let b = try decode(B.self, r)
            let c = try challenge(b.challengeId)
            guard let secret = accounts.first(where: { $0.user.id == c.userId })?.totpSecret,
                  TOTP.verify(b.code, secretBase32: secret, at: clock.now()) else { throw failCode(b.challengeId) }
            return completeSignIn(challengeId: b.challengeId, userId: c.userId, r: r)

        case "auth.totp.enroll":
            struct B: Decodable { var challengeId: String; var code: String }
            let b = try decode(B.self, r)
            let c = try challenge(b.challengeId)
            guard let secret = c.enrollmentSecret, TOTP.verify(b.code, secretBase32: secret, at: clock.now()) else { throw failCode(b.challengeId) }
            // Twelve characters in three groups, as the server issues them (XXXX-XXXX-XXXX).
            let codes = (0..<10).map { _ in Array(String(ids.next().uuidString.replacingOccurrences(of: "-", with: "").suffix(12)).uppercased()) }
                .map { "\(String($0[0..<4]))-\(String($0[4..<8]))-\(String($0[8..<12]))" }
            if let i = accounts.firstIndex(where: { $0.user.id == c.userId }) {
                accounts[i].totpSecret = secret
                accounts[i].recoveryCodes = codes
            }
            return completeSignIn(challengeId: b.challengeId, userId: c.userId, r: r, recoveryCodes: codes)

        case "auth.recovery_code.verify":
            struct B: Decodable { var challengeId: String; var code: String }
            let b = try decode(B.self, r)
            let c = try challenge(b.challengeId)
            let normalized = b.code.uppercased().filter { $0.isLetter || $0.isNumber }
            guard let i = accounts.firstIndex(where: { $0.user.id == c.userId }),
                  let k = accounts[i].recoveryCodes.firstIndex(where: { $0.filter { $0 != "-" } == normalized }) else { throw failCode(b.challengeId) }
            accounts[i].recoveryCodes.remove(at: k)
            return completeSignIn(challengeId: b.challengeId, userId: c.userId, r: r, remaining: accounts[i].recoveryCodes.count)

        case "auth.passkey.options":
            struct B: Decodable { var challengeId: String }
            let b = try decode(B.self, r)
            let c = try challenge(b.challengeId)
            let account = accounts.first { $0.user.id == c.userId }!
            guard !account.passkeyCredentialIds.isEmpty else { throw Self.error(400, "validation_failed", "Nenhuma passkey cadastrada.") }
            let challengeBytes = Data(ids.next().uuidString.utf8).base64EncodedString()
                .replacingOccurrences(of: "+", with: "-").replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: "=", with: "")
            return PasskeyAssertionOptions(challenge: challengeBytes, relyingPartyId: "app.example.invalid",
                                           allowCredentialIds: account.passkeyCredentialIds, timeoutMs: 60_000)

        case "auth.passkey.verify":
            struct B: Decodable { var challengeId: String; var assertion: PasskeyAssertion }
            let b = try decode(B.self, r)
            let c = try challenge(b.challengeId)
            let account = accounts.first { $0.user.id == c.userId }!
            guard account.passkeyCredentialIds.contains(b.assertion.credentialId), !b.assertion.signature.isEmpty else { throw failCode(b.challengeId) }
            return completeSignIn(challengeId: b.challengeId, userId: c.userId, r: r)

        case "auth.token.refresh":
            struct B: Decodable { var refreshToken: String }
            let b = try decode(B.self, r)
            guard let token = refreshTokens[b.refreshToken], token.expiresAt > clock.now() else {
                throw Self.error(401, "invalid_grant", "Sessão expirada. Entre novamente.")
            }
            if token.used {
                // Reuse of a rotated token: revoke the whole family.
                for (k, v) in refreshTokens where v.family == token.family { refreshTokens[k]?.used = true }
                throw Self.error(401, "invalid_grant", "Sessão expirada. Entre novamente.")
            }
            if let bound = token.deviceId, bound != r.context?.deviceId {
                throw Self.error(401, "invalid_grant", "Sessão expirada. Entre novamente.")
            }
            refreshTokens[b.refreshToken]?.used = true
            return issueTokens(for: token.userId, deviceId: token.deviceId, family: token.family)

        case "auth.sign_out":
            struct B: Decodable { var refreshToken: String }
            let b = try decode(B.self, r)
            _ = try authenticate(r)
            if let family = refreshTokens[b.refreshToken]?.family {
                for (k, v) in refreshTokens where v.family == family { refreshTokens[k]?.used = true }
            }
            if let token = r.context?.accessToken { accessTokens[token] = nil }
            return EmptyResponse()

        case "me.get":
            let (account, _) = try authenticate(r)
            return MeResponse(user: account.user, memberships: account.memberships)

        case "agenda.sessions.list":
            let (_, m) = try authenticate(r)
            try require(.agendaRead, m)
            guard segment(r, 1) == m?.clinicId.rawValue else { throw Self.error(403, "permission_denied", "Você não tem acesso a esta clínica.") }
            var cal = Calendar(identifier: .gregorian)
            cal.timeZone = Formatting.defaultTimeZone
            let comps = (r.query["date"] ?? "").split(separator: "-").compactMap { Int($0) }
            guard comps.count == 3, let day = cal.date(from: DateComponents(year: comps[0], month: comps[1], day: comps[2])) else {
                throw Self.error(400, "validation_failed", "Data inválida.")
            }
            let all = DevelopmentSeed.sessions(day: day, now: clock.now()).map(withConsents)
            let limit = min(100, max(1, Int(r.query["limit"] ?? "50") ?? 50))
            let start = r.query["cursor"].flatMap { c in all.firstIndex { $0.id.rawValue == c }.map { $0 + 1 } } ?? 0
            let slice = Array(all.dropFirst(start).prefix(limit))
            let next = start + slice.count < all.count ? slice.last?.id.rawValue : nil
            return Page(items: slice, nextCursor: next)

        case "sessions.get":
            let (_, m) = try authenticate(r)
            try require(.agendaRead, m)
            guard let s = findSession(SessionID(rawValue: segment(r, 1))) else { throw Self.error(404, "not_found", "Sessão não encontrada.") }
            return withConsents(s)

        case "consents.record":
            let (account, m) = try authenticate(r)
            try require(.consentRecord, m)
            struct B: Decodable { var purpose: ConsentPurpose }
            let b = try decode(B.self, r)
            let record = ConsentRecord(purpose: b.purpose, grantedAt: clock.now(), recordedBy: account.user.id)
            consents[segment(r, 1), default: []].append(record)
            return record

        case "uploads.create":
            let (_, m) = try authenticate(r)
            struct B: Decodable { var kind: UploadKind; var patientId: PatientID; var byteSize: Int64; var sha256: String; var contentType: String }
            let b = try decode(B.self, r)
            try require(permission(for: b.kind), m)
            if b.kind == .scanPackage {
                guard b.contentType == "application/vnd.afscan+zip" else { throw Self.error(400, "validation_failed", "Tipo de arquivo inválido.") }
                guard b.byteSize <= UploadService.maxPackageBytes else { throw Self.error(400, "validation_failed", "O pacote passa do limite de 150 MB.") }
            }
            if b.kind == .scanPackage || b.kind == .explanationVideo {
                let purpose: ConsentPurpose = b.kind == .scanPackage ? .faceCapture : .explanationVideo
                guard patientHasConsent(b.patientId, purpose) else {
                    throw Self.error(409, "consent_required", "O consentimento do paciente não está registrado.")
                }
            }
            let partSize: Int64 = 5 * 1024 * 1024
            let count = Int((b.byteSize + partSize - 1) / partSize)
            let session = UploadSession(uploadId: UploadID(ids.next()), partSize: partSize, partCount: max(1, count),
                                        expiresAt: clock.now().addingTimeInterval(24 * 3600))
            uploads[session.uploadId.rawValue] = PendingUpload(session: session, kind: b.kind, byteSize: b.byteSize, sha256: b.sha256, parts: [:], completed: nil)
            return session

        case "uploads.get":
            _ = try authenticate(r)
            guard let up = uploads[segment(r, 1)] else { throw Self.error(404, "not_found", "Envio não encontrado.") }
            let state: UploadStatus.State = up.completed != nil ? .completed : (up.session.expiresAt <= clock.now() ? .expired : .open)
            return UploadStatus(uploadId: up.session.uploadId, state: state,
                                receivedParts: up.parts.keys.sorted().map { UploadPartReceipt(partNumber: $0, etag: "etag-\($0)", sha256: SHA256Hasher.hex(up.parts[$0]!)) })

        case "uploads.file.get":
            _ = try authenticate(r)
            guard let up = uploads[segment(r, 1)], let done = up.completed else { throw Self.error(404, "not_found", "Envio não encontrado.") }
            // The demonstration server checks files instantly (unless a test scripted the answers).
            fileCheckCalls += 1
            let status = scriptedFileChecks.isEmpty ? .available : scriptedFileChecks.removeFirst()
            return UploadedFileCheck(uploadId: up.session.uploadId, objectId: done.objectId, kind: up.kind.rawValue, status: status,
                                     reason: status == .rejected ? "content_type_mismatch" : nil)

        case "uploads.complete":
            _ = try authenticate(r)
            guard var up = uploads[segment(r, 1)] else { throw Self.error(404, "not_found", "Envio não encontrado.") }
            if let done = up.completed { return done }
            guard up.session.expiresAt > clock.now() else { throw Self.error(410, "upload_expired", "O envio expirou.") }
            guard up.parts.count == up.session.partCount else { throw Self.error(400, "validation_failed", "Partes faltando.") }
            var hasher = SHA256Hasher()
            for n in 1...up.session.partCount { hasher.update(up.parts[n]!) }
            guard hasher.finalizeHex() == up.sha256 else { throw Self.error(400, "checksum_mismatch", "O arquivo chegou corrompido.") }
            let done = CompletedUpload(objectId: ids.next().uuidString.lowercased(), kind: up.kind, byteSize: up.byteSize)
            up.completed = done
            uploads[segment(r, 1)] = up
            media[done.objectId] = up.kind
            return done

        case "scans.process":
            let (_, m) = try authenticate(r)
            try require(.scanUpload, m)
            guard media[segment(r, 1)] == .scanPackage else { throw Self.error(404, "not_found", "Escaneamento não encontrado.") }
            let job = ScanProcessingJob(jobId: ids.next().uuidString.lowercased(), scanId: segment(r, 1), state: .queued, estimatedCost: Money(amountCents: 350))
            reconstructions[job.jobId] = clock.now()
            return job

        case "face3d.reconstruction.get":
            let (_, m) = try authenticate(r)
            try require(.reconstructionRead, m)
            guard let started = reconstructions[segment(r, 2)] else { throw Self.error(404, "not_found", "Reconstrução não encontrada.") }
            return Self.reconstruction(id: segment(r, 2), elapsed: clock.now().timeIntervalSince(started),
                                       includeHead: r.query["include"] == "head", now: clock.now())

        case "treatment_plans.points.list":
            let (_, m) = try authenticate(r)
            try require(.plannedPointsRead, m)
            let sessionId = SessionID(rawValue: segment(r, 1))
            guard let s = findSession(sessionId) else { throw Self.error(404, "not_found", "Sessão não encontrada.") }
            return s.patient.displayName == "Helena Duarte" ? DevelopmentSeed.plannedPoints() : []

        case "anatomy.layer_packs.list":
            let (_, m) = try authenticate(r)
            try require(.mirrorUse, m)
            // The licensed anatomy packs are not available yet: reported honestly.
            return AnatomyLayerID.allCases.filter { $0 != .plannedPoints }.map { LayerPackInfo(layerId: $0, status: .notInstalled) }

        case "patients.photos.list":
            let (_, m) = try authenticate(r)
            try require(.photosRead, m)
            return Page<PatientPhoto>(items: [], nextCursor: nil)

        case "patients.media.send":
            let (_, m) = try authenticate(r)
            try require(.mediaSendToPatient, m)
            struct B: Decodable { var mediaId: String }
            let b = try decode(B.self, r)
            guard media[b.mediaId] == .explanationVideo else { throw Self.error(404, "not_found", "Vídeo não encontrado.") }
            let patient = PatientID(rawValue: segment(r, 1))
            guard patientHasConsent(patient, .mediaSharing) else { throw Self.error(409, "consent_required", "O paciente não autorizou o envio de mídia.") }
            sentMedia.append((patient, b.mediaId))
            return EmptyResponse()

        case "records.drafts.structure":
            let (_, m) = try authenticate(r)
            try require(.recordsDictate, m)
            struct B: Decodable { var sessionId: SessionID?; var transcript: String }
            let b = try decode(B.self, r)
            guard !b.transcript.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { throw Self.error(400, "validation_failed", "Transcrição vazia.") }
            let session = b.sessionId.flatMap(findSession)
            var draft = DictationParser().parse(b.transcript, context: .init(referenceDate: session?.startsAt ?? clock.now(), stock: stock))
            draft.sessionId = b.sessionId
            draft.patientId = session?.patient.id
            return draft

        case "ai.proposals.create":
            let (_, m) = try authenticate(r)
            struct B: Decodable { var actionId: String; var input: JSONValue; var rationale: String }
            let b = try decode(B.self, r)
            guard m?.permissions.allows(.copilotUse) == true || m?.permissions.allows(.recordsDictate) == true else {
                throw Self.error(403, "permission_denied", "Você não tem permissão para esta ação.")
            }
            let proposal = try makeProposal(actionId: b.actionId, input: b.input, rationale: b.rationale)
            proposals[proposal.id.rawValue] = proposal
            return proposal

        case "ai.proposals.confirm":
            let (_, m) = try authenticate(r)
            try require(.proposalsConfirm, m)
            guard var p = proposals[segment(r, 2)] else { throw Self.error(404, "not_found", "Proposta não encontrada.") }
            guard p.status == .pending else { throw Self.error(409, "conflict", "Esta proposta já foi decidida.") }
            try require(Permission(rawValue: actionPermission(p.actionId)), m)
            let result = try execute(p)
            p.status = .executed
            proposals[p.id.rawValue] = p
            return ProposalResult(proposal: p, result: result)

        case "ai.proposals.reject":
            _ = try authenticate(r)
            guard var p = proposals[segment(r, 2)] else { throw Self.error(404, "not_found", "Proposta não encontrada.") }
            guard p.status == .pending else { throw Self.error(409, "conflict", "Esta proposta já foi decidida.") }
            p.status = .rejected
            proposals[p.id.rawValue] = p
            return p

        case "emergency.protocols.list":
            let (_, m) = try authenticate(r)
            try require(.emergencyUse, m)
            return [DevelopmentSeed.emergencyProtocol(now: clock.now())]

        case "emergency.contacts.list":
            let (_, m) = try authenticate(r)
            try require(.emergencyUse, m)
            return DevelopmentSeed.referralContacts()

        case "emergency.incidents.open":
            let (_, m) = try authenticate(r)
            try require(.emergencyUse, m)
            let header = try decode(IncidentHeader.self, r)
            guard header.id.rawValue == segment(r, 1) else { throw Self.error(400, "validation_failed", "Identificador divergente.") }
            if incidents[header.id.rawValue] == nil { incidents[header.id.rawValue] = header }
            return incidents[header.id.rawValue]!

        case "emergency.incidents.events.append":
            let (_, m) = try authenticate(r)
            try require(.emergencyUse, m)
            struct B: Decodable { var events: [IncidentEvent] }
            let b = try decode(B.self, r)
            let id = segment(r, 1)
            guard incidents[id] != nil else { throw Self.error(404, "not_found", "Intercorrência não encontrada.") }
            for e in b.events where e.incidentId.rawValue == id { incidentEvents[id, default: [:]][e.id] = e }
            return AcceptedEvents(accepted: b.events.map(\.id))

        case "stock.lots.list":
            let (_, m) = try authenticate(r)
            try require(.stockRead, m)
            let kind = r.query["productKind"].flatMap(ProductKind.init(rawValue:))
            let items = stock.filter { kind == nil || $0.productKind == kind }.filter { $0.packages > 0 }
            return Page(items: items, nextCursor: nil)

        case "auth.step_up":
            let (account, _) = try authenticate(r)
            struct B: Decodable { var method: String; var code: String? }
            let b = try decode(B.self, r)
            let invalid = Self.error(401, "invalid_code", "Código inválido.")
            switch b.method {
            case "totp":
                guard let code = b.code, let secret = account.totpSecret, TOTP.verify(code, secretBase32: secret, at: clock.now()) else { throw invalid }
            case "recovery_code":
                let normalized = (b.code ?? "").uppercased().filter { $0.isLetter || $0.isNumber }
                guard let i = accounts.firstIndex(where: { $0.user.id == account.user.id }),
                      let k = accounts[i].recoveryCodes.firstIndex(where: { $0.filter { $0 != "-" } == normalized }) else { throw invalid }
                accounts[i].recoveryCodes.remove(at: k)
            default:
                throw Self.error(400, "validation_failed", "Método não aceito.")
            }
            return StepUpResult(stepUpValidUntil: clock.now().addingTimeInterval(10 * 60))

        case "account.sessions.revoke_others":
            let (account, _) = try authenticate(r)
            let device = r.context?.deviceId
            var families = Set<String>()
            for (k, v) in refreshTokens where v.userId == account.user.id && v.deviceId != device && !v.used {
                refreshTokens[k]?.used = true
                families.insert(v.family)
            }
            return RevokedSessions(revoked: families.count)

        case "notifications.list":
            let (account, _) = try authenticate(r)
            var all = notificationsOf(account.user.id)
            if r.query["unread"] == "true" { all = all.filter(\.isUnread) }
            let limit = min(100, max(1, Int(r.query["limit"] ?? "30") ?? 30))
            let start = r.query["cursor"].flatMap { c in all.firstIndex { $0.id == c }.map { $0 + 1 } } ?? 0
            let slice = Array(all.dropFirst(start).prefix(limit))
            let next = start + slice.count < all.count ? slice.last?.id : nil
            return NotificationPage(items: slice, nextCursor: next, unreadCount: notificationsOf(account.user.id).filter(\.isUnread).count)

        case "notifications.unread_count":
            let (account, _) = try authenticate(r)
            return UnreadCount(unreadCount: notificationsOf(account.user.id).filter(\.isUnread).count)

        case "notifications.read":
            let (account, _) = try authenticate(r)
            var all = notificationsOf(account.user.id)
            guard let i = all.firstIndex(where: { $0.id == segment(r, 1) }) else { throw Self.error(404, "not_found", "Notificação não encontrada.") }
            if all[i].readAt == nil { all[i].readAt = clock.now() }
            notifications[account.user.id.rawValue] = all
            return UnreadCount(unreadCount: all.filter(\.isUnread).count)

        case "notifications.read_all":
            let (account, _) = try authenticate(r)
            let now = clock.now()
            notifications[account.user.id.rawValue] = notificationsOf(account.user.id).map { n in
                var n = n
                if n.readAt == nil { n.readAt = now }
                return n
            }
            return UnreadCount(unreadCount: 0)

        case "ios.notifications.apns_status":
            _ = try authenticate(r)
            // The development API never sends push: reported off, as a server without APNs keys.
            return APNsStatus(enabled: false, topics: [])

        case "copilot.messages.create":
            let (_, m) = try authenticate(r)
            try require(.copilotUse, m)
            struct B: Decodable { var conversationId: ConversationID?; var message: String }
            let b = try decode(B.self, r)
            return try copilotAnswer(b.message, conversation: b.conversationId ?? ConversationID(ids.next()), membership: m)

        default:
            throw Self.error(404, "not_found", "Operação desconhecida.")
        }
    }

    func putPart(uploadId: UploadID, partNumber: Int, data: Data, declaredSHA256: String, context: RequestContext?) -> (Int, Data) {
        do {
            let r = Request(operationId: "uploads.parts.put", method: "PUT", path: "/uploads/\(uploadId.rawValue)/parts/\(partNumber)",
                            query: [:], body: nil, idempotencyKey: nil, context: context, requiresAuth: true, requiresTenant: true, isMutation: false)
            _ = try authenticate(r)
            guard var up = uploads[uploadId.rawValue] else { throw Self.error(404, "not_found", "Envio não encontrado.") }
            guard up.session.expiresAt > clock.now() else { throw Self.error(410, "upload_expired", "O envio expirou.") }
            guard (1...up.session.partCount).contains(partNumber) else { throw Self.error(400, "validation_failed", "Parte inválida.") }
            let hash = SHA256Hasher.hex(data)
            guard hash == declaredSHA256 else { throw Self.error(400, "checksum_mismatch", "A parte chegou corrompida.") }
            up.parts[partNumber] = data
            uploads[uploadId.rawValue] = up
            return (200, try JSONCoding.makeEncoder().encode(UploadPartReceipt(partNumber: partNumber, etag: "etag-\(partNumber)", sha256: hash)))
        } catch let e as HTTPFailure {
            return (e.status, (try? JSONCoding.makeEncoder().encode(e.envelope)) ?? Data())
        } catch {
            return (500, Data())
        }
    }

    // MARK: Domain helpers

    private func permission(for kind: UploadKind) -> Permission {
        switch kind {
        case .scanPackage: return .scanUpload
        case .explanationVideo: return .mirrorRecord
        case .incidentPhoto: return .emergencyUse
        }
    }

    private func actionPermission(_ actionId: String) -> String {
        switch actionId {
        case "records.create": return Permission.recordsCreate.rawValue
        case "purchasing.orders.create": return "purchasing.orders.create"
        default: return actionId
        }
    }

    private func findSession(_ id: SessionID) -> SessionContext? {
        var cal = Calendar(identifier: .gregorian)
        cal.timeZone = Formatting.defaultTimeZone
        for offset in -1...1 {
            let day = cal.date(byAdding: .day, value: offset, to: clock.now())!
            if let s = DevelopmentSeed.sessions(day: day, now: clock.now()).first(where: { $0.id == id }) { return withConsents(s) }
        }
        return nil
    }

    private func withConsents(_ s: SessionContext) -> SessionContext {
        var s = s
        s.patient.consents += consents[s.patient.id.rawValue] ?? []
        return s
    }

    private func patientHasConsent(_ patient: PatientID, _ purpose: ConsentPurpose) -> Bool {
        if (consents[patient.rawValue] ?? []).contains(where: { $0.purpose == purpose && $0.isValid(at: clock.now()) }) { return true }
        return DevelopmentSeed.sessions(day: clock.now(), now: clock.now())
            .first { $0.patient.id == patient }?.patient.hasConsent(purpose, at: clock.now()) ?? false
    }

    private func makeProposal(actionId: String, input: JSONValue, rationale: String) throws -> AIProposal {
        let id = ProposalID(ids.next())
        switch actionId {
        case "records.create":
            let draft = try input.decode(ClinicalRecordDraft.self)
            guard !draft.applications.isEmpty || draft.intercurrences != nil else {
                throw Self.error(400, "validation_failed", "O prontuário está vazio.")
            }
            let locale = Locale(identifier: "pt_BR")
            var effects = draft.totals.map { "Estoque −\(Formatting.quantity($0, locale: locale))" }
            effects.append("Passaporte atualizado")
            effects.append("Care AI agendado do dia 0 ao dia 5")
            return AIProposal(id: id, actionId: actionId, input: input, rationale: rationale, summary: "Salvar prontuário da sessão",
                              effects: effects, cost: nil, status: .pending, createdAt: clock.now())
        case "purchasing.orders.create":
            return AIProposal(id: id, actionId: actionId, input: input, rationale: rationale, summary: "Preparar pedido · Distribuidora Vértice",
                              effects: ["Pedido enviado à Distribuidora Vértice após a sua confirmação"], cost: Money(amountCents: 89_000),
                              status: .pending, createdAt: clock.now())
        default:
            throw Self.error(400, "validation_failed", "Ação desconhecida.")
        }
    }

    private func execute(_ p: AIProposal) throws -> JSONValue {
        switch p.actionId {
        case "records.create":
            let draft = try p.input.decode(ClinicalRecordDraft.self)
            for app in draft.applications {
                guard let code = app.lot?.code, let i = stock.firstIndex(where: { DictationParser.normalizedLot($0.code) == DictationParser.normalizedLot(code) }) else { continue }
                if stock[i].remaining.unit == app.quantity.unit {
                    stock[i].remaining.value = max(0, stock[i].remaining.value - app.quantity.value)
                }
            }
            let recordId = ids.next().uuidString.lowercased()
            records[recordId] = draft
            return .object(["recordId": .string(recordId)])
        case "purchasing.orders.create":
            return .object(["orderId": .string(ids.next().uuidString.lowercased()), "status": .string("sent")])
        default:
            throw Self.error(400, "validation_failed", "Ação desconhecida.")
        }
    }

    private func copilotAnswer(_ message: String, conversation: ConversationID, membership: ClinicMembership?) throws -> CopilotReply {
        let q = TextNormalization.fold(message)
        let messageId = ids.next().uuidString.lowercased()
        if q.contains("estoque") {
            let needs = DevelopmentSeed.tomorrowNeeds()
            let lines = needs.map { need -> CopilotBlock.StockLine in
                let have = stock.filter { $0.productId == need.productId }.reduce(0) { $0 + $1.packages }
                return CopilotBlock.StockLine(label: need.label, needed: "\(need.packages) \(need.unitLabel)", available: have, sufficient: have >= need.packages)
            }
            var proposals: [AIProposal] = []
            if lines.contains(where: { !$0.sufficient }), membership?.permissions.allows("purchasing.orders.create") == true {
                let missing = lines.filter { !$0.sufficient }.map { JSONValue.string($0.label) }
                let p = try makeProposal(actionId: "purchasing.orders.create",
                                         input: .object(["supplier": .string("Distribuidora Vértice"), "items": .array(missing)]),
                                         rationale: "Estoque insuficiente para os atendimentos de amanhã.")
                proposals.append(p)
                self.proposals[p.id.rawValue] = p
            }
            return CopilotReply(conversationId: conversation, messageId: messageId, text: nil,
                                blocks: [.stockCheck(title: "\(DevelopmentSeed.sessions(day: clock.now(), now: clock.now()).count) atendimentos amanhã", lines: lines)],
                                proposals: proposals, suggestions: ["Quem precisa de retorno?", "Orçamentos pendentes", "Melhor procedimento do mês"],
                                cost: Money(amountCents: 4))
        }
        if q.contains("retorno") {
            let items = DevelopmentSeed.sessions(day: clock.now(), now: clock.now()).prefix(3).map {
                CopilotBlock.ListItem(title: $0.patient.displayName, subtitle: $0.procedureSummary, link: "session/\($0.id.rawValue)")
            }
            return CopilotReply(conversationId: conversation, messageId: messageId, text: nil, blocks: [.list(title: "Retornos a agendar", items: Array(items))],
                                proposals: [], suggestions: ["Tenho estoque para amanhã?"], cost: Money(amountCents: 3))
        }
        if q.contains("faturamento") || q.contains("faturado") || q.contains("lucro") || q.contains("mes") {
            return CopilotReply(conversationId: conversation, messageId: messageId, text: nil,
                                blocks: [.metrics(title: "Até agora neste mês",
                                                  primary: .init(label: "faturado", value: DevelopmentSeed.monthRevenue, caption: nil),
                                                  secondary: .init(label: "lucro", value: DevelopmentSeed.monthProfit, caption: "48%"))],
                                proposals: [], suggestions: ["Melhor procedimento do mês"], cost: Money(amountCents: 3))
        }
        return CopilotReply(conversationId: conversation, messageId: messageId,
                            text: "Ambiente de demonstração: esta pergunta precisa do Copilot conectado ao servidor da clínica.",
                            blocks: [], proposals: [], suggestions: ["Tenho estoque para amanhã?", "Quem precisa de retorno?"], cost: nil)
    }
}
