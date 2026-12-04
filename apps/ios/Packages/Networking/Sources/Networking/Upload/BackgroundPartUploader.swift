import Foundation
import Core

#if !canImport(FoundationNetworking)
/// Uploads parts on a background `URLSession`, so a scan package keeps travelling while the
/// app is suspended or after the system ends it. Each part is written to its own file (a
/// background upload must come from a file) and removed when its task ends.
///
/// If the app is relaunched to finish tasks, `UploadService.resumeAll()` asks the server which
/// parts arrived (`GET /uploads/{id}`), so a part finished in the background is never sent twice.
public final class BackgroundPartUploader: NSObject, PartUploadTransport, URLSessionDataDelegate, @unchecked Sendable {
    public static let defaultIdentifier = "uploads"

    private struct Pending {
        var continuation: CheckedContinuation<(Data, HTTPURLResponse), any Error>?
        var data = Data()
        var partFile: URL
    }

    private let state = LockIsolated<(pending: [Int: Pending], finishEvents: (@Sendable () -> Void)?)>(([:], nil))
    private let partsDirectory: URL
    private var session: URLSession!
    private let log = AppLogger(category: "uploads")

    /// - Parameter identifier: the background session identifier (one per app; the bundle id is prefixed).
    public init(identifier: String, partsDirectory: URL) throws {
        self.partsDirectory = partsDirectory
        super.init()
        try FileManager.default.createDirectory(at: partsDirectory, withIntermediateDirectories: true)
        let config = URLSessionConfiguration.background(withIdentifier: identifier)
        config.sessionSendsLaunchEvents = true
        config.isDiscretionary = false
        config.allowsCellularAccess = true
        config.httpShouldSetCookies = false
        config.httpCookieAcceptPolicy = .never
        config.urlCache = nil
        config.tlsMinimumSupportedProtocolVersion = .TLSv12
        config.timeoutIntervalForResource = 24 * 60 * 60
        let queue = OperationQueue()
        queue.maxConcurrentOperationCount = 1
        session = URLSession(configuration: config, delegate: self, delegateQueue: queue)
    }

    /// Called from `application(_:handleEventsForBackgroundURLSession:completionHandler:)`.
    public func handleBackgroundEvents(completion: @escaping @Sendable () -> Void) {
        state.withLock { $0.finishEvents = completion }
    }

    public func upload(_ request: URLRequest, fileURL: URL, offset: Int64, length: Int64) async throws -> (Data, HTTPURLResponse) {
        let partFile = partsDirectory.appendingPathComponent("\(UUID().uuidString).part")
        try FileSlice.read(fileURL, offset: offset, length: length).write(to: partFile, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
        let task = session.uploadTask(with: request, fromFile: partFile)
        task.taskDescription = request.url?.path
        return try await withTaskCancellationHandler {
            try await withCheckedThrowingContinuation { continuation in
                state.withLock { $0.pending[task.taskIdentifier] = Pending(continuation: continuation, partFile: partFile) }
                task.resume()
            }
        } onCancel: {
            task.cancel()
        }
    }

    // MARK: URLSessionDataDelegate

    public func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive data: Data) {
        state.withLock { $0.pending[dataTask.taskIdentifier]?.data.append(data) }
    }

    public func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: (any Error)?) {
        let pending = state.withLock { $0.pending.removeValue(forKey: task.taskIdentifier) }
        if let file = pending?.partFile { try? FileManager.default.removeItem(at: file) }
        guard let pending, let continuation = pending.continuation else {
            // Finished after a relaunch: the server has the part; UploadService reads it from the upload status.
            log.info("Background part finished without a waiting caller", ["path": .private(task.taskDescription ?? "")])
            return
        }
        if let error {
            continuation.resume(throwing: error)
        } else if let http = task.response as? HTTPURLResponse {
            continuation.resume(returning: (pending.data, http))
        } else {
            continuation.resume(throwing: APIError.client(.invalidResponse))
        }
    }

    public func urlSessionDidFinishEvents(forBackgroundURLSession session: URLSession) {
        let finish = state.withLock { s -> (@Sendable () -> Void)? in
            defer { s.finishEvents = nil }
            return s.finishEvents
        }
        if let finish { DispatchQueue.main.async { finish() } }
    }
}
#endif
