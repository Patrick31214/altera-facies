import Foundation
import XCTest
import Core
import Networking
import Auth
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif

/// The running stack (apps/ios/ContractTests/stack/start.sh writes these values to stack.env; the
/// CI job and scripts/test-contract.sh export them). Missing values fail the test with the reason:
/// these tests never skip.
enum Live {
    struct MissingEnvironment: Error, CustomStringConvertible {
        let name: String
        var description: String { "\(name) is not set: start the stack with apps/ios/ContractTests/stack/start.sh and export its stack.env (see apps/ios/README.md)." }
    }

    static func env(_ name: String) throws -> String {
        guard let v = ProcessInfo.processInfo.environment[name], !v.isEmpty else { throw MissingEnvironment(name: name) }
        return v
    }

    static func server() throws -> APIServer {
        try APIServer(baseURL: env("LIVE_API_BASE_URL"), allowsLoopbackHTTP: true)
    }

    /// The development seed's accounts (apps/api/scripts/seed.ts): published development values,
    /// never real credentials.
    enum Seed {
        static let password = "altera-dev-password-2026"
        static let totpSecret = "KVKFKRCPNZQUYMLXOVYDSQKJKZDTSRLD"
        static let owner = "marina@aurora.local"
        static let unitManager = "carla@aurora.local"
        static let professional = "rafael@aurora.local"
        static let reception = "bianca@aurora.local"
        static let founder = "founder@altera.local"
        /// Patients with a session today at Aurora Centro, every consent recorded.
        static let patients = ["Helena Duarte", "Juliana Prado", "Camila Torres", "Fernanda Lima"]
    }

    static let appVersion = "1.0.0 (1)"

    /// One installation of the app: its own device id and Keychain, the real client, the session
    /// manager that keeps (and rotates) its tokens, and the realtime client.
    final class Device: @unchecked Sendable {
        let secrets = InMemorySecretStore()
        let session: SessionManager
        let api: URLSessionAPIClient
        let server: APIServer
        let name: String

        init(name: String = "iPhone de teste", http: (any HTTPTransport)? = nil, parts: (any PartUploadTransport)? = nil) throws {
            self.name = name
            server = try Live.server()
            session = try SessionManager(secrets: secrets, locale: "pt-BR", appVersion: Live.appVersion)
            api = URLSessionAPIClient(server: server, context: session, http: http ?? URLSessionTransport(), parts: parts)
        }

        func attach() async { await session.attach(api: api) }

        func realtime() -> RealtimeClient {
            RealtimeClient(server: server, context: session, pingInterval: 10)
        }

        /// E-mail and password, then the authenticator code: the app's sign-in.
        @discardableResult
        func signIn(_ email: String, password: String = Seed.password, totpSecret: String = Seed.totpSecret,
                    clinicName: String? = "Aurora Centro") async throws -> SignInResult {
            await attach()
            let challenge = try await api.send(API.Auth.SignIn(email: email, password: password, deviceName: name))
            guard challenge.status == .secondFactorRequired else {
                throw APIError(code: "unexpected", message: "expected a 2FA challenge for \(email), got \(challenge.status)")
            }
            let code = await TOTPClock.shared.code(for: email, secret: totpSecret)
            let result = try await api.send(API.Auth.VerifyTOTP(challengeId: challenge.challengeId, code: code))
            try await session.establish(result)
            if let clinicName, let clinic = result.memberships.first(where: { $0.clinicName.contains(clinicName.replacingOccurrences(of: "Aurora ", with: "")) }) {
                try await session.selectClinic(clinic.clinicId)
            }
            return result
        }

        var membership: ClinicMembership {
            get async throws {
                guard let m = await session.current?.selectedMembership else { throw APIError(code: "no_clinic", message: "no clinic selected") }
                return m
            }
        }

        func accessToken() async -> String? { await session.current?.tokens.accessToken }

        func userId() async throws -> UserID {
            guard let id = await session.current?.user.id else { throw APIError(code: "signed_out", message: "\(name) is not signed in") }
            return id
        }
    }

    /// One signed-in device per account, shared by the tests that only need "a signed-in person"
    /// (each sign-in of the same account waits for a fresh authenticator code, so this keeps the
    /// suite fast). Tests about sessions themselves create their own `Device`.
    static func shared(_ email: String) async throws -> Device {
        try await SharedDevices.instance.device(for: email)
    }

    actor SharedDevices {
        static let instance = SharedDevices()
        private var devices: [String: Task<Device, any Error>] = [:]

        func device(for email: String) async throws -> Device {
            if let existing = devices[email] { return try await existing.value }
            let task = Task<Device, any Error> {
                let device = try Device(name: "iPhone compartilhado (\(email))")
                try await device.signIn(email)
                return device
            }
            devices[email] = task
            do { return try await task.value } catch { devices[email] = nil; throw error }
        }
    }

    /// Codes are single-use per account: a second sign-in of the same account waits for the next
    /// 30-second step instead of being refused as a replay. The used steps are kept in a file, so
    /// a test run right after another (or the UI tests) never reuses a code either.
    actor TOTPClock {
        static let shared = TOTPClock()
        private let file = FileManager.default.temporaryDirectory.appendingPathComponent("af-contract-totp-steps.json")

        func code(for account: String, secret: String) async -> String {
            var used = (try? JSONDecoder().decode([String: Int64].self, from: Data(contentsOf: file))) ?? [:]
            var now = Date()
            var step = Int64(now.timeIntervalSince1970) / 30
            while step <= (used[account] ?? 0) {
                try? await Task.sleep(nanoseconds: 1_000_000_000)
                now = Date()
                step = Int64(now.timeIntervalSince1970) / 30
            }
            used[account] = step
            try? JSONEncoder().encode(used).write(to: file, options: .atomic)
            return TOTP.code(secretBase32: secret, at: now)!
        }
    }

