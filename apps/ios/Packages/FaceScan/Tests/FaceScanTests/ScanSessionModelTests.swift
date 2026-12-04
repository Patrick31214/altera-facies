import XCTest
@testable import FaceScan
import Core
import Networking
import NetworkingMock

/// A capture source that plays a scripted head sweep (test double for ARKit).
final class ScriptedCaptureSource: FaceCaptureSource, @unchecked Sendable {
    let script: [FaceTrackingSample]
    let state = LockIsolated<(yaw: Float, listeners: [AsyncStream<FaceTrackingSample>.Continuation], started: Bool)>((0, [], false))
    var capabilities: FaceCaptureCapabilities { FaceCaptureCapabilities(supportsTrueDepth: true, providesBlendShapes: true, providesLightEstimate: true) }

    init(script: [FaceTrackingSample]) { self.script = script }

    func start(mode: ScanMode) async throws { state.withLock { $0.started = true } }
    func stop() { state.withLock { $0.listeners.forEach { $0.finish() } } }

    /// Pull-based: the next sample is produced only when the model asks for
    /// it, so a capture always sees the pose of the sample being handled.
    func samples() -> AsyncStream<FaceTrackingSample> {
        let index = LockIsolated(0)
        return AsyncStream(unfolding: { [self] in
            let i = index.withLock { v -> Int in defer { v += 1 }; return v }
            guard i < self.script.count else { return nil }
            self.state.withLock { $0.yaw = self.script[i].pose.yawDeg }
            return self.script[i]
        })
    }

    func capture(mode: ScanMode) async throws -> CapturedFrame {
        let yaw = state.current.yaw
        return mode == .truedepth ? Fixtures.trueDepthFrame(0, yaw: yaw) : Fixtures.photoFrame(0, yaw: yaw)
    }
}

@MainActor
final class ScanSessionModelTests: XCTestCase {
    func sweep() -> [FaceTrackingSample] {
        var out: [FaceTrackingSample] = []
        var t = 0.0
        func add(_ yaw: Float, _ pitch: Float) {
            t += 0.1
            out.append(FaceTrackingSample(timestamp: t, isTracked: true, pose: FacePose(yawDeg: yaw, pitchDeg: pitch, rollDeg: 0, distance: 0.32),
                                          ambientIntensity: 1000, blendShapes: Fixtures.blendShapes(0.05)))
        }
        for yaw in stride(from: Float(-46), through: 46, by: 1) { add(yaw, 0) }
        for yaw: Float in [20, 0, -20] {
            for p in stride(from: Float(0), through: 16, by: 1) { add(yaw, p) }
            for p in stride(from: Float(16), through: -16, by: -1) { add(yaw, p) }
            for p in stride(from: Float(-16), through: 0, by: 1) { add(yaw, p) }
        }
        return out
    }

    func makeModel(patient name: String = "Helena Duarte", permissions: PermissionSet = DevelopmentSeed.allMobilePermissions,
                   source: (any FaceCaptureSource)?) async throws -> (ScanSessionModel, MockAPIClient) {
        let clock = ManualClock(start: Date())
        let api = MockAPIClient(configuration: .instant, clock: clock)
        let provider = Provider()
        api.attach(contextProvider: provider)
        let ch = try await api.send(API.Auth.SignIn(email: "marina@aurora.dev", password: "Aurora#2026", deviceName: "t"), options: RequestOptions(idempotencyKey: "1"))
        let r = try await api.send(API.Auth.VerifyTOTP(challengeId: ch.challengeId, code: TOTP.code(secretBase32: "JBSWY3DPEHPK3PXP", at: clock.now())!),
                                   options: RequestOptions(idempotencyKey: "2"))
        provider.ctx.withLock { $0.accessToken = r.tokens.accessToken; $0.organizationId = r.memberships[0].organizationId; $0.clinicId = r.memberships[0].clinicId }
        let session = DevelopmentSeed.sessions(day: clock.now(), now: clock.now()).first { $0.patient.displayName == name }!
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent("scan-model-\(UUID().uuidString)")
        let uploads = try UploadService(api: api, journal: MemoryDataStore(), filesDirectory: dir.appendingPathComponent("uploads"), clock: clock)
        let ctx = ScanContext(session: session, permissions: permissions, appVersion: "1.0.0 (1)", deviceModel: "iPhone16,1", osVersion: "18.1",
                              workingDirectory: dir.appendingPathComponent("work"))
        return (ScanSessionModel(context: ctx, api: api, uploads: uploads, clock: clock, sourceFactory: { _ in source }), api)
    }

