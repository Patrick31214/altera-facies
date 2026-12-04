import XCTest
@testable import Networking
@testable import NetworkingMock
import Core

final class UploadServiceTests: XCTestCase {
    func helenaPatient(_ client: MockAPIClient, _ result: SignInResult) async throws -> SessionContext {
        var c = Calendar(identifier: .gregorian)
        c.timeZone = Formatting.defaultTimeZone
        let d = c.dateComponents([.year, .month, .day], from: Date())
        let page = try await client.send(API.Agenda.Sessions(clinicId: result.memberships[0].clinicId,
                                                            day: String(format: "%04d-%02d-%02d", d.year!, d.month!, d.day!)))
        return page.items.first { $0.patient.displayName == "Helena Duarte" }!
    }

    func makeFile(size: Int, in dir: URL) throws -> URL {
        let url = dir.appendingPathComponent("scan-\(UUID().uuidString).afscan")
        try Data((0..<size).map { UInt8(($0 * 31) % 256) }).write(to: url)
        return url
    }

    func testMultipartUploadCompletes() async throws {
        let (client, _, result) = try await TestEnv.signedInClient()
        let session = try await helenaPatient(client, result)
        let dir = TestEnv.tempDir()
        let service = try UploadService(api: client, journal: MemoryDataStore(), filesDirectory: dir.appendingPathComponent("files"), sleeper: InstantSleeper())
        let file = try makeFile(size: 12 * 1024 * 1024 + 77, in: dir)
        let events = await service.events()
        let job = try await service.enqueue(fileURL: file, kind: .scanPackage, patientId: session.patient.id, sessionId: session.id,
                                            contentType: "application/vnd.afscan+zip", metadata: ["mode": "truedepth"])
        XCTAssertFalse(FileManager.default.fileExists(atPath: file.path), "the service owns the file")
        await service.waitForIdle()
        let maybeDone = await service.job(job.id)
        let done = try XCTUnwrap(maybeDone)
        XCTAssertEqual(done.state, .completed)
        XCTAssertEqual(done.receipts.count, 3)
        XCTAssertEqual(done.fractionCompleted, 1)
        let stored = await client.server.storedUploadBytes(done.result!.objectId)
        XCTAssertEqual(stored, Int64(12 * 1024 * 1024 + 77))
        XCTAssertFalse(FileManager.default.fileExists(atPath: service.filesDirectory.appendingPathComponent(done.fileName).path))

        var progress: [Double] = []
        for await e in events {
            progress.append(e.job.fractionCompleted)
            if e.job.state == .completed { break }
        }
        XCTAssertEqual(progress, progress.sorted(), "progress never goes backwards")
    }

    func testTheUploadEndsOnlyOnceTheServerCheckedTheFile() async throws {
        let (client, _, result) = try await TestEnv.signedInClient()
        let session = try await helenaPatient(client, result)
        let dir = TestEnv.tempDir()
        await client.server.scriptFileChecks([.processing, .processing, .available])
        let service = try UploadService(api: client, journal: MemoryDataStore(), filesDirectory: dir.appendingPathComponent("f"), sleeper: InstantSleeper())
        let job = try await service.enqueue(fileURL: try makeFile(size: 4096, in: dir), kind: .scanPackage, patientId: session.patient.id,
                                            sessionId: session.id, contentType: "application/vnd.afscan+zip")
        await service.waitForIdle()
        let maybeDone = await service.job(job.id)
        let done = try XCTUnwrap(maybeDone)
        XCTAssertEqual(done.state, .completed)
        XCTAssertNotNil(done.result)
        let calls = await client.server.fileCheckCalls
        XCTAssertEqual(calls, 3, "the service waits while the server is still checking")
    }

