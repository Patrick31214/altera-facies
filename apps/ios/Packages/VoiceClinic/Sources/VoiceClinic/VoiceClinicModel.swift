import Foundation
import Observation
import Core
import Networking

public struct VoiceContext: Sendable {
    public var session: SessionContext?
    public var permissions: PermissionSet
    public var locale: String

    public init(session: SessionContext?, permissions: PermissionSet, locale: String) {
        self.session = session
        self.permissions = permissions
        self.locale = locale
    }
}

/// Voice Clinic (screen 8): on-device dictation with a live transcript, then a
/// structured record DRAFT that a professional reviews; nothing is saved until
/// they confirm (AI proposal → human confirmation → the backend executes).
@MainActor
@Observable
public final class VoiceClinicModel {
    public enum Phase: Equatable {
        case idle
        case listening
        case stopped
        case structuring
        case drafted
        case proposing
        case confirming(AIProposal)
        case saving
        case saved
    }

    public private(set) var phase: Phase = .idle
    public private(set) var transcript = ""
    public private(set) var levels: [Float] = Array(repeating: 0, count: 28)
    public private(set) var elapsed: TimeInterval = 0
    public var draft: ClinicalRecordDraft?
    public var errorMessage: String?
    /// The draft was kept locally because the device is offline.
    public private(set) var savedOffline = false

    public let context: VoiceContext
    private let api: any APIClient
    private let recognizer: (any SpeechRecognizing)?
    private let store: any DataStore
    private let clock: any AppClock
    private var listenTask: Task<Void, Never>?
    private var startedAt: TimeInterval?
    private var committedTranscript = ""

    public init(context: VoiceContext, api: any APIClient, recognizer: (any SpeechRecognizing)?, store: any DataStore, clock: any AppClock = SystemClock()) {
        self.context = context
        self.api = api
        self.recognizer = recognizer
        self.store = store
        self.clock = clock
        restoreDraft()
    }

    public var canDictate: Bool { context.permissions.allows(.recordsDictate) && recognizer != nil }
    public var canConfirm: Bool { context.permissions.allows(.recordsCreate) && context.permissions.allows(.proposalsConfirm) }

    /// Entities recognised in the live transcript (highlighted while dictating).
    public var liveEntities: [(kind: DictationParser.EntityKind, text: String)] {
        DictationParser().entities(in: transcript)
    }

    private var draftKey: String { "voice-draft-\(context.session?.id.rawValue ?? "none").json" }

    // MARK: Dictation

    public func toggleListening() async {
        if phase == .listening {
            stopListening()
        } else {
            await startListening()
        }
    }

    public func startListening() async {
        guard canDictate, let recognizer else {
            errorMessage = L10n.tr("voice.error.no_permission")
            return
        }
        guard [Phase.idle, .stopped, .drafted].contains(phase) else { return }
        errorMessage = nil
        committedTranscript = transcript.isEmpty ? "" : transcript + " "
        do {
            let events = try await recognizer.start(locale: "pt-BR")
            startedAt = clock.monotonicSeconds() - elapsed
            phase = .listening
            listenTask = Task { [weak self] in
                for await event in events {
                    guard let self else { return }
                    self.handle(event)
                }
                self?.recognitionEnded()
            }
        } catch let failure as SpeechFailure {
            errorMessage = Self.message(for: failure)
        } catch {
            errorMessage = L10n.tr("voice.error.generic")
        }
    }

    func handle(_ event: SpeechEvent) {
        switch event {
        case .transcript(let text, _):
            transcript = committedTranscript + text
            persistDraft()
        case .level(let l):
            levels.removeFirst()
            levels.append(l)
            if let startedAt { elapsed = clock.monotonicSeconds() - startedAt }
        case .failed(let failure):
            errorMessage = Self.message(for: failure)
        }
    }

    private func recognitionEnded() {
        if phase == .listening { phase = .stopped }
    }

    public func stopListening() {
        recognizer?.stop()
        listenTask?.cancel()
        if phase == .listening { phase = .stopped }
        levels = Array(repeating: 0, count: levels.count)
        persistDraft()
    }

    /// Lets the professional fix the transcript before structuring, or type the note instead of
    /// dictating it (no microphone, speech unavailable, or a quiet room).
    public func editTranscript(_ text: String) {
        guard canType else { return }
        transcript = text
        let empty = text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        if phase == .idle && !empty { phase = .stopped }
        if phase == .stopped && empty { phase = .idle }
        persistDraft()
    }

    /// Typing (or fixing) the note: before structuring, with the dictation permission.
    public var canType: Bool {
        context.permissions.allows(.recordsDictate) && (phase == .idle || phase == .stopped)
    }

    // MARK: Structuring (AI, explicit)

