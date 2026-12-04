import Foundation
import Core
import Networking

/// Copilot's answer as it is written, from the person's own realtime channel (`user:<id>`):
/// `ai.stream` events of one stream id, text deltas in order, ending at `done`.
public struct RealtimeCopilotStreaming: CopilotStreaming {
    public typealias Subscribe = @Sendable (String) async -> AsyncStream<RealtimeMessage>

    private let channel: String
    private let subscribe: Subscribe

    public init(userId: UserID, subscribe: @escaping Subscribe) {
        channel = RealtimeChannel.user(userId)
        self.subscribe = subscribe
    }

    public init(userId: UserID, realtime: RealtimeClient) {
        self.init(userId: userId) { await realtime.subscribe($0) }
    }

    public func textDeltas(streamId: String) async -> AsyncStream<String> {
        let source = await subscribe(channel)
        return AsyncStream { continuation in
            let task = Task {
                for await message in source {
                    guard case .event(let type, let data) = message, type == "ai.stream",
                          data["streamId"]?.stringValue == streamId else { continue }
                    switch data["type"]?.stringValue {
                    case "text":
                        if let delta = data["delta"]?.stringValue, !delta.isEmpty { continuation.yield(delta) }
                    case "done":
                        continuation.finish()
                        return
                    default:
                        // Tool calls and proposals arrive with the final answer over REST.
                        continue
                    }
                }
                continuation.finish()
            }
            continuation.onTermination = { _ in task.cancel() }
        }
    }
}