    final class Provider: RequestContextProvider, @unchecked Sendable {
        let ctx = LockIsolated(RequestContext(accessToken: nil, deviceId: "d", organizationId: nil, clinicId: nil, locale: "pt-BR", appVersion: "1"))
        func requestContext(refreshingIfNeeded: Bool) async throws -> RequestContext { ctx.current }
    }

    func waitFor(_ condition: @escaping @MainActor () -> Bool, timeout: Double = 30) async throws {
        let deadline = Date().addingTimeInterval(timeout)
        while !condition() {
            if Date() > deadline { XCTFail("timed out"); return }
            try await Task.sleep(nanoseconds: 5_000_000)
        }
    }

    func testFullScanExportsValidPackagesAndUploadsAfterConsent() async throws {
        let (model, api) = try await makeModel(source: ScriptedCaptureSource(script: sweep()))
        XCTAssertTrue(model.hasConsent)
        await model.start()
        try await waitFor { model.phase == .review }
        XCTAssertEqual(model.frames.count, CapturePlan.trueDepth.targets.count)
        XCTAssertEqual(model.photoFrames.count, 3, "front, left 45°, right 45° captured during the sweep")
        XCTAssertEqual(model.progress, 1)
        XCTAssertTrue(model.report?.canExport == true, "\(model.report?.issues ?? [])")

        await model.export()
        XCTAssertEqual(model.phase, .exported)
        XCTAssertEqual(model.packages.map(\.mode), [.truedepth, .photos])
        for p in model.packages { XCTAssertEqual(ScanPackageValidator.validate(fileAt: p.url), []) }

        await model.upload()
        try await waitFor { model.phase == .uploaded }
        XCTAssertEqual(model.uploadedObjectIds.count, 2)
        XCTAssertEqual(model.uploadProgress, 1)

        await model.startProcessing()
        XCTAssertEqual(model.processingJob?.state, .queued)
        _ = api
    }

    func testNoConsentBlocksUploadUntilRecorded() async throws {
        let (model, _) = try await makeModel(patient: "Bianca Moura", source: ScriptedCaptureSource(script: sweep()))
        XCTAssertFalse(model.hasConsent)
        await model.start()
        try await waitFor { model.phase == .review }
        await model.export()
        await model.upload()
        XCTAssertEqual(model.phase, .exported, "nothing leaves the device without consent")
        await model.recordConsent()
        XCTAssertTrue(model.hasConsent)
        await model.upload()
        try await waitFor { model.phase == .uploaded }
    }

    func testModeIsLockedWhileScanning() async throws {
        let (model, _) = try await makeModel(source: ScriptedCaptureSource(script: sweep()))
        model.mode = .photos
        XCTAssertEqual(model.mode, .photos)
        model.mode = .truedepth
        await model.start()
        model.mode = .photos
        XCTAssertEqual(model.mode, .truedepth, "the mode cannot change mid-scan")
        model.cancel()
        model.mode = .photos
        XCTAssertEqual(model.mode, .photos)
    }

    func testWithoutPermissionNothingStarts() async throws {
        let (model, _) = try await makeModel(permissions: PermissionSet([.agendaRead]), source: ScriptedCaptureSource(script: sweep()))
        await model.start()
        guard case .unavailable = model.phase else { return XCTFail("\(model.phase)") }
    }

    func testUnsupportedDeviceIsReportedNotFaked() async throws {
        let (model, _) = try await makeModel(source: nil)
        await model.start()
        XCTAssertEqual(model.phase, .unavailable(L10n.tr("scan.error.no_truedepth")))
    }

    func testCancelDiscardsEverything() async throws {
        let (model, _) = try await makeModel(source: ScriptedCaptureSource(script: sweep()))
        await model.start()
        try await waitFor { model.phase == .review }
        await model.export()
        let urls = model.packages.map(\.url)
        model.cancel()
        XCTAssertEqual(model.phase, .idle)
        XCTAssertTrue(model.frames.isEmpty)
        for u in urls { XCTAssertFalse(FileManager.default.fileExists(atPath: u.path)) }
    }

    func testEarlyFinishWithPoorCoverageCannotExport() async throws {
        let short = Array(sweep().prefix(30))
        let (model, _) = try await makeModel(source: ScriptedCaptureSource(script: short))
        await model.start()
        try await waitFor { model.frames.count >= 2 }
        model.finishScanning()
        XCTAssertEqual(model.phase, .review)
        XCTAssertEqual(model.report?.canExport, false)
        await model.export()
        XCTAssertEqual(model.phase, .review)
    }
}
