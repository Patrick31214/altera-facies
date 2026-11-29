import Foundation
import Observation
import Core
import Networking

/// Records the explanation video (screen with overlay + the professional's
/// voice). ReplayKit implements it on device; tests use a double.
@MainActor
public protocol ExplanationRecording: AnyObject {
    func start() async throws
    /// Stops and returns the finished movie file.
    func stop() async throws -> URL
    /// Abandons a recording and deletes its file.
    func discard()
}

public struct MirrorContext: Sendable {
    public var session: SessionContext?
    public var permissions: PermissionSet
    /// Shown in "Planejado pela Dra. Marina".
    public var plannerName: String?
    /// Developer builds only: allows the UV diagnostic pattern.
    public var diagnosticsAllowed: Bool

    public init(session: SessionContext?, permissions: PermissionSet, plannerName: String?, diagnosticsAllowed: Bool) {
        self.session = session
        self.permissions = permissions
        self.plannerName = plannerName
        self.diagnosticsAllowed = diagnosticsAllowed
    }
}

/// A point on screen (view coordinates, points).
public struct ScreenPoint: Sendable, Equatable {
    public var x: Double
    public var y: Double

    public init(x: Double, y: Double) {
        self.x = x
        self.y = y
    }
}

/// State of the AR Live Muscle Mirror (screen 7).
@MainActor
@Observable
public final class MirrorModel {
    public enum RecordingState: Equatable {
        case idle
        case recording(startedAt: Date)
        case recorded(URL)
        case uploading(Double)
        case sent
        case failed(String)
    }

    public var selectedLayer: MirrorLayer = .muscles
    public private(set) var opacity: [MirrorLayer: Double] = Dictionary(uniqueKeysWithValues: MirrorLayer.allCases.map { ($0, $0.defaultOpacity) })
    public private(set) var installedPacks: [AnatomyLayerID: InstalledPack] = [:]
    public private(set) var serverPacks: [LayerPackInfo] = []
    public private(set) var plannedPoints: [PlannedPoint]?
    public private(set) var beforePhotos: [PatientPhoto]?
    public private(set) var activations: [MuscleActivation] = MuscleActivationEstimator.group([:])
    public var selectedExpression: GuidedExpression = GuidedExpression.all[0]
    public private(set) var expressionPerformed = false
    public var selectedPointId: PlannedPointID?
    public private(set) var uvDiagnosticsEnabled = false
    /// Developer builds only (never shown to clinicians).
    public var showUVDiagnostics: Bool {
        get { uvDiagnosticsEnabled }
        set { uvDiagnosticsEnabled = newValue && context.diagnosticsAllowed }
    }
    public private(set) var recording: RecordingState = .idle
    public var lastError: String?
    public var isTracking = false
    /// Screen positions of muscle callouts ("muscle.<id>") and planned point
    /// sites ("point.<id>.<n>"), updated by the renderer.
    public private(set) var projections: [String: ScreenPoint] = [:]

    public let context: MirrorContext
    private let api: any APIClient
    private let uploads: UploadService
    private let packs: AnatomyPackStore
    private let recorder: (any ExplanationRecording)?
    private let clock: any AppClock
    private var estimator = MuscleActivationEstimator()
    private var uploadTask: Task<Void, Never>?

    public init(context: MirrorContext, api: any APIClient, uploads: UploadService, packs: AnatomyPackStore,
                recorder: (any ExplanationRecording)?, clock: any AppClock = SystemClock()) {
        self.context = context
        self.api = api
        self.uploads = uploads
        self.packs = packs
        self.recorder = recorder
        self.clock = clock
    }

    // MARK: Loading

    public func load() async {
        installedPacks = await packs.installed()
        if context.permissions.allows(.mirrorUse) {
            serverPacks = (try? await api.send(API.Mirror.LayerPacks())) ?? []
        }
        if let session = context.session {
            if context.permissions.allows(.plannedPointsRead) {
                do { plannedPoints = try await api.send(API.Mirror.PlannedPoints(sessionId: session.id)) } catch { plannedPoints = [] }
            } else {
                plannedPoints = []
            }
            if context.permissions.allows(.patientsRead) {
                do { beforePhotos = try await api.send(API.Mirror.StandardPhotos(patientId: session.patient.id)).items } catch { beforePhotos = [] }
            } else {
                beforePhotos = []
            }
        } else {
            plannedPoints = []
            beforePhotos = []
        }
    }

