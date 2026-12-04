import Foundation
import XCTest
import Core
import Networking
import FaceScan

/// The face scan end to end on the real stack: the `.afscan` package (rendered by the face engine
/// from its synthetic head) is uploaded in parts, the connection is cut, the app is closed, and the
/// next launch resumes the upload from what the server already has; the server validates the
/// package, the person confirms the 3D processing, and the app follows its status live over the
/// realtime channel until the head is ready.
final class ScanContractTests: XCTestCase {
    override func setUp() { continueAfterFailure = false }

    func fixture() throws -> URL {
        let source = URL(fileURLWithPath: try Live.env("SCAN_FIXTURE"))
        let copy = FileManager.default.temporaryDirectory.appendingPathComponent("scan-\(UUID().uuidString).afscan")
        try FileManager.default.copyItem(at: source, to: copy)
        return copy
    }

    func testScanUploadResumesAfterACutConnectionThenIsValidatedAndProcessedLive() async throws {
        let device = try await Live.shared(Live.Seed.owner)
        let session = try await Live.session(device, patient: "Helena Duarte")
        let m = try await device.membership
        let journal = MemoryDataStore()
        let files = FileManager.default.temporaryDirectory.appendingPathComponent("uploads-\(UUID().uuidString)", isDirectory: true)
        let package = try fixture()
        let size = try XCTUnwrap((try FileManager.default.attributesOfItem(atPath: package.path))[.size] as? NSNumber).int64Value

        // First launch: part 1 reaches the server, then the connection is cut and the app is closed.
        let cut = CuttingPartTransport(cutAt: 2)
        let heldSleeper = HeldSleeper()
        let firstClient = URLSessionAPIClient(server: device.server, context: device.session, parts: cut)
        let first = try UploadService(api: firstClient, journal: journal, filesDirectory: files, sleeper: heldSleeper,
                                      retry: RetryPolicy(baseDelay: 1, maxDelay: 2, maxAttempts: 8))
        let job = try await first.enqueue(fileURL: package, kind: .scanPackage, patientId: session.patient.id, sessionId: session.id,
                                          contentType: ScanPackageFormat.contentType,
                                          metadata: ["subjectRef": session.patient.subjectRef, "mode": "truedepth"])
        let cutHappened = try await eventually(timeout: 60) { cut.cuts.current > 0 }
        XCTAssertTrue(cutHappened, "the upload never reached part 2")
        let interruptedJob = await first.job(job.id)
        let interrupted = try XCTUnwrap(interruptedJob)
        let remote = try XCTUnwrap(interrupted.remote, "the server opened the multi-part upload")
        XCTAssertGreaterThan(remote.partCount, 1, "the fixture must need several parts (\(size) bytes, parts of \(remote.partSize))")
        XCTAssertEqual(cut.delivered.current, [1])
        XCTAssertNotEqual(interrupted.state, .completed)

        // What the server already holds survives the app being closed.
        let status = try await device.api.send(API.Uploads.Status(uploadId: remote.uploadId))
        XCTAssertEqual(status.receivedParts.map(\.partNumber), [1])

        // Next launch: a new upload service from the same journal resumes with the missing parts only.
        let counting = CountingPartTransport()
        let secondClient = URLSessionAPIClient(server: device.server, context: device.session, parts: counting)
        let second = try UploadService(api: secondClient, journal: journal, filesDirectory: files, sleeper: ShortSleeper())
        try await second.resumeAll()
        await second.waitForIdle()
        let finishedJob = await second.job(job.id)
        let finished = try XCTUnwrap(finishedJob)
        XCTAssertEqual(finished.state, .completed, "upload error: \(finished.lastErrorCode ?? "-") \(finished.lastError ?? "")")
        XCTAssertEqual(counting.delivered.current, Array(2...remote.partCount), "only the missing parts are sent again")
        let scanId = try XCTUnwrap(finished.result?.objectId)
        XCTAssertEqual(finished.result?.byteSize, size)

        // Live status: the clinic's 3D channel, followed before the processing starts.
        let realtime = device.realtime()
        let channel = RealtimeChannel.clinic(m.organizationId, m.clinicId, topic: RealtimeChannel.Topic.face3d)
        let events = Collector(await realtime.subscribe(channel))
        let subscribed = await events.next(timeout: 20) { $0.isResync }
        XCTAssertNotNil(subscribed, "the realtime subscription to \(channel) did not start")

        // Processing costs money: it starts only from the person's confirmed tap (an explicit call here).
        let processing = try await device.api.send(API.Scans.Process(scanId: scanId), options: RequestOptions(idempotencyKey: "process-\(scanId)"))
        XCTAssertEqual(processing.scanId, scanId)
        // The same confirmation sent twice (a lost answer) queues one job.
        let again = try await device.api.send(API.Scans.Process(scanId: scanId), options: RequestOptions(idempotencyKey: "process-\(scanId)"))
        XCTAssertEqual(again.jobId, processing.jobId)

        let tracker = await MainActor.run { ReconstructionTracker(reconstructionId: processing.jobId, api: device.api) }
        let follow = Task { await tracker.follow(await realtime.subscribe(channel), pollEvery: 30) }
        let progress = await events.next(timeout: 120) { $0.eventType == "face3d.reconstruction.progress" && $0.eventData?["reconstructionId"]?.string == processing.jobId }
        XCTAssertNotNil(progress, "no live progress for the reconstruction")
        let done = try await eventually(timeout: 420, every: 1) { await MainActor.run { tracker.isFinished } }
        follow.cancel()
        await realtime.stop()
        let state = await MainActor.run { tracker.status?.state }
        let failure = await MainActor.run { tracker.errorMessage }
        XCTAssertTrue(done, "3D processing did not finish")
        XCTAssertEqual(state, .succeeded, "3D processing failed: \(failure ?? "-")")
        let finishedEvent = events.all.contains { $0.eventType == "face3d.reconstruction.finished" }
        XCTAssertTrue(finishedEvent, "the end was announced on the realtime channel")

        // The result: the head, downloaded and checked like every file the app keeps.
        let result = try await device.api.send(API.Face3D.Reconstruction(reconstructionId: processing.jobId, includeHead: true))
        let head = try XCTUnwrap(result.head, "a finished reconstruction carries its head")
        XCTAssertEqual(head.fidelity, "precise", "a TrueDepth scan gives a precise head")
        let headURL = try XCTUnwrap(URL(string: head.headUrl))
        let file = try await device.api.download(DownloadRequest(url: headURL, expectedSHA256: nil,
                                                                 destination: FileManager.default.temporaryDirectory.appendingPathComponent("head-\(UUID().uuidString).glb")))
        let bytes = try Data(contentsOf: file)
        XCTAssertEqual(bytes.prefix(4), Data("glTF".utf8), "the head is a binary glTF")
    }

