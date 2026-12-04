#if DEBUG
import Foundation
import Core
import Networking
import Auth

/// The development API: the in-app mock server with its seed, for the mock-based UI tests,
/// SwiftUI previews and working without a server. This file, the mock and the seed are compiled
/// into Debug builds only (Config/TestServer.xcconfig and Config/Release.xcconfig exclude them,
/// and CI checks that those builds contain none of it).
enum DevelopmentAPI {
    static func makeClient(uiTesting: Bool, clock: any AppClock, context: any RequestContextProvider) -> any APIClient {
        let mock = MockAPIClient(configuration: uiTesting ? .init(latency: 0.05, uploadSecondsPerMiB: 0.02) : .init(), clock: clock)
        mock.attach(contextProvider: context)
        return mock
    }

    /// Signs in with the seed's account (mock-based UI tests start signed in).
    static func signInForUITests(api: any APIClient, session: SessionManager, clock: any AppClock) async {
        do {
            let challenge = try await api.send(API.Auth.SignIn(email: "marina@aurora.dev", password: "Aurora#2026", deviceName: "UI tests"),
                                               options: RequestOptions(idempotencyKey: UUID().uuidString))
            guard let code = TOTP.code(secretBase32: "JBSWY3DPEHPK3PXP", at: clock.now()) else { return }
            let result = try await api.send(API.Auth.VerifyTOTP(challengeId: challenge.challengeId, code: code),
                                            options: RequestOptions(idempotencyKey: UUID().uuidString))
            try await session.establish(result)
        } catch {
            // Falls back to the sign-in screen.
        }
    }

    /// "Ambiente de demonstração": always shown while the development API is in use.
    static var label: String { message("label") }
    static var detail: String { message("detail") }

    private static let messages: [String: [String: String]] = {
        guard let url = Bundle.main.url(forResource: "DevelopmentMessages", withExtension: "json"),
              let data = try? Data(contentsOf: url),
              let decoded = try? JSONDecoder().decode([String: [String: String]].self, from: data) else { return [:] }
        return decoded
    }()

    private static func message(_ key: String) -> String {
        let locale = MessageCatalog.current.locale
        return messages[locale]?[key] ?? messages[MessageCatalog.sourceLocale]?[key] ?? key
    }
}
#endif
