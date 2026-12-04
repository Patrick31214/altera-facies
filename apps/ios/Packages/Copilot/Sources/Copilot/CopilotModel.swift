import Foundation
import Observation
import Core
import Networking
import VoiceClinic

public struct CopilotMessage: Identifiable, Equatable, Sendable {
    public enum Role: Sendable, Equatable { case user, assistant }
    public var id: String
    public var role: Role
    public var text: String?
    public var blocks: [CopilotBlock]
    public var proposals: [AIProposal]
    public var suggestions: [String]
    public var createdAt: Date
}

/// The answer's text as the server writes it (realtime `ai.stream` events for one stream id).
/// The final answer still comes from the request itself; the stream only shows it sooner.
public protocol CopilotStreaming: Sendable {
    func textDeltas(streamId: String) async -> AsyncStream<String>
}

/// Copilot (screen 13): natural-language questions, answers with cards, and
/// action proposals. The AI never decides: a proposal runs only after a
/// permitted human confirms it, and the backend executes it as that human.
@MainActor
@Observable
public final class CopilotModel {
    public private(set) var messages: [CopilotMessage] = []
    public var input = ""
    public private(set) var isSending = false
    /// The answer as it streams in (nil when nothing is streaming).
    public private(set) var streamingText: String?
    public private(set) var isListening = false
    public private(set) var conversationId: ConversationID?
    /// The proposal waiting for the human's decision (confirmation sheet).
    public var pendingDecision: AIProposal?
    public private(set) var decidingProposal = false
    public var errorMessage: String?

    private let api: any APIClient
    private let recognizer: (any SpeechRecognizing)?
    private let permissions: PermissionSet
    private let locale: String
    private let clock: any AppClock
    private let streaming: (any CopilotStreaming)?
    private var listenTask: Task<Void, Never>?
    private var lastInputWasVoice = false

    public init(api: any APIClient, recognizer: (any SpeechRecognizing)?, permissions: PermissionSet, locale: String, clock: any AppClock = SystemClock(),
                streaming: (any CopilotStreaming)? = nil) {
        self.api = api
        self.streaming = streaming
        self.recognizer = recognizer
        self.permissions = permissions
        self.locale = locale
        self.clock = clock
    }

    public var canUse: Bool { permissions.allows(.copilotUse) }
    public var canDecide: Bool { permissions.allows(.proposalsConfirm) }
    public var canUseVoice: Bool { recognizer != nil }

    public static let starterSuggestions = ["copilot.suggest.stock", "copilot.suggest.returns", "copilot.suggest.quotes", "copilot.suggest.best"]

    // MARK: Asking

    /// Sends the question. AI calls are metered, so this runs only from an
    /// explicit send (button, return key or a tapped suggestion).
    public func send(_ text: String? = nil) async {
        let question = (text ?? input).trimmingCharacters(in: .whitespacesAndNewlines)
        guard canUse, !question.isEmpty, !isSending else { return }
        if isListening { stopListening() }
        input = ""
        errorMessage = nil
        messages.append(CopilotMessage(id: UUID().uuidString, role: .user, text: question, blocks: [], proposals: [], suggestions: [], createdAt: clock.now()))
        isSending = true
        var streamTask: Task<Void, Never>?
        var streamId: String?
        if let streaming {
            // Subscribed before the request, so the first words are not missed.
            let id = UUID().uuidString.lowercased()
            streamId = id
            let deltas = await streaming.textDeltas(streamId: id)
            streamingText = ""
            streamTask = Task { [weak self] in
                for await delta in deltas {
                    guard let self, self.streamingText != nil else { return }
                    self.streamingText = (self.streamingText ?? "") + delta
                }
            }
        }
        defer {
            isSending = false
            streamTask?.cancel()
            streamingText = nil
        }
        do {
            let reply = try await api.send(API.Copilot.Ask(conversationId: conversationId, message: question, viaVoice: lastInputWasVoice, locale: locale,
                                                           streamId: streamId),
                                           options: RequestOptions(idempotencyKey: UUID().uuidString.lowercased()))
            conversationId = reply.conversationId
            messages.append(CopilotMessage(id: reply.messageId, role: .assistant, text: reply.text, blocks: reply.blocks,
                                           proposals: reply.proposals, suggestions: reply.suggestions, createdAt: clock.now()))
        } catch let error as APIError {
            errorMessage = error.code == .offline ? L10n.tr("copilot.offline") : error.message
            input = question
        } catch {
            errorMessage = L10n.tr("copilot.error")
            input = question
        }
        lastInputWasVoice = false
    }

    // MARK: Voice

    public func toggleListening() async {
        if isListening { stopListening(); return }
        guard let recognizer else { return }
        do {
            let events = try await recognizer.start(locale: "pt-BR")
            isListening = true
            lastInputWasVoice = true
            let prefix = input.isEmpty ? "" : input + " "
            listenTask = Task { [weak self] in
                for await event in events {
                    guard let self else { return }
                    if case .transcript(let text, _) = event { self.input = prefix + text }
                }
                self?.isListening = false
            }
        } catch {
            errorMessage = L10n.tr("voice.error.generic")
        }
    }

    public func stopListening() {
        recognizer?.stop()
        listenTask?.cancel()
        isListening = false
    }

    // MARK: Proposals

    public func requestDecision(_ proposal: AIProposal) {
        guard proposal.status == .pending else { return }
        pendingDecision = proposal
    }

    /// The human confirms; the backend executes as them and audits it.
    public func confirm() async {
        guard canDecide, let proposal = pendingDecision else { return }
        decidingProposal = true
        defer { decidingProposal = false }
        do {
            let result = try await api.send(API.Proposals.Confirm(id: proposal.id), options: RequestOptions(idempotencyKey: "confirm-\(proposal.id.rawValue)"))
            update(result.proposal)
            pendingDecision = nil
            if let failure = result.proposal.failureText { errorMessage = failure }
        } catch let error as APIError {
            errorMessage = error.message
        } catch {
            errorMessage = L10n.tr("copilot.error")
        }
    }

    public func reject() async {
        guard let proposal = pendingDecision else { return }
        decidingProposal = true
        defer { decidingProposal = false }
        do {
            let rejected = try await api.send(API.Proposals.Reject(id: proposal.id, reason: nil), options: RequestOptions(idempotencyKey: "reject-\(proposal.id.rawValue)"))
            update(rejected)
            pendingDecision = nil
        } catch let error as APIError {
            errorMessage = error.message
        } catch {
            errorMessage = L10n.tr("copilot.error")
        }
    }

    private func update(_ proposal: AIProposal) {
        for i in messages.indices {
            if let j = messages[i].proposals.firstIndex(where: { $0.id == proposal.id }) {
                messages[i].proposals[j] = proposal
            }
        }
    }
}