    // MARK: Layers

    public func availability(_ layer: MirrorLayer) -> LayerAvailability {
        LayerAvailabilityRules.availability(of: layer, installed: Set(installedPacks.keys), plannedPoints: plannedPoints?.count,
                                            beforePhotos: beforePhotos?.count)
    }

    public func setOpacity(_ value: Double, for layer: MirrorLayer) {
        opacity[layer] = min(1, max(0, value))
    }

    /// Texture URLs for the selected layer, in draw order (empty when the
    /// layer has no installed pack — the renderer then draws no anatomy).
    public var texturesForSelectedLayer: [URL] {
        selectedLayer.anatomyLayers.compactMap { installedPacks[$0]?.textureURL }
    }

    // MARK: Tracking input

    /// Called by the renderer at ~30 Hz with the current blend shapes.
    public func ingest(blendShapes: [String: Float], timestamp: Double) {
        isTracking = true
        activations = estimator.update(blendShapes, timestamp: timestamp)
        expressionPerformed = selectedExpression.isPerformed(activations)
    }

    public func updateProjections(_ points: [String: ScreenPoint]) {
        projections = points
    }

    public func trackingLost() {
        isTracking = false
        projections = [:]
        estimator.reset()
        activations = MuscleActivationEstimator.group([:])
        expressionPerformed = false
    }

    /// The four strongest muscles for the meters (as in the mockup).
    public var topActivations: [MuscleActivation] {
        Array(activations.prefix(4))
    }

    public var selectedPoint: PlannedPoint? {
        plannedPoints?.first { $0.id == selectedPointId }
    }

    // MARK: Recording and sending

    public var canRecord: Bool { context.permissions.allows(.mirrorRecord) && recorder != nil }
    public var canSend: Bool {
        guard let session = context.session else { return false }
        return context.permissions.allows(.mediaSendToPatient) && context.permissions.allows(.mirrorRecord)
            && session.patient.hasConsent(.explanationVideo, at: clock.now()) && session.patient.hasConsent(.mediaSharing, at: clock.now())
    }

    public func toggleRecording() async {
        guard canRecord, let recorder else { return }
        switch recording {
        case .recording:
            do {
                let url = try await recorder.stop()
                recording = .recorded(url)
            } catch {
                recording = .failed(L10n.tr("mirror.record.error"))
            }
        case .idle, .failed, .sent:
            do {
                try await recorder.start()
                recording = .recording(startedAt: clock.now())
            } catch {
                recording = .failed(L10n.tr("mirror.record.error"))
            }
        case .recorded(let url):
            // Recording again replaces the unsent video.
            try? FileManager.default.removeItem(at: url)
            recording = .idle
            await toggleRecording()
        case .uploading:
            return
        }
    }

    public func discardRecording() {
        if case .recorded(let url) = recording { try? FileManager.default.removeItem(at: url) }
        if case .recording = recording { recorder?.discard() }
        recording = .idle
    }

    /// Uploads the recorded video and sends it to the patient. Only from the
    /// explicit "Enviar ao paciente", with the patient's consents recorded.
    public func sendToPatient(note: String?) async {
        guard canSend, let session = context.session, case .recorded(let url) = recording else { return }
        recording = .uploading(0)
        let events = await uploads.events()
        let jobId: UUID
        do {
            let job = try await uploads.enqueue(fileURL: url, kind: .explanationVideo, patientId: session.patient.id, sessionId: session.id,
                                                contentType: "video/mp4", metadata: ["purpose": "explanation"])
            jobId = job.id
        } catch {
            recording = .failed(L10n.tr("upload.error.enqueue"))
            return
        }
        for await event in events where event.job.id == jobId {
            switch event.job.state {
            case .completed:
                guard let mediaId = event.job.result?.objectId else { continue }
                do {
                    _ = try await api.send(API.Mirror.SendToPatient(patientId: session.patient.id, mediaId: mediaId, note: note),
                                           options: RequestOptions(idempotencyKey: "send-\(mediaId)"))
                    recording = .sent
                } catch let error as APIError {
                    recording = .failed(error.message)
                } catch {
                    recording = .failed(L10n.tr("error.generic"))
                }
                return
            case .failed, .cancelled:
                recording = .failed(event.job.lastError ?? L10n.tr("upload.error.generic"))
                return
            default:
                recording = .uploading(event.job.fractionCompleted)
            }
        }
    }
}
