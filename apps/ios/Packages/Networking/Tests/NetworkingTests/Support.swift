import Foundation
@testable import Networking
@testable import NetworkingMock
import Core

/// A request-context provider for tests: holds the tokens and tenant like the
/// Auth session will.
final class TestContextProvider: RequestContextProvider, @unchecked Sendable {
    let state = LockIsolated<RequestContext>(RequestContext(accessToken: nil, deviceId: "device-test-1", organizationId: nil,
                                                            clinicId: nil, locale: "pt-BR", appVersion: "1.0.0 (1)"))

    func requestContext(refreshingIfNeeded: Bool) async throws -> RequestContext { state.current }

    func signIn(_ result: SignInResult) {
        state.withLock {
            $0.accessToken = result.tokens.accessToken
            $0.organizationId = result.memberships.first?.organizationId
            $0.clinicId = result.memberships.first?.clinicId
        }
    }
}

struct InstantSleeper: Sleeper {
    let slept = LockIsolated<[Double]>([])
    func sleep(seconds: Double) async throws { slept.withLock { $0.append(seconds) } }
}

enum TestEnv {
    static func signedInClient(email: String = "marina@aurora.dev", password: String = "Aurora#2026", clock: ManualClock = ManualClock(start: Date())) async throws -> (MockAPIClient, TestContextProvider, SignInResult) {
        let client = MockAPIClient(configuration: .instant, clock: clock)
        let provider = TestContextProvider()
        client.attach(contextProvider: provider)
        let challenge = try await client.send(API.Auth.SignIn(email: email, password: password, deviceName: "Test"),
                                              options: RequestOptions(idempotencyKey: UUID().uuidString))
        let code = TOTP.code(secretBase32: "JBSWY3DPEHPK3PXP", at: clock.now())!
        let result = try await client.send(API.Auth.VerifyTOTP(challengeId: challenge.challengeId, code: code),
                                           options: RequestOptions(idempotencyKey: UUID().uuidString))
        provider.signIn(result)
        return (client, provider, result)
    }

    static func tempDir() -> URL {
        let url = FileManager.default.temporaryDirectory.appendingPathComponent("af-tests-\(UUID().uuidString)", isDirectory: true)
        try? FileManager.default.createDirectory(at: url, withIntermediateDirectories: true)
        return url
    }
}

func key() -> RequestOptions { RequestOptions(idempotencyKey: UUID().uuidString) }