    func testAFileRefusedByTheServerCheckFailsWithoutRetrying() async throws {
        let (client, _, result) = try await TestEnv.signedInClient()
        let session = try await helenaPatient(client, result)
        let dir = TestEnv.tempDir()
        await client.server.scriptFileChecks([.rejected])
        let service = try UploadService(api: client, journal: MemoryDataStore(), filesDirectory: dir.appendingPathComponent("f"), sleeper: InstantSleeper())
        let job = try await service.enqueue(fileURL: try makeFile(size: 4096, in: dir), kind: .scanPackage, patientId: session.patient.id,
                                            sessionId: session.id, contentType: "application/vnd.afscan+zip")
        await service.waitForIdle()
        let maybeDone = await service.job(job.id)
        let failed = try XCTUnwrap(maybeDone)
        XCTAssertEqual(failed.state, .failed)
        XCTAssertEqual(failed.lastErrorCode, "file_rejected")
        XCTAssertNil(failed.result, "a refused file is never offered to the next step")
        let calls = await client.server.fileCheckCalls
        XCTAssertEqual(calls, 1)
    }

    func testConsentIsRequiredServerSide() async throws {
        let (client, _, result) = try await TestEnv.signedInClient()
        var c = Calendar(identifier: .gregorian)
        c.timeZone = Formatting.defaultTimeZone
        let d = c.dateComponents([.year, .month, .day], from: Date())
        let page = try await client.send(API.Agenda.Sessions(clinicId: result.memberships[0].clinicId, day: String(format: "%04d-%02d-%02d", d.year!, d.month!, d.day!)))
        let bianca = page.items.first { $0.patient.displayName == "Bianca Moura" }!
        let dir = TestEnv.tempDir()
        let service = try UploadService(api: client, journal: MemoryDataStore(), filesDirectory: dir.appendingPathComponent("f"), sleeper: InstantSleeper())
        let job = try await service.enqueue(fileURL: try makeFile(size: 1000, in: dir), kind: .scanPackage, patientId: bianca.patient.id,
                                            sessionId: bianca.id, contentType: "application/vnd.afscan+zip")
        await service.waitForIdle()
        let failed = await service.job(job.id)
        XCTAssertEqual(failed?.state, .failed)
        XCTAssertEqual(failed?.lastErrorCode, "consent_required")
    }

    func testResumesAfterInterruptionFromJournal() async throws {
        let (client, _, result) = try await TestEnv.signedInClient()
        let session = try await helenaPatient(client, result)
        let dir = TestEnv.tempDir()
        let journal = MemoryDataStore()
        let files = dir.appendingPathComponent("files")
        let first = try UploadService(api: client, journal: journal, filesDirectory: files, sleeper: InstantSleeper())
        let file = try makeFile(size: 11 * 1024 * 1024, in: dir)
        // Fail the 2nd part with "offline": first part succeeds, then the job waits for network.
        client.failNext("uploads.parts.put", with: APIError.client(.offline), afterSuccesses: 1)
        let job = try await first.enqueue(fileURL: file, kind: .scanPackage, patientId: session.patient.id, sessionId: session.id,
                                          contentType: "application/vnd.afscan+zip")
        await first.waitForIdle()
        let waiting = await first.job(job.id)
        XCTAssertEqual(waiting?.state, .waitingForNetwork)
        XCTAssertEqual(waiting?.receipts.map(\.partNumber), [1])

        // The app is relaunched: a new service reads the journal and resumes.
        let second = try UploadService(api: client, journal: journal, filesDirectory: files, sleeper: InstantSleeper())
        try await second.resumeAll()
        await second.waitForIdle()
        let done = await second.job(job.id)
        XCTAssertEqual(done?.state, .completed)
        XCTAssertEqual(done?.receipts.map(\.partNumber).sorted(), [1, 2, 3])
    }

