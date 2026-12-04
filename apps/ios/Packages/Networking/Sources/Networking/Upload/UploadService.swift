import Foundation
import Core

/// A file waiting to reach the server: a scan package, an explanation video or
/// an incident photo. Jobs are journaled on disk so they survive the app being
/// suspended or killed, and resume part by part.
public struct UploadJob: Codable, Sendable, Identifiable, Equatable {
    public enum State: String, Codable, Sendable {
        case queued
        case uploading
        case waitingForNetwork = "waiting_for_network"
        case completing
        case completed
        case failed
        case cancelled
    }

    public var id: UUID
    public var kind: UploadKind
    public var patientId: PatientID
    public var sessionId: SessionID?
    /// File name inside the service's files directory.
    public var fileName: String
    public var contentType: String
    public var byteSize: Int64
    public var sha256: String
    public var metadata: [String: String]
    public var createdAt: Date
    public var state: State
    public var remote: UploadSession?
    public var receipts: [UploadPartReceipt]
    public var createIdempotencyKey: String
    public var attempts: Int
    public var lastError: String?
    public var lastErrorCode: String?
    public var result: CompletedUpload?
    public var updatedAt: Date

    public var bytesUploaded: Int64 {
        guard let remote else { return 0 }
        return receipts.reduce(0) { sum, r in
            let start = Int64(r.partNumber - 1) * remote.partSize
            return sum + max(0, min(remote.partSize, byteSize - start))
        }
    }

    public var fractionCompleted: Double {
        if state == .completed { return 1 }
        guard byteSize > 0 else { return 0 }
        return min(1, Double(bytesUploaded) / Double(byteSize))
    }

    public var isActive: Bool {
        [.queued, .uploading, .waitingForNetwork, .completing].contains(state)
    }
}

public struct UploadEvent: Sendable, Equatable {
    public var job: UploadJob
    public var error: APIError?
}

/// Waits between retries; injectable so tests run instantly.
public protocol Sleeper: Sendable {
    func sleep(seconds: Double) async throws
}

public struct TaskSleeper: Sleeper {
    public init() {}
    public func sleep(seconds: Double) async throws {
        try await Task.sleep(nanoseconds: UInt64(max(0, seconds) * 1_000_000_000))
    }
}

public struct RetryPolicy: Sendable, Equatable {
    public var baseDelay: Double
    public var maxDelay: Double
    public var maxAttempts: Int

    public init(baseDelay: Double = 2, maxDelay: Double = 300, maxAttempts: Int = 8) {
        self.baseDelay = baseDelay
        self.maxDelay = maxDelay
        self.maxAttempts = maxAttempts
    }

    /// Exponential backoff with full jitter.
    public func delay(forAttempt attempt: Int, random: Double = Double.random(in: 0...1)) -> Double {
        let exp = min(maxDelay, baseDelay * pow(2, Double(max(0, attempt - 1))))
        return exp * (0.5 + random / 2)
    }
}

