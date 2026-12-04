import Foundation
import Observation
import Core
import Networking

/// Everything the scan needs from the app.
public struct ScanContext: Sendable {
    public var session: SessionContext
    public var permissions: PermissionSet
    public var appVersion: String
    public var deviceModel: String
    public var osVersion: String
    /// Where packages are written before upload (protected, excluded from backup).
    public var workingDirectory: URL

    public init(session: SessionContext, permissions: PermissionSet, appVersion: String, deviceModel: String, osVersion: String, workingDirectory: URL) {
        self.session = session
        self.permissions = permissions
        self.appVersion = appVersion
        self.deviceModel = deviceModel
        self.osVersion = osVersion
        self.workingDirectory = workingDirectory
    }
}

/// Drives a scan (screen 6): guidance, automatic captures at the planned
/// angles, the quality report, package export, consent and the upload.
/// Face data never leaves the device without the professional's explicit
/// "Enviar" with the patient's recorded consent.
@MainActor
@Observable
public final class ScanSessionModel {
    public enum Phase: Equatable {
        case idle
        case starting
        case scanning
        case review
        case exporting
        case exported
        case uploading
        case uploaded
        case unavailable(String)
        case failed(String)
    }

    public private(set) var phase: Phase = .idle
    public private(set) var selectedMode: ScanMode = .truedepth
    /// Changes only before a scan starts.
    public var mode: ScanMode {
        get { selectedMode }
        set { if canChangeMode { selectedMode = newValue } }
    }

    /// The mode can change before a scan starts (also after "no TrueDepth").
    public var canChangeMode: Bool {
        switch phase {
        case .idle, .unavailable, .failed: return true
        default: return false
        }
    }

    /// The running capture source, for the camera preview.
    public var previewSource: (any FaceCaptureSource)? { source }
    /// "Fotos padronizadas junto": also capture front/left/right photos during a
    /// TrueDepth scan, exported as a second (photos-mode) package.
    public var includeStandardPhotos = true
    public private(set) var guidance: ScanGuidance?
    public private(set) var frames: [CapturedFrame] = []
    public private(set) var photoFrames: [CapturedFrame] = []
    public private(set) var report: ScanQualityReport?
    public private(set) var packages: [ScanPackageSummary] = []
    public private(set) var uploadProgress: Double = 0
    public private(set) var uploadedObjectIds: [String] = []
    public private(set) var processingJob: ScanProcessingJob?
    /// The 3D reconstruction started from this scan, followed live (the processing job id is its id).
    public private(set) var reconstruction: ReconstructionTracker?
    public private(set) var consentRecorded = false
    public private(set) var capabilities: FaceCaptureCapabilities?
    public var lastError: String?

    public let context: ScanContext
    private let api: any APIClient
    private let uploads: UploadService
    private let clock: any AppClock
    private let sourceFactory: @MainActor (ScanMode) -> (any FaceCaptureSource)?
    /// The clinic's `face3d` realtime channel (nil: the tracker reads the status again every few seconds).
    private let reconstructionUpdates: (@MainActor () async -> AsyncStream<RealtimeMessage>?)?
    private var source: (any FaceCaptureSource)?
    private var engine = ScanGuidanceEngine(plan: .trueDepth)
    private var photosEngine: ScanGuidanceEngine?
    private var samplesTask: Task<Void, Never>?
    private var uploadTask: Task<Void, Never>?
    private var capturing = false
    private var uploadJobIds: [UUID] = []

    public init(context: ScanContext, api: any APIClient, uploads: UploadService, clock: any AppClock = SystemClock(),
                sourceFactory: @escaping @MainActor (ScanMode) -> (any FaceCaptureSource)?,
                reconstructionUpdates: (@MainActor () async -> AsyncStream<RealtimeMessage>?)? = nil) {
        self.context = context
        self.reconstructionUpdates = reconstructionUpdates
        self.api = api
        self.uploads = uploads
        self.clock = clock
        self.sourceFactory = sourceFactory
    }

    // MARK: Gates

    public var canCapture: Bool { context.permissions.allows(.scanCapture) }
    public var canUpload: Bool { context.permissions.allows(.scanUpload) }
    public var canRecordConsent: Bool { context.permissions.allows(.consentRecord) }
    public var hasConsent: Bool {
        consentRecorded || context.session.patient.hasConsent(.faceCapture, at: clock.now())
    }