    func testTransientErrorsRetryWithBackoffThenFail() async throws {
        let (client, _, result) = try await TestEnv.signedInClient()
        let session = try await helenaPatient(client, result)
        let dir = TestEnv.tempDir()
        let sleeper = InstantSleeper()
        let service = try UploadService(api: client, journal: MemoryDataStore(), filesDirectory: dir.appendingPathComponent("f"),
                                        sleeper: sleeper, retry: RetryPolicy(baseDelay: 1, maxDelay: 10, maxAttempts: 3))
        for _ in 0..<2 { client.failNext("uploads.create", with: APIError(code: .unavailable, message: "x", httpStatus: 503)) }
        let ok = try await service.enqueue(fileURL: try makeFile(size: 2000, in: dir), kind: .scanPackage, patientId: session.patient.id,
                                           sessionId: session.id, contentType: "application/vnd.afscan+zip")
        await service.waitForIdle()
        let okState = await service.job(ok.id)?.state
        XCTAssertEqual(okState, .completed)
        XCTAssertEqual(sleeper.slept.current.count, 2)

        for _ in 0..<3 { client.failNext("uploads.create", with: APIError(code: .unavailable, message: "x", httpStatus: 503)) }
        let bad = try await service.enqueue(fileURL: try makeFile(size: 2000, in: dir), kind: .scanPackage, patientId: session.patient.id,
                                            sessionId: session.id, contentType: "application/vnd.afscan+zip")
        await service.waitForIdle()
        let badJob = await service.job(bad.id)
        XCTAssertEqual(badJob?.state, .failed)
        try await service.retryJob(bad.id)
        await service.waitForIdle()
        let retried = await service.job(bad.id)?.state
        XCTAssertEqual(retried, .completed)
    }

    func testExpiredUploadStartsOver() async throws {
        let (client, _, result) = try await TestEnv.signedInClient()
        let session = try await helenaPatient(client, result)
        let dir = TestEnv.tempDir()
        let service = try UploadService(api: client, journal: MemoryDataStore(), filesDirectory: dir.appendingPathComponent("f"), sleeper: InstantSleeper())
        client.failNext("uploads.parts.put", with: APIError(code: .uploadExpired, message: "expired", httpStatus: 410))
        let job = try await service.enqueue(fileURL: try makeFile(size: 6 * 1024 * 1024, in: dir), kind: .scanPackage, patientId: session.patient.id,
                                            sessionId: session.id, contentType: "application/vnd.afscan+zip")
        await service.waitForIdle()
        let done = await service.job(job.id)
        XCTAssertEqual(done?.state, .completed)
    }

    func testRejectsOversizedPackages() async throws {
        let client = MockAPIClient(configuration: .instant)
        let dir = TestEnv.tempDir()
        let service = try UploadService(api: client, journal: MemoryDataStore(), filesDirectory: dir.appendingPathComponent("f"), sleeper: InstantSleeper())
        let url = dir.appendingPathComponent("big.afscan")
        _ = FileManager.default.createFile(atPath: url.path, contents: nil)
        let handle = try FileHandle(forWritingTo: url)
        try handle.truncate(atOffset: UInt64(UploadService.maxPackageBytes + 1))
        try handle.close()
        do {
            _ = try await service.enqueue(fileURL: url, kind: .scanPackage, patientId: PatientID(rawValue: "p"), sessionId: nil, contentType: "x")
            XCTFail("oversized accepted")
        } catch let e as UploadService.EnqueueError {
            XCTAssertEqual(e, .tooLarge(UploadService.maxPackageBytes + 1))
        }
    }
}

final class OutboxTests: XCTestCase {
    func header(_ id: IncidentID) -> IncidentHeader {
        IncidentHeader(id: id, sessionId: nil, patientId: nil, protocolId: ProtocolID(rawValue: "p"), protocolVersion: "1", startedAt: Date(), context: nil)
    }

    func event(_ id: String, _ incident: IncidentID) -> IncidentEvent {
        IncidentEvent(id: id, incidentId: incident, kind: .stepCompleted, stepId: "stop", occurredAt: Date(), elapsedSeconds: 5, note: nil, recordedBy: nil)
    }