    func testADamagedPackageIsRefusedBeforeAnythingIsQueuedOrCharged() async throws {
        let device = try await Live.shared(Live.Seed.owner)
        let session = try await Live.session(device, patient: "Juliana Prado")
        // The fixture with one frame's face data cut: a real ZIP, a broken package.
        let dir = URL(fileURLWithPath: try Live.env("SCAN_FIXTURE_DIR"))
        let broken = FileManager.default.temporaryDirectory.appendingPathComponent("broken-\(UUID().uuidString).afscan")
        let zip = try ZipWriter(url: broken)
        let names = try FileManager.default.subpathsOfDirectory(atPath: dir.path).filter { !$0.hasSuffix("/") }.sorted()
        for name in names {
            var isDir: ObjCBool = false
            FileManager.default.fileExists(atPath: dir.appendingPathComponent(name).path, isDirectory: &isDir)
            if isDir.boolValue { continue }
            var data = try Data(contentsOf: dir.appendingPathComponent(name))
            if name == "frames/0001_face.json" { data = Data(#"{"imageWidth":960,"imageHeight":1280,"faceVertices":[[0,0]]}"#.utf8) }
            try zip.add(name: name, data: data, method: name.hasSuffix(".jpg") ? .stored : .deflated)
        }
        try zip.finish()

        let uploads = try UploadService(api: device.api, journal: MemoryDataStore(),
                                        filesDirectory: FileManager.default.temporaryDirectory.appendingPathComponent("uploads-\(UUID().uuidString)"),
                                        sleeper: ShortSleeper())
        let job = try await uploads.enqueue(fileURL: broken, kind: .scanPackage, patientId: session.patient.id, sessionId: session.id,
                                           contentType: ScanPackageFormat.contentType, metadata: ["subjectRef": session.patient.subjectRef, "mode": "truedepth"])
        await uploads.waitForIdle()
        let uploadedJob = await uploads.job(job.id)
        let uploaded = try XCTUnwrap(uploadedJob)
        let scanId = try XCTUnwrap(uploaded.result?.objectId, "upload: \(uploaded.lastErrorCode ?? "-") \(uploaded.lastError ?? "")")
        do {
            _ = try await device.api.send(API.Scans.Process(scanId: scanId), options: RequestOptions(idempotencyKey: "process-\(scanId)"))
            XCTFail("a damaged package must be refused")
        } catch let error as APIError {
            XCTAssertEqual(error.code, .scanPackageInvalid)
            XCTAssertEqual(error.httpStatus, 422)
            let problems = error.details?["problems"]?.array ?? []
            XCTAssertTrue(problems.contains { $0["at"]?.string?.hasPrefix("frames/0001_face.json") == true },
                          "the refusal says exactly what is wrong: \(String(describing: error.details))")
        }
    }
}
