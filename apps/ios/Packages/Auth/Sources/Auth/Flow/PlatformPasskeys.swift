#if os(iOS)
import AuthenticationServices
import UIKit
import Networking

/// Passkey sign-in with the platform authenticator. The relying party id comes from the server and
/// must match the app's associated domain (`webcredentials:$(ASSOCIATED_DOMAIN)` in the entitlements).
public final class PlatformPasskeyAuthenticator: NSObject, PasskeyAuthenticating, @unchecked Sendable {
    private let associatedDomain: String

    /// Nil when the build has no associated domain: passkeys are then not offered.
    public init?(associatedDomain: String?) {
        guard let associatedDomain, !associatedDomain.isEmpty else { return nil }
        self.associatedDomain = associatedDomain
    }

    public func assertion(for options: PasskeyAssertionOptions) async throws -> PasskeyAssertion {
        guard PasskeyDomain.allows(relyingPartyId: options.relyingPartyId, associatedDomain: associatedDomain) else { throw PasskeyError.failed }
        guard let challenge = Data(base64URL: options.challenge) else { throw PasskeyError.failed }
        return try await MainActor.run { PasskeyRequest() }.perform(options: options, challenge: challenge)
    }
}

@MainActor
private final class PasskeyRequest: NSObject, @preconcurrency ASAuthorizationControllerDelegate,
    @preconcurrency ASAuthorizationControllerPresentationContextProviding {
    private var continuation: CheckedContinuation<PasskeyAssertion, any Error>?
    private var retainSelf: PasskeyRequest?

    nonisolated func perform(options: PasskeyAssertionOptions, challenge: Data) async throws -> PasskeyAssertion {
        try await withCheckedThrowingContinuation { continuation in
            Task { @MainActor in
                self.continuation = continuation
                self.retainSelf = self
                let provider = ASAuthorizationPlatformPublicKeyCredentialProvider(relyingPartyIdentifier: options.relyingPartyId)
                let request = provider.createCredentialAssertionRequest(challenge: challenge)
                request.allowedCredentials = options.allowCredentialIds.compactMap { Data(base64URL: $0) }
                    .map { ASAuthorizationPlatformPublicKeyCredentialDescriptor(credentialID: $0) }
                let controller = ASAuthorizationController(authorizationRequests: [request])
                controller.delegate = self
                controller.presentationContextProvider = self
                controller.performRequests()
            }
        }
    }

    func presentationAnchor(for controller: ASAuthorizationController) -> ASPresentationAnchor {
        UIApplication.shared.connectedScenes.compactMap { ($0 as? UIWindowScene)?.keyWindow }.first ?? ASPresentationAnchor()
    }

    func authorizationController(controller: ASAuthorizationController, didCompleteWithAuthorization authorization: ASAuthorization) {
        defer { retainSelf = nil }
        guard let credential = authorization.credential as? ASAuthorizationPlatformPublicKeyCredentialAssertion else {
            continuation?.resume(throwing: PasskeyError.failed)
            continuation = nil
            return
        }
        continuation?.resume(returning: PasskeyAssertion(
            credentialId: credential.credentialID.base64URLEncoded(),
            clientDataJSON: credential.rawClientDataJSON.base64URLEncoded(),
            authenticatorData: credential.rawAuthenticatorData.base64URLEncoded(),
            signature: credential.signature.base64URLEncoded(),
            userHandle: credential.userID.base64URLEncoded()))
        continuation = nil
    }

    func authorizationController(controller: ASAuthorizationController, didCompleteWithError error: any Error) {
        defer { retainSelf = nil }
        let cancelled = (error as? ASAuthorizationError)?.code == .canceled
        continuation?.resume(throwing: cancelled ? PasskeyError.cancelled : PasskeyError.failed)
        continuation = nil
    }
}

extension Data {
    init?(base64URL: String) {
        var s = base64URL.replacingOccurrences(of: "-", with: "+").replacingOccurrences(of: "_", with: "/")
        while s.count % 4 != 0 { s.append("=") }
        self.init(base64Encoded: s)
    }

    func base64URLEncoded() -> String {
        base64EncodedString().replacingOccurrences(of: "+", with: "-").replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: "=", with: "")
    }
}
#endif