    func testDeliversInOrderAndSurvivesRestart() async throws {
        let (client, _, _) = try await TestEnv.signedInClient()
        let store = MemoryDataStore()
        let incident = IncidentID(UUID())
        client.setOffline(true)
        let outbox = Outbox(api: client, store: store)
        try await outbox.enqueue(.openIncident(header(incident)))
        try await outbox.enqueue(.appendIncidentEvents(incident, [event("e1", incident)]))
        let offline = try await outbox.flush()
        XCTAssertEqual(offline, Outbox.FlushResult(delivered: 0, remaining: 2, failed: 0))

        client.setOffline(false)
        let restarted = Outbox(api: client, store: store)
        let flushed = try await restarted.flush()
        XCTAssertEqual(flushed.delivered, 2)
        let left = try await restarted.pending()
        XCTAssertEqual(left.count, 0)
        let stored = await client.server.recordedIncidentEvents(incident)
        XCTAssertEqual(stored.map(\.id), ["e1"])
    }

    func testPermanentFailureIsKeptAndBlocksItsGroupOnly() async throws {
        let (client, _, _) = try await TestEnv.signedInClient()
        let outbox = Outbox(api: client, store: MemoryDataStore())
        let orphan = IncidentID(UUID())
        let good = IncidentID(UUID())
        // Events for an incident the server never saw → 404, permanent.
        try await outbox.enqueue(.appendIncidentEvents(orphan, [event("x1", orphan)]))
        try await outbox.enqueue(.appendIncidentEvents(orphan, [event("x2", orphan)]))
        try await outbox.enqueue(.openIncident(header(good)))
        let result = try await outbox.flush()
        XCTAssertEqual(result.delivered, 1)
        XCTAssertEqual(result.failed, 1)
        XCTAssertEqual(result.remaining, 1, "the second orphan item waits behind the failed one")
        let items = try await outbox.pending()
        XCTAssertEqual(items.first?.state, .failed)
        XCTAssertNotNil(items.first?.lastError)
    }

    func testEndedSessionKeepsItemsPendingInOrderOnTheRealClient() async throws {
        let incident = IncidentID(UUID())
        let server = try APIServer(baseURL: "https://api.example.com", allowsLoopbackHTTP: false)
        let expired = ScriptedTransport.Reply.json(401, #"{"error":{"code":"session_expired","message":"Entre novamente"}}"#)
        let t = ScriptedTransport([expired])
        let store = MemoryDataStore()
        let api = URLSessionAPIClient(server: server, context: RotatingContext(canRefresh: false), http: t, sleeper: InstantSleeper())
        let outbox = Outbox(api: api, store: store)
        let first = try await outbox.enqueue(.openIncident(header(incident)))
        try await outbox.enqueue(.appendIncidentEvents(incident, [event("e1", incident)]))
        let result = try await outbox.flush()
        XCTAssertEqual(result, Outbox.FlushResult(delivered: 0, remaining: 2, failed: 0))
        XCTAssertEqual(t.count, 1)

        // Signed in again: the replay continues in order, with the same idempotency keys.
        let headerJSON = String(decoding: try JSONCoding.makeEncoder().encode(header(incident)), as: UTF8.self)
        let ok = ScriptedTransport([.json(201, headerJSON), .json(201, #"{"accepted":["e1"]}"#)])
        let replay = Outbox(api: URLSessionAPIClient(server: server, context: RotatingContext(), http: ok, sleeper: InstantSleeper()), store: store)
        let flushed = try await replay.flush()
        XCTAssertEqual(flushed.delivered, 2)
        XCTAssertEqual(ok.request(0).value(forHTTPHeaderField: "Idempotency-Key"), first.id)
        XCTAssertEqual(ok.request(0).url?.path, "/v1/incidents/\(incident.rawValue)")
    }
}
