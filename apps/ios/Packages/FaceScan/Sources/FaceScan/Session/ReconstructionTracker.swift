import Foundation
import Observation
import Core
import Networking

/// Follows one 3D reconstruction live: reads it from the API, applies the clinic's `face3d`
/// realtime events for it (progress, finished) and reads it again after every reconnect
/// (the realtime channel has no replay) and once it finishes (for the result).
@MainActor
@Observable
public final class ReconstructionTracker {
    public let reconstructionId: String
    public private(set) var status: ReconstructionStatus?
    public private(set) var errorMessage: String?
    public private(set) var isLive = false
    /// The last read failed for good (not found, no permission): following stops.
    public private(set) var failedPermanently = false

    private let api: any APIClient

    public init(reconstructionId: String, api: any APIClient) {
        self.reconstructionId = reconstructionId
        self.api = api
    }

    public var state: ScanProcessingJob.State? { status?.state.jobState }
    public var isFinished: Bool { status?.state.isFinal ?? false }
    public var progress: Double { min(1, max(0, status?.progress ?? 0)) }

    /// Reads the reconstruction (with the result's quality once it succeeded).
    public func load() async {
        do {
            let includeHead = status?.state == .succeeded
            var loaded = try await api.send(API.Face3D.Reconstruction(reconstructionId: reconstructionId, includeHead: includeHead))
            if loaded.state == .succeeded && loaded.head == nil && !includeHead {
                loaded = try await api.send(API.Face3D.Reconstruction(reconstructionId: reconstructionId, includeHead: true))
            }
            status = loaded
            errorMessage = nil
            failedPermanently = false
        } catch let error as APIError {
            if error.code == .notFound || error.code == .permissionDenied {
                failedPermanently = true
                errorMessage = L10n.tr("scan.reconstruction.not_found")
            } else {
                errorMessage = error.code == .offline ? L10n.tr("scan.reconstruction.offline") : error.message
            }
        } catch {
            errorMessage = L10n.tr("error.generic")
        }
    }

    /// Follows the clinic's `face3d` channel until the reconstruction finishes or the stream ends.
    /// Without a channel (offline build, development API) it reads the status again every few seconds.
    public func follow(_ updates: AsyncStream<RealtimeMessage>?, pollEvery seconds: Double = 4, sleeper: any Sleeper = TaskSleeper()) async {
        if status == nil { await load() }
        guard let updates else {
            while !isFinished && !failedPermanently && !Task.isCancelled {
                try? await sleeper.sleep(seconds: seconds)
                guard !Task.isCancelled else { return }
                await load()
            }
            return
        }
        guard !failedPermanently else { return }
        isLive = true
        defer { isLive = false }
        for await message in updates {
            switch message {
            case .resync:
                await load()
            case .denied:
                isLive = false
                return
            case .event(let type, let data):
                guard data["reconstructionId"]?.stringValue == reconstructionId else { continue }
                apply(type: type, data: data)
                if type == "face3d.reconstruction.finished" { await load() }
            }
            if isFinished && status?.state != .succeeded { return }
            if status?.state == .succeeded && status?.head != nil { return }
        }
    }

    /// Applies one realtime event to the last known status.
    func apply(type: String, data: JSONValue) {
        guard var current = status ?? placeholder() else { return }
        if let raw = data["state"]?.stringValue, let state = ReconstructionStatus.State(rawValue: raw) {
            // Never move backwards (events can arrive after a fresher read).
            if !(current.state.isFinal && !state.isFinal) { current.state = state }
        }
        if let stage = data["stage"]?.stringValue { current.stage = stage }
        if case .number(let p)? = data["progress"] { current.progress = max(current.progress, p) }
        if let code = data["errorCode"]?.stringValue { current.errorCode = code }
        if type == "face3d.reconstruction.finished", current.state == .succeeded { current.progress = 1 }
        status = current
    }

    private func placeholder() -> ReconstructionStatus? {
        ReconstructionStatus(id: reconstructionId, state: .queued, stage: nil, progress: 0, fidelity: nil,
                             accuracyMm: nil, errorCode: nil, head: nil)
    }

    /// The stage line under the progress bar ("Reconstruindo a malha…").
    public var stageText: String? {
        guard let stage = status?.stage, !stage.isEmpty else { return nil }
        let key = "scan.reconstruction.stage.\(stage)"
        let text = L10n.tr(key)
        return text == key ? L10n.tr("scan.reconstruction.stage.other") : text
    }

    /// How faithful the head is, in words ("Fidelidade: precisa (TrueDepth)"); the server says
    /// `precise`, `estimated` or `reference`.
    public var fidelityText: String? {
        guard let fidelity = status?.head?.fidelity ?? status?.fidelity, !fidelity.isEmpty else { return nil }
        let key = "scan.reconstruction.fidelity.\(fidelity)"
        let label = L10n.tr(key)
        return label == key ? nil : L10n.tr("scan.reconstruction.fidelity", ["fidelity": label])
    }

    /// Why it failed, in words (the server's error code).
    public var failureText: String? {
        guard status?.state.jobState == .failed else { return nil }
        if status?.state == .cancelled { return L10n.tr("scan.reconstruction.cancelled") }
        guard let code = status?.errorCode else { return L10n.tr("scan.reconstruction.failed") }
        let key = "scan.reconstruction.error.\(code)"
        let text = L10n.tr(key)
        return text == key ? L10n.tr("scan.reconstruction.failed") : text
    }
}