    /// Calls outside the app's own endpoints, used only to set up a test (an invitation, a passkey
    /// registered from the website's security page): the same client, the same headers.
    struct Raw: Endpoint {
        typealias Response = JSONValue
        typealias Body = JSONValue
        let operationId: String
        let method: HTTPMethod
        let path: String
        let body: JSONValue?
        var requiresAuth: Bool = true
        var requiresTenant: Bool = true
        var query: [URLQueryItem] = []
    }

    /// Today's sessions at the selected clinic (the Today screen).
    static func todaysSessions(_ device: Device) async throws -> [SessionContext] {
        let m = try await device.membership
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(identifier: m.timeZone) ?? .current
        let c = calendar.dateComponents([.year, .month, .day], from: Date())
        let day = String(format: "%04d-%02d-%02d", c.year!, c.month!, c.day!)
        var items: [SessionContext] = []
        var cursor: String?
        repeat {
            let page = try await device.api.send(API.Agenda.Sessions(clinicId: m.clinicId, day: day, limit: 2, cursor: cursor))
            items += page.items
            cursor = page.nextCursor
        } while cursor != nil
        return items
    }

    static func session(_ device: Device, patient: String) async throws -> SessionContext {
        let all = try await todaysSessions(device)
        guard let s = all.first(where: { $0.patient.displayName == patient }) else {
            throw APIError(code: "missing_seed", message: "no session today for \(patient): \(all.map(\.patient.displayName))")
        }
        return s
    }
}

/// Asserts that a call fails with the API's error envelope and the given code.
nonisolated(nonsending) func XCTAssertAPIError<T>(_ code: APIError.Code, status: Int? = nil, _ body: () async throws -> T,
                          file: StaticString = #filePath, line: UInt = #line) async {
    do {
        let value = try await body()
        XCTFail("expected \(code.rawValue), got \(value)", file: file, line: line)
    } catch let error as APIError {
        XCTAssertEqual(error.code, code, "message: \(error.message) details: \(String(describing: error.details))", file: file, line: line)
        if let status { XCTAssertEqual(error.httpStatus, status, file: file, line: line) }
        if error.httpStatus != nil { XCTAssertNotNil(error.requestId, "every error envelope carries its request id", file: file, line: line) }
        XCTAssertFalse(error.message.isEmpty, "every error has a message for people", file: file, line: line)
    } catch {
        XCTFail("expected APIError \(code.rawValue), got \(error)", file: file, line: line)
    }
}

/// Waits for a condition, polling (the worker and realtime are asynchronous).
/// Runs on the caller's actor (`nonisolated(nonsending)`), so a main-actor test can poll its models.
nonisolated(nonsending) func eventually(timeout: TimeInterval = 30, every: TimeInterval = 0.5, _ condition: () async throws -> Bool) async throws -> Bool {
    let deadline = Date().addingTimeInterval(timeout)
    while Date() < deadline {
        if try await condition() { return true }
        try await Task.sleep(nanoseconds: UInt64(every * 1_000_000_000))
    }
    return try await condition()
}

/// Collects a stream's elements from one long-lived consumer (cancelling a task that waits on an
/// AsyncStream would finish the stream, and with it the subscription), so tests can wait for
/// the elements they expect, in order, without ending the stream.
final class Collector<Element: Sendable>: @unchecked Sendable {
    private let items = LockIsolated<[Element]>([])
    private let finished = LockIsolated(false)
    private var task: Task<Void, Never>?
    private var cursor = 0

    init(_ stream: AsyncStream<Element>) {
        task = Task { [items, finished] in
            for await x in stream { items.withLock { $0.append(x) } }
            finished.withLock { $0 = true }
        }
    }

    var all: [Element] { items.current }
    var isFinished: Bool { finished.current }

    /// The next element after the ones already returned that matches, or nil after `timeout`.
    nonisolated(nonsending) func next(timeout: TimeInterval = 20, where predicate: (Element) -> Bool = { _ in true }) async -> Element? {
        let deadline = Date().addingTimeInterval(timeout)
        while true {
            let snapshot = items.current
            while cursor < snapshot.count {
                let x = snapshot[cursor]
                cursor += 1
                if predicate(x) { return x }
            }
            if Date() >= deadline || finished.current && cursor >= items.current.count { return nil }
            try? await Task.sleep(nanoseconds: 50_000_000)
        }
    }

    func cancel() { task?.cancel() }
    deinit { task?.cancel() }
}

extension RealtimeMessage {
    var eventType: String? { if case .event(let t, _) = self { return t } else { return nil } }
    var eventData: JSONValue? { if case .event(_, let d) = self { return d } else { return nil } }
    var isResync: Bool { if case .resync = self { return true } else { return false } }
}

extension JSONValue {
    subscript(key: String) -> JSONValue? {
        if case .object(let o) = self { return o[key] }
        return nil
    }
    var string: String? { if case .string(let s) = self { return s } else { return nil } }
    var number: Double? { if case .number(let n) = self { return n } else { return nil } }
    var array: [JSONValue]? { if case .array(let a) = self { return a } else { return nil } }
}