    /// Sends the transcript for structuring. Metered AI call: only from the
    /// explicit "Estruturar prontuário" tap.
    public func structure() async {
        guard !transcript.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return }
        if phase == .listening { stopListening() }
        phase = .structuring
        errorMessage = nil
        do {
            draft = try await api.send(API.Records.Structure(sessionId: context.session?.id, transcript: transcript, locale: context.locale),
                                       options: RequestOptions(idempotencyKey: UUID().uuidString.lowercased()))
            savedOffline = false
            phase = .drafted
            persistDraft()
        } catch let error as APIError {
            if error.code == .offline {
                savedOffline = true
                errorMessage = L10n.tr("voice.offline_kept")
            } else {
                errorMessage = error.message
            }
            phase = .stopped
        } catch {
            errorMessage = L10n.tr("voice.error.generic")
            phase = .stopped
        }
    }

    // MARK: Review and confirmation

    /// Creates the AI proposal for the record. Executes nothing.
    public func review() async {
        guard let draft, canConfirm else { return }
        // Traceability: every toxin, filler, biostimulator or hyaluronidase needs its lot before saving.
        let missing = draft.applicationsMissingLot
        guard missing.isEmpty else {
            errorMessage = L10n.tr("voice.error.lot_required", ["count": String(missing.count)])
            return
        }
        errorMessage = nil
        phase = .proposing
        do {
            let proposal = try await api.send(API.Proposals.Create(actionId: "records.create", input: try JSONValue.from(draft),
                                                                   rationale: "voice_clinic.dictation"),
                                              options: RequestOptions(idempotencyKey: UUID().uuidString.lowercased()))
            phase = .confirming(proposal)
        } catch let error as APIError {
            errorMessage = error.message
            phase = .drafted
        } catch {
            errorMessage = L10n.tr("voice.error.generic")
            phase = .drafted
        }
    }

    /// The professional confirms: the backend runs the action as them.
    public func confirm() async -> Bool {
        guard case .confirming(let proposal) = phase else { return false }
        phase = .saving
        do {
            let result = try await api.send(API.Proposals.Confirm(id: proposal.id), options: RequestOptions(idempotencyKey: "confirm-\(proposal.id.rawValue)"))
            if let failure = result.proposal.failureText {
                // Confirmed, but the server could not save it: nothing was written. The draft stays
                // here to be fixed, and a new proposal is made from it.
                errorMessage = failure
                phase = .drafted
                return false
            }
            phase = .saved
            try? store.remove(draftKey)
            return true
        } catch let error as APIError {
            errorMessage = error.message
            phase = .confirming(proposal)
            return false
        } catch {
            errorMessage = L10n.tr("voice.error.generic")
            phase = .confirming(proposal)
            return false
        }
    }

    /// Back from the confirmation sheet without saving (the proposal is rejected).
    public func cancelConfirmation() async {
        guard case .confirming(let proposal) = phase else { return }
        _ = try? await api.send(API.Proposals.Reject(id: proposal.id, reason: "edited"), options: RequestOptions(idempotencyKey: "reject-\(proposal.id.rawValue)"))
        phase = .drafted
    }

    /// Starts a new dictation (keeps nothing of the saved one).
    public func reset() {
        stopListening()
        transcript = ""
        draft = nil
        elapsed = 0
        phase = .idle
        try? store.remove(draftKey)
    }

    // MARK: Draft editing

    public func updateApplication(_ app: ClinicalApplication) {
        guard var d = draft, let i = d.applications.firstIndex(where: { $0.id == app.id }) else { return }
        d.applications[i] = app
        d.warnings.removeAll { $0.applicationId == app.id && ($0.code == .lotMissing && app.lot != nil || $0.code == .quantityMissing) }
        draft = d
        persistDraft()
    }

    public func setReturnDate(_ date: Date?) {
        draft?.returnDate = date
        if date != nil { draft?.warnings.removeAll { $0.code == .returnDateMissing } }
        persistDraft()
    }

    public func setIntercurrences(_ text: String) {
        let t = text.trimmingCharacters(in: .whitespacesAndNewlines)
        draft?.intercurrences = t.isEmpty ? [] : [t]
        persistDraft()
    }

    // MARK: Local draft (encrypted store)

    private struct StoredDraft: Codable {
        var transcript: String
        var draft: ClinicalRecordDraft?
        var elapsed: TimeInterval
    }

    private func persistDraft() {
        guard !transcript.isEmpty || draft != nil else { return }
        try? store.saveJSON(StoredDraft(transcript: transcript, draft: draft, elapsed: elapsed), draftKey)
    }

    private func restoreDraft() {
        guard let stored = try? store.loadJSON(StoredDraft.self, draftKey) else { return }
        transcript = stored.transcript
        draft = stored.draft
        elapsed = stored.elapsed
        phase = stored.draft != nil ? .drafted : (stored.transcript.isEmpty ? .idle : .stopped)
    }

    static func message(for failure: SpeechFailure) -> String {
        switch failure {
        case .notAuthorized: return L10n.tr("voice.error.speech_denied")
        case .microphoneDenied: return L10n.tr("voice.error.mic_denied")
        case .onDeviceUnavailable: return L10n.tr("voice.error.on_device")
        case .audioUnavailable: return L10n.tr("voice.error.audio")
        case .interrupted: return L10n.tr("voice.error.interrupted")
        }
    }
}