/// Uploads files through the `APIClient` in parts, with progress, resume after
/// interruption, retries with backoff and a journal on disk. Nothing is uploaded
/// unless the user asked for it (the caller enqueues from an explicit action
/// after consent).
public actor UploadService {
    public static let maxPackageBytes: Int64 = 150 * 1024 * 1024
    /// How long one attempt waits for the server's check of a completed upload.
    public static let fileCheckTimeout: TimeInterval = 120

    private let api: any APIClient
    private let journal: any DataStore
    public nonisolated let filesDirectory: URL
    private let clock: any AppClock
    private let sleeper: any Sleeper
    private let retry: RetryPolicy
    private let ids: UUIDv7Generator
    private let log = AppLogger(category: "uploads")

    private var jobsById: [UUID: UploadJob] = [:]
    private var running: [UUID: Task<Void, Never>] = [:]
    private var listeners: [UUID: AsyncStream<UploadEvent>.Continuation] = [:]
    private var networkAvailable = true
    private var loaded = false

    public init(api: any APIClient, journal: any DataStore, filesDirectory: URL, clock: any AppClock = SystemClock(),
                sleeper: any Sleeper = TaskSleeper(), retry: RetryPolicy = RetryPolicy()) throws {
        self.api = api
        self.journal = journal
        self.filesDirectory = filesDirectory
        self.clock = clock
        self.sleeper = sleeper
        self.retry = retry
        self.ids = UUIDv7Generator(clock: clock)
        try FileManager.default.createDirectory(at: filesDirectory, withIntermediateDirectories: true)
    }

    // MARK: Public API

    public enum EnqueueError: Error, Equatable {
        case fileMissing
        case tooLarge(Int64)
        case empty
    }

    /// Takes ownership of `fileURL` (moves it into the uploads directory),
    /// journals the job and starts uploading.
    @discardableResult
    public func enqueue(fileURL: URL, kind: UploadKind, patientId: PatientID, sessionId: SessionID?,
                        contentType: String, metadata: [String: String] = [:]) throws -> UploadJob {
        try loadIfNeeded()
        guard FileManager.default.fileExists(atPath: fileURL.path) else { throw EnqueueError.fileMissing }
        let size = ((try FileManager.default.attributesOfItem(atPath: fileURL.path))[.size] as? NSNumber)?.int64Value ?? 0
        guard size > 0 else { throw EnqueueError.empty }
        if kind == .scanPackage, size > Self.maxPackageBytes { throw EnqueueError.tooLarge(size) }

        let id = ids.next()
        let fileName = "\(id.uuidString.lowercased())-\(fileURL.lastPathComponent)"
        let destination = filesDirectory.appendingPathComponent(fileName)
        try FileManager.default.moveItem(at: fileURL, to: destination)
        let hash = try SHA256Hasher.hex(fileAt: destination)
        let now = clock.now()
        let job = UploadJob(id: id, kind: kind, patientId: patientId, sessionId: sessionId, fileName: fileName,
                            contentType: contentType, byteSize: size, sha256: hash, metadata: metadata, createdAt: now,
                            state: .queued, remote: nil, receipts: [], createIdempotencyKey: ids.next().uuidString.lowercased(),
                            attempts: 0, lastError: nil, lastErrorCode: nil, result: nil, updatedAt: now)
        try persist(job)
        start(job.id)
        return job
    }

    public func allJobs() throws -> [UploadJob] {
        try loadIfNeeded()
        return jobsById.values.sorted { $0.createdAt > $1.createdAt }
    }

    public func job(_ id: UUID) -> UploadJob? { jobsById[id] }

    /// A stream of every job change (progress, state, errors).
    public func events() -> AsyncStream<UploadEvent> {
        let id = UUID()
        let (stream, continuation) = AsyncStream<UploadEvent>.makeStream(bufferingPolicy: .bufferingNewest(64))
        listeners[id] = continuation
        continuation.onTermination = { [weak self] _ in
            Task { await self?.removeListener(id) }
        }
        return stream
    }

    /// Resumes every unfinished job (app launch, connectivity back, background task).
    public func resumeAll() throws {
        try loadIfNeeded()
        for job in jobsById.values where job.isActive {
            start(job.id)
        }
    }

    /// Waits for all running jobs (used by the background task handler and tests).
    public func waitForIdle() async {
        while let task = running.values.first {
            await task.value
        }
    }

    public func setNetworkAvailable(_ available: Bool) {
        let wasOffline = !networkAvailable
        networkAvailable = available
        if available && wasOffline {
            try? resumeAll()
        }
    }

    /// Stops a job. The local file is kept until the user retries or the job is
    /// superseded; nothing on the server is deleted.
    public func cancel(_ id: UUID) throws {
        running[id]?.cancel()
        running[id] = nil
        guard var job = jobsById[id], job.isActive else { return }
        job.state = .cancelled
        try persist(job)
    }

    public func retryJob(_ id: UUID) throws {
        guard var job = jobsById[id], job.state == .failed || job.state == .cancelled else { return }
        job.state = .queued
        job.attempts = 0
        job.lastError = nil
        job.lastErrorCode = nil
        try persist(job)
        start(id)
    }

    // MARK: Engine

    private func start(_ id: UUID) {
        guard running[id] == nil else { return }
        running[id] = Task { [weak self] in
            await self?.drive(id)
            await self?.finished(id)
        }
    }

    private func finished(_ id: UUID) {
        running[id] = nil
    }

    private func drive(_ id: UUID) async {
        while !Task.isCancelled, var job = jobsById[id], job.isActive {
            guard networkAvailable else {
                job.state = .waitingForNetwork
                try? persist(job)
                return
            }
            do {
                try await step(&job)
                if job.state == .completed { return }
            } catch let error as APIError {
                if Task.isCancelled { return }
                job = jobsById[id] ?? job
                if !(await handle(error, job: &job)) { return }
            } catch {
                job = jobsById[id] ?? job
                job.state = .failed
                job.lastError = String(describing: error)
                try? persist(job)
                log.error("Upload failed with a local error", ["job": .public(id.uuidString)])
                return
            }
        }
    }

    /// Returns true to keep going (after backoff), false to stop.
    private func handle(_ error: APIError, job: inout UploadJob) async -> Bool {
        job.lastError = error.message
        job.lastErrorCode = error.code.rawValue
        if error.code == .offline {
            job.state = .waitingForNetwork
            networkAvailable = false
            try? persist(job, error: error)
            return false
        }
        if error.code == .uploadExpired {
            // Start a new server-side upload; parts are re-sent.
            job.remote = nil
            job.receipts = []
            job.createIdempotencyKey = ids.next().uuidString.lowercased()
            job.state = .queued
            try? persist(job, error: error)
            return true
        }
        job.attempts += 1
        if error.isTransient || error.code == .checksumMismatch || error.code == .fileNotReady, job.attempts < retry.maxAttempts {
            job.state = .uploading
            try? persist(job, error: error)
            do {
                try await sleeper.sleep(seconds: retry.delay(forAttempt: job.attempts))
            } catch {
                return false
            }
            return true
        }
        job.state = .failed
        try? persist(job, error: error)
        log.warning("Upload stopped", ["job": .public(job.id.uuidString), "code": .public(error.code.rawValue)])
        return false
    }

    private func step(_ job: inout UploadJob) async throws {
        let fileURL = filesDirectory.appendingPathComponent(job.fileName)
        guard FileManager.default.fileExists(atPath: fileURL.path) else {
            job.state = .failed
            job.lastError = L10n.tr("upload.error.file_missing")
            try persist(job)
            return
        }

        if let remote = job.remote, remote.expiresAt <= clock.now() {
            throw APIError(code: .uploadExpired, message: L10n.tr("upload.error.expired"))
        }

        if job.remote == nil {
            job.state = .uploading
            try persist(job)
            let session = try await api.send(
                API.Uploads.Create(kind: job.kind, patientId: job.patientId, sessionId: job.sessionId,
                                   contentType: job.contentType, byteSize: job.byteSize, sha256: job.sha256, metadata: job.metadata),
                options: RequestOptions(idempotencyKey: job.createIdempotencyKey))
            job.remote = session
            job.receipts = []
            try persist(job)
        } else if job.receipts.count < (job.remote?.partCount ?? 0) {
            // Resuming: trust the server's view of which parts arrived.
            let status = try await api.send(API.Uploads.Status(uploadId: job.remote!.uploadId))
            if status.state == .expired {
                throw APIError(code: .uploadExpired, message: L10n.tr("upload.error.expired"))
            }
            job.receipts = status.receivedParts.sorted { $0.partNumber < $1.partNumber }
            job.state = .uploading
            try persist(job)
        }

        guard let remote = job.remote else { return }
        let have = Set(job.receipts.map(\.partNumber))
        for part in 1...max(1, remote.partCount) where !have.contains(part) {
            try Task.checkCancellation()
            let offset = Int64(part - 1) * remote.partSize
            let length = min(remote.partSize, job.byteSize - offset)
            guard length > 0 else { continue }
            let hash = try SHA256Hasher.hex(fileAt: fileURL, range: offset..<(offset + length))
            let receipt = try await api.uploadPart(UploadPartRequest(uploadId: remote.uploadId, partNumber: part, fileURL: fileURL,
                                                                     offset: offset, length: length, sha256: hash))
            guard receipt.sha256 == hash else {
                throw APIError(code: .checksumMismatch, message: L10n.tr("upload.error.checksum"))
            }
            job.receipts.append(receipt)
            job.attempts = 0
            try persist(job)
        }

        job.state = .completing
        try persist(job)
        let completed = try await api.send(API.Uploads.Complete(uploadId: remote.uploadId, parts: job.receipts.sorted { $0.partNumber < $1.partNumber }),
                                           options: RequestOptions(idempotencyKey: "complete-\(remote.uploadId.rawValue)"))
        // The upload is done for the app only once the server has checked the file: until then every
        // action on it (3D processing, sending to the patient) would answer `file_not_ready`.
        let check = try await awaitFileCheck(remote.uploadId)
        switch check.status {
        case .available:
            job.result = completed
            job.state = .completed
            job.lastError = nil
            job.lastErrorCode = nil
            try persist(job)
            // The server holds the file now; the local copy is no longer needed.
            try? FileManager.default.removeItem(at: fileURL)
            log.info("Upload completed", ["job": .public(job.id.uuidString), "bytes": .public(String(job.byteSize))])
        case .quarantined, .rejected:
            // The server refused the content itself: sending it again cannot succeed.
            job.state = .failed
            job.lastErrorCode = APIError.Code.fileRejected.rawValue
            job.lastError = L10n.tr("upload.error.rejected")
            try persist(job)
            try? FileManager.default.removeItem(at: fileURL)
            log.warning("Upload refused by the server's check", ["job": .public(job.id.uuidString), "reason": .public(check.reason ?? check.status.rawValue)])
        case .processing:
            throw APIError(code: .fileNotReady, message: L10n.tr("upload.error.checking"))
        }
    }

    /// Waits for the server's check of the file (seconds, usually). A check that takes longer than
    /// `fileCheckTimeout` ends this attempt with `file_not_ready`, which is retried like any
    /// transient error; nothing is uploaded again.
    private func awaitFileCheck(_ uploadId: UploadID) async throws -> UploadedFileCheck {
        let started = clock.now()
        var wait = 0.5
        while true {
            let check = try await api.send(API.Uploads.FileCheck(uploadId: uploadId))
            if check.status != .processing || clock.now().timeIntervalSince(started) >= Self.fileCheckTimeout { return check }
            try await sleeper.sleep(seconds: wait)
            wait = min(wait * 2, 3)
        }
    }

    // MARK: Journal

    private func loadIfNeeded() throws {
        guard !loaded else { return }
        loaded = true
        for key in try journal.keys() where key.hasPrefix("upload-") {
            if var job = try? journal.loadJSON(UploadJob.self, key) {
                // A job interrupted mid-flight resumes from the server's status.
                if job.state == .uploading || job.state == .completing { job.state = .queued }
                jobsById[job.id] = job
            }
        }
    }

    private func persist(_ job: UploadJob, error: APIError? = nil) throws {
        var job = job
        job.updatedAt = clock.now()
        jobsById[job.id] = job
        try journal.saveJSON(job, "upload-\(job.id.uuidString.lowercased()).json")
        let event = UploadEvent(job: job, error: error)
        for continuation in listeners.values { continuation.yield(event) }
    }

    private func removeListener(_ id: UUID) {
        listeners[id] = nil
    }
}