    /// Progress for the ring (both plans when photos are captured together).
    public var progress: Double {
        let total = engine.plan.targets.count + (photosEngine?.plan.targets.count ?? 0)
        guard total > 0 else { return 0 }
        return Double(engine.captured.count + (photosEngine?.captured.count ?? 0)) / Double(total)
    }

    // MARK: Scanning

    public func start() async {
        switch phase {
        case .idle, .failed, .unavailable: break
        default: return
        }
        guard canCapture else {
            phase = .unavailable(L10n.tr("scan.error.no_permission"))
            return
        }
        source?.stop()
        guard let source = sourceFactory(mode) else {
            phase = .unavailable(L10n.tr(mode == .truedepth ? "scan.error.no_truedepth" : "scan.error.no_camera"))
            return
        }
        self.source = source
        capabilities = source.capabilities
        frames = []
        photoFrames = []
        report = nil
        engine = ScanGuidanceEngine(plan: mode == .truedepth ? .trueDepth : .standardPhotos)
        photosEngine = (mode == .truedepth && includeStandardPhotos) ? ScanGuidanceEngine(plan: .standardPhotos) : nil
        phase = .starting
        do {
            try await source.start(mode: mode)
        } catch FaceCaptureError.cameraPermissionDenied {
            phase = .unavailable(L10n.tr("scan.error.camera_denied"))
            return
        } catch {
            phase = .unavailable(L10n.tr(mode == .truedepth ? "scan.error.no_truedepth" : "scan.error.no_camera"))
            return
        }
        phase = .scanning
        let stream = source.samples()
        samplesTask = Task { [weak self] in
            for await sample in stream {
                guard let self, !Task.isCancelled else { return }
                await self.handle(sample)
                if self.phase != .scanning { return }
            }
        }
    }

    func handle(_ sample: FaceTrackingSample) async {
        guard phase == .scanning, let source else { return }
        let g = engine.update(sample)
        guidance = g
        let photoTarget = photosEngine?.update(sample).captureTarget
        if !capturing, let target = g.captureTarget {
            capturing = true
            defer { capturing = false }
            do {
                let frame = try await source.capture(mode: mode)
                if frames.count < ScanPackageFormat.maxFrames {
                    frames.append(frame)
                    engine.markCaptured(target)
                }
            } catch {
                // A dropped frame is retried on the next matching sample.
            }
        }
        if !capturing, let target = photoTarget {
            capturing = true
            defer { capturing = false }
            if let frame = try? await source.capture(mode: .photos) {
                photoFrames.append(frame)
                photosEngine?.markCaptured(target)
            }
        }
        if engine.isComplete && (photosEngine?.isComplete ?? true) {
            finishScanning()
        }
    }

    /// Stops early (the professional decides the coverage is enough); the
    /// quality report still gates the export.
    public func finishScanning() {
        guard phase == .scanning || phase == .starting else { return }
        samplesTask?.cancel()
        source?.stop()
        report = ScanQualityReport.evaluate(frames: frames, mode: mode)
        phase = .review
    }

    /// Discards everything captured; nothing was sent.
    public func cancel() {
        samplesTask?.cancel()
        source?.stop()
        source = nil
        frames = []
        photoFrames = []
        report = nil
        guidance = nil
        for p in packages { try? FileManager.default.removeItem(at: p.url) }
        packages = []
        phase = .idle
    }

    /// Back to scanning to capture more angles.
    public func rescan() {
        cancel()
    }

    // MARK: Export

    public func export() async {
        guard phase == .review, let report, report.canExport else { return }
        phase = .exporting
        let frames = self.frames, photoFrames = self.photoFrames
        let base = ScanPackageMetadata(createdAt: clock.now(), appVersion: context.appVersion, deviceModel: context.deviceModel,
                                       osVersion: context.osVersion, mode: mode, subjectRef: context.session.patient.subjectRef,
                                       expressionCheck: report.expressionCheck)
        let directory = context.workingDirectory
        let stamp = Int(clock.now().timeIntervalSince1970)
        do {
            let written = try await Task.detached(priority: .userInitiated) { () throws -> [ScanPackageSummary] in
                try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
                var out: [ScanPackageSummary] = []
                let main = directory.appendingPathComponent("scan-\(base.mode.rawValue)-\(stamp).\(ScanPackageFormat.fileExtension)")
                out.append(try ScanPackageWriter().write(frames: frames, metadata: base, to: main))
                if !photoFrames.isEmpty {
                    var photos = base
                    photos.mode = .photos
                    photos.expressionCheck = ScanQualityReport.evaluate(frames: photoFrames, mode: .photos).expressionCheck
                    let url = directory.appendingPathComponent("scan-photos-\(stamp).\(ScanPackageFormat.fileExtension)")
                    out.append(try ScanPackageWriter().write(frames: Array(photoFrames.prefix(ScanPackageFormat.photosModeMaxFrames)), metadata: photos, to: url))
                }
                for summary in out {
                    let issues = ScanPackageValidator.validate(fileAt: summary.url)
                    if let first = issues.first { throw ScanPackageValidator.Failure.invalid(first) }
                }
                return out
            }.value
            packages = written
            phase = .exported
        } catch {
            lastError = L10n.tr("scan.error.export")
            phase = .review
        }
    }

