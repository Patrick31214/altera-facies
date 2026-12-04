import Foundation
import Core

/// Asks the person to confirm who they are again (TOTP, passkey or a recovery code).
/// Returns true once the server accepted it, false when they cancelled.
public protocol StepUpHandling: Sendable {
    func reauthenticate(reason: APIError) async -> Bool
}

/// Sensitive actions answer `step_up_required` when the last strong authentication is too old.
/// This client then asks the person to re-authenticate and repeats the same request once. The
/// refusal happens before the action runs, and the server keeps that refusal as the answer to the
/// first idempotency key; the repeat therefore carries a key derived from it (`<key>.step-up`), so
/// the action still runs at most once, and repeating the repeat (a lost connection) stays idempotent.
public final class StepUpRetryingClient: APIClient, Sendable {
    private let base: any APIClient
    private let handler: LockIsolated<(any StepUpHandling)?>

    public init(base: any APIClient) {
        self.base = base
        handler = LockIsolated(nil)
    }

    public func attach(_ handler: any StepUpHandling) {
        self.handler.withLock { $0 = handler }
    }

    public func send<E: Endpoint>(_ endpoint: E, options: RequestOptions) async throws -> E.Response {
        var options = options
        if endpoint.isMutation, (options.idempotencyKey ?? "").isEmpty {
            options.idempotencyKey = UUID().uuidString.lowercased()
        }
        do {
            return try await base.send(endpoint, options: options)
        } catch let error as APIError where error.code == .stepUpRequired {
            // The step-up endpoints themselves never loop back here.
            guard endpoint.operationId != "auth.step_up", endpoint.operationId != "auth.step_up.passkey_options",
                  let handler = handler.current, await handler.reauthenticate(reason: error) else { throw error }
            return try await base.send(endpoint, options: Self.afterStepUp(options))
        }
    }

    static func afterStepUp(_ options: RequestOptions) -> RequestOptions {
        guard let key = options.idempotencyKey, !key.isEmpty else { return options }
        return RequestOptions(idempotencyKey: key + ".step-up")
    }

    public func uploadPart(_ part: UploadPartRequest) async throws -> UploadPartReceipt {
        try await base.uploadPart(part)
    }

    public func download(_ request: DownloadRequest) async throws -> URL {
        try await base.download(request)
    }
}