    // MARK: Consent and upload

    /// The professional attests that the patient consented (the signed term
    /// lives in the patient record; this records the attestation, audited).
    public func recordConsent() async {
        guard canRecordConsent else { return }
        do {
            _ = try await api.send(API.Consents.Record(patientId: context.session.patient.id, purpose: .faceCapture,
                                                       sessionId: context.session.id, textVersion: "face_capture.v1"),
                                   options: RequestOptions(idempotencyKey: UUID().uuidString.lowercased()))
            consentRecorded = true
        } catch let error as APIError {
            lastError = error.message
        } catch {
            lastError = L10n.tr("error.generic")
        }
    }

    /// Sends the exported packages. Only from the explicit "Enviar" action.
    public func upload() async {
        guard phase == .exported, canUpload, hasConsent, !packages.isEmpty else { return }
        phase = .uploading
        uploadProgress = 0
        uploadJobIds = []
        let events = await uploads.events()
        do {
            for package in packages {
                let job = try await uploads.enqueue(fileURL: package.url, kind: .scanPackage, patientId: context.session.patient.id,
                                                    sessionId: context.session.id, contentType: ScanPackageFormat.contentType,
                                                    metadata: ["mode": package.mode.rawValue, "frames": String(package.frameCount)])
                uploadJobIds.append(job.id)
            }
        } catch {
            lastError = L10n.tr("upload.error.enqueue")
            phase = .exported
            return
        }
        uploadTask = Task { [weak self] in
            var progress: [UUID: Double] = [:]
            var results: [UUID: String] = [:]
            for await event in events {
                guard let self else { return }
                guard self.uploadJobIds.contains(event.job.id) else { continue }
                progress[event.job.id] = event.job.fractionCompleted
                self.uploadProgress = progress.values.reduce(0, +) / Double(self.uploadJobIds.count)
                if event.job.state == .completed, let id = event.job.result?.objectId { results[event.job.id] = id }
                if event.job.state == .failed {
                    self.lastError = event.job.lastError ?? L10n.tr("upload.error.generic")
                }
                if results.count == self.uploadJobIds.count {
                    // Same order as the packages: the TrueDepth package first.
                    self.uploadedObjectIds = self.uploadJobIds.compactMap { results[$0] }
                    self.uploadProgress = 1
                    self.phase = .uploaded
                    return
                }
            }
        }
    }

    /// Starts 3D reconstruction of the uploaded TrueDepth package. It costs
    /// money, so it only runs from an explicit, confirmed tap.
    public func startProcessing() async {
        guard phase == .uploaded, let scanId = uploadedObjectIds.first else { return }
        do {
            let job = try await api.send(API.Scans.Process(scanId: scanId), options: RequestOptions(idempotencyKey: "process-\(scanId)"))
            processingJob = job
            if reconstruction?.reconstructionId != job.jobId {
                reconstruction = ReconstructionTracker(reconstructionId: job.jobId, api: api)
            }
        } catch let error as APIError {
            lastError = error.message
        } catch {
            lastError = L10n.tr("error.generic")
        }
    }

    /// Follows the reconstruction until it finishes (the review screen runs this while it is shown).
    public func followReconstruction() async {
        guard let reconstruction else { return }
        let updates = await reconstructionUpdates?()
        await reconstruction.follow(updates)
    }

    /// Message key for the current guidance.
    public var guidanceText: String {
        switch phase {
        case .starting: return L10n.tr("scan.guide.starting")
        case .scanning: return L10n.tr((guidance?.message ?? .findFace).rawValue)
        default: return ""
        }
    }
}
