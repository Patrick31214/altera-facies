import XCTest
@testable import ARMirror
import Core
import Networking
import NetworkingMock

let allShapes = ["browDownLeft", "browDownRight", "browInnerUp", "browOuterUpLeft", "browOuterUpRight", "cheekPuff", "cheekSquintLeft", "cheekSquintRight",
                 "eyeBlinkLeft", "eyeBlinkRight", "eyeLookDownLeft", "eyeLookDownRight", "eyeLookInLeft", "eyeLookInRight", "eyeLookOutLeft", "eyeLookOutRight",
                 "eyeLookUpLeft", "eyeLookUpRight", "eyeSquintLeft", "eyeSquintRight", "eyeWideLeft", "eyeWideRight", "jawForward", "jawLeft", "jawOpen", "jawRight",
                 "mouthClose", "mouthDimpleLeft", "mouthDimpleRight", "mouthFrownLeft", "mouthFrownRight", "mouthFunnel", "mouthLeft", "mouthLowerDownLeft",
                 "mouthLowerDownRight", "mouthPressLeft", "mouthPressRight", "mouthPucker", "mouthRight", "mouthRollLower", "mouthRollUpper", "mouthShrugLower",
                 "mouthShrugUpper", "mouthSmileLeft", "mouthSmileRight", "mouthStretchLeft", "mouthStretchRight", "mouthUpperUpLeft", "mouthUpperUpRight",
                 "noseSneerLeft", "noseSneerRight", "tongueOut"]

func shapes(_ values: [String: Float]) -> [String: Float] {
    var s = Dictionary(uniqueKeysWithValues: allShapes.map { ($0, Float(0)) })
    for (k, v) in values { s[k] = v }
    return s
}

final class MuscleMappingTests: XCTestCase {
    func testCatalogUsesOnlyRealARKitBlendShapes() {
        let names = Set(allShapes)
        for m in MuscleCatalog.all {
            for key in m.inputs.keys { XCTAssertTrue(names.contains(key), "\(m.id) uses unknown blend shape \(key)") }
            XCTAssertEqual(m.anchor.count, 3)
            XCTAssertGreaterThan(m.gain, 0)
        }
        // Required by the brief.
        for group in ["corrugator", "procerus", "frontalis", "orbicularis_oculi", "zygomaticus_major", "masseter"] {
            XCTAssertTrue(MuscleCatalog.groupIds.contains(group), group)
        }
        XCTAssertEqual(MuscleCatalog.muscle("masseter.left")?.confidence, .indirect)
    }

    func testFrownActivatesCorrugatorAndProcerus() {
        let raw = MuscleActivationEstimator.raw(shapes(["browDownLeft": 0.6, "browDownRight": 0.55, "noseSneerLeft": 0.2, "noseSneerRight": 0.2]))
        XCTAssertEqual(raw["corrugator.left"]!, 0.75, accuracy: 0.001)
        XCTAssertEqual(raw["corrugator.right"]!, 0.6875, accuracy: 0.001)
        let procerus: Float = (0.18 + 0.165 + 0.08) * 1.3
        XCTAssertEqual(raw["procerus"]!, procerus, accuracy: 0.001)
        XCTAssertEqual(raw["frontalis"]!, 0, accuracy: 0.0001)
        XCTAssertEqual(raw["zygomaticus_major.left"]!, 0, accuracy: 0.0001)
    }

    func testSideSpecificMuscles() {
        let raw = MuscleActivationEstimator.raw(shapes(["mouthSmileLeft": 0.8]))
        XCTAssertEqual(raw["zygomaticus_major.left"]!, 1, accuracy: 0.0001, "clamped at 100 %")
        XCTAssertEqual(raw["zygomaticus_major.right"]!, 0, accuracy: 0.0001)
        let grouped = MuscleActivationEstimator.group(raw)
        XCTAssertEqual(grouped.first?.groupId, "zygomaticus_major")
        XCTAssertEqual(grouped.first?.left ?? 0, 1, accuracy: 0.0001)
        XCTAssertEqual(grouped.first?.right ?? 1, 0, accuracy: 0.0001)
    }

    func testRaisedBrowsActivateFrontalis() {
        let raw = MuscleActivationEstimator.raw(shapes(["browInnerUp": 0.8, "browOuterUpLeft": 0.7, "browOuterUpRight": 0.7]))
        let frontalis: Float = min(1, 0.75 * 1.25)
        XCTAssertEqual(raw["frontalis"]!, frontalis, accuracy: 0.001)
    }

    func testSmoothingFollowsWithTimeConstant() {
        var e = MuscleActivationEstimator(timeConstant: 0.1)
        _ = e.update(shapes([:]), timestamp: 0)
        let a = e.update(shapes(["browDownLeft": 0.8]), timestamp: 0.1)
        let corr = a.first { $0.groupId == "corrugator" }!.value
        XCTAssertEqual(corr, Float(1 - exp(-1.0)) * 1.0, accuracy: 0.01, "one time constant ≈ 63 %")
        var last: Float = 0
        for i in 2...20 { last = e.update(shapes(["browDownLeft": 0.8]), timestamp: Double(i) * 0.1).first { $0.groupId == "corrugator" }!.value }
        XCTAssertEqual(last, 1, accuracy: 0.001)
    }

    func testExpressionGuide() {
        let frown = MuscleActivationEstimator.group(MuscleActivationEstimator.raw(shapes(["browDownLeft": 0.7, "browDownRight": 0.7, "noseSneerLeft": 0.3, "noseSneerRight": 0.3])))
        let frownExpr = GuidedExpression.all.first { $0.id == "frown" }!
        let smileExpr = GuidedExpression.all.first { $0.id == "smile" }!
        let neutral = GuidedExpression.all.first { $0.id == "neutral" }!
        XCTAssertTrue(frownExpr.isPerformed(frown))
        XCTAssertFalse(smileExpr.isPerformed(frown))
        XCTAssertFalse(neutral.isPerformed(frown))
        XCTAssertTrue(neutral.isPerformed(MuscleActivationEstimator.group(MuscleActivationEstimator.raw(shapes(["eyeLookInLeft": 0.9])))))
    }
}

final class LayerAndBindingTests: XCTestCase {
    func testAvailabilityNeverFakesAnatomy() {
        XCTAssertEqual(LayerAvailabilityRules.availability(of: .muscles, installed: [], plannedPoints: 3, beforePhotos: 0), .comingSoon)
        XCTAssertEqual(LayerAvailabilityRules.availability(of: .vessels, installed: [.arteries], plannedPoints: 3, beforePhotos: 0), .comingSoon)
        XCTAssertEqual(LayerAvailabilityRules.availability(of: .vessels, installed: [.arteries, .veins], plannedPoints: 3, beforePhotos: 0), .available)
        // Built features with no data are "no data", never "Em breve".
        XCTAssertEqual(LayerAvailabilityRules.availability(of: .points, installed: [], plannedPoints: 0, beforePhotos: 0), .noData)
        XCTAssertEqual(LayerAvailabilityRules.availability(of: .points, installed: [], plannedPoints: 2, beforePhotos: 0), .available)
        XCTAssertEqual(LayerAvailabilityRules.availability(of: .beforeAfter, installed: [], plannedPoints: 2, beforePhotos: nil), .loading)
        XCTAssertEqual(Set(MirrorLayer.allCases.map(\.rawValue)), MirrorLayerKey.allowed, "deep link keys match the switcher")
    }

    func testSurfaceBindingFollowsTheMesh() {
        let mesh: [[Float]] = [[0, 0, 0], [0.01, 0.05, 0.05], [0.03, 0.08, 0.04]]
        let b = SurfaceBinding.bind([0.012, 0.051, 0.052], to: mesh)!
        XCTAssertEqual(b.vertexIndex, 1)
        var moved = mesh
        moved[1] = [0.01, 0.045, 0.05] // brows pulled down
        let p = b.position(on: moved)!
        XCTAssertEqual(p[1], 0.046, accuracy: 1e-6)
        XCTAssertNil(SurfaceBinding.bind([0, 0], to: mesh))
    }

    func testUVDiagnosticPattern() {
        let px = UVDiagnosticPattern.rgba(size: 64)
        XCTAssertEqual(px.count, 64 * 64 * 4)
        XCTAssertEqual(px[3], 255)
        XCTAssertEqual(px[0], 20, "grid line at the origin")
        let right = (5 * 64 + 63) * 4, left = (5 * 64 + 1) * 4
        XCTAssertGreaterThan(px[right], px[left], "red grows with U")
    }

    func testPackInstallVerifiesAndInstalls() async throws {
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent("packs-\(UUID().uuidString)")
        let api = MockAPIClient(configuration: .instant)
        let store = AnatomyPackStore(directory: dir, api: api)
        let empty = await store.installed()
        XCTAssertTrue(empty.isEmpty)

        let texture = Data(repeating: 0xAB, count: 4096)
        let manifest = AnatomyPackManifest(layerId: .muscles, version: "1.0", uvLayout: "arkit_face_v1", texture: "texture.png",
                                           textureSHA256: SHA256Hasher.hex(texture), licence: "Test licence")
        let zipURL = dir.deletingLastPathComponent().appendingPathComponent("pack-\(UUID().uuidString).zip")
        let zip = try ZipWriter(url: zipURL)
        try zip.add(name: "pack.json", data: try JSONCoding.makeEncoder().encode(manifest), method: .deflated)
        try zip.add(name: "texture.png", data: texture, method: .stored)
        try zip.finish()
        let zipData = try Data(contentsOf: zipURL)
        let url = URL(string: "https://cdn.example.invalid/packs/muscles.zip")!
        await api.server.registerDownload(url, data: zipData)

        let info = LayerPackInfo(layerId: .muscles, status: .installed, version: "1.0", downloadURL: url, sha256: SHA256Hasher.hex(zipData), byteSize: Int64(zipData.count), licence: "Test")
        let pack = try await store.install(info)
        XCTAssertEqual(pack.manifest.layerId, .muscles)
        await store.rescan()
        let installed = await store.installed()
        XCTAssertNotNil(installed[.muscles])

        // A wrong checksum is rejected and nothing is installed for that layer.
        let bad = LayerPackInfo(layerId: .nerves, status: .installed, version: "1", downloadURL: url, sha256: String(repeating: "0", count: 64), byteSize: nil, licence: nil)
        do { _ = try await store.install(bad); XCTFail("bad checksum accepted") } catch {}
        let after = await store.installed()
        XCTAssertNil(after[.nerves])
    }
}

@MainActor
final class FakeRecorder: ExplanationRecording {
    let dir: URL
    init(dir: URL) { self.dir = dir }
    func start() async throws {}
    func stop() async throws -> URL {
        let url = dir.appendingPathComponent("explanation-\(UUID().uuidString).mp4")
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        try Data(repeating: 1, count: 300_000).write(to: url)
        return url
    }
    func discard() {}
}

@MainActor
final class MirrorModelTests: XCTestCase {
    final class Provider: RequestContextProvider, @unchecked Sendable {
        let ctx = LockIsolated(RequestContext(accessToken: nil, deviceId: "d", organizationId: nil, clinicId: nil, locale: "pt-BR", appVersion: "1"))
        func requestContext(refreshingIfNeeded: Bool) async throws -> RequestContext { ctx.current }
    }

    func makeModel(patient: String = "Helena Duarte") async throws -> (MirrorModel, MockAPIClient) {
        let clock = ManualClock(start: Date())
        let api = MockAPIClient(configuration: .instant, clock: clock)
        let provider = Provider()
        api.attach(contextProvider: provider)
        let ch = try await api.send(API.Auth.SignIn(email: "marina@aurora.dev", password: "Aurora#2026", deviceName: "t"), options: RequestOptions(idempotencyKey: "1"))
        let r = try await api.send(API.Auth.VerifyTOTP(challengeId: ch.challengeId, code: TOTP.code(secretBase32: "JBSWY3DPEHPK3PXP", at: clock.now())!), options: RequestOptions(idempotencyKey: "2"))
        provider.ctx.withLock { $0.accessToken = r.tokens.accessToken; $0.organizationId = r.memberships[0].organizationId; $0.clinicId = r.memberships[0].clinicId }
        let session = DevelopmentSeed.sessions(day: clock.now(), now: clock.now()).first { $0.patient.displayName == patient }!
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent("mirror-\(UUID().uuidString)")
        let uploads = try UploadService(api: api, journal: MemoryDataStore(), filesDirectory: dir.appendingPathComponent("up"), clock: clock)
        let model = MirrorModel(context: MirrorContext(session: session, permissions: DevelopmentSeed.allMobilePermissions, plannerName: "Dra. Marina", diagnosticsAllowed: false),
                                api: api, uploads: uploads, packs: AnatomyPackStore(directory: dir.appendingPathComponent("packs"), api: api),
                                recorder: FakeRecorder(dir: dir.appendingPathComponent("rec")), clock: clock)
        return (model, api)
    }

    func testLoadShowsPointsAndNoFakeAnatomy() async throws {
        let (model, _) = try await makeModel()
        await model.load()
        XCTAssertEqual(model.plannedPoints?.map(\.label), ["T1", "T2", "T3", "T4"])
        XCTAssertEqual(model.availability(.muscles), .comingSoon)
        XCTAssertEqual(model.availability(.points), .available)
        XCTAssertEqual(model.availability(.beforeAfter), .noData)
        XCTAssertTrue(model.texturesForSelectedLayer.isEmpty)
        model.showUVDiagnostics = true
        XCTAssertFalse(model.showUVDiagnostics, "diagnostics are developer-only")
    }

    func testMetersFollowBlendShapes() async throws {
        let (model, _) = try await makeModel()
        model.selectedExpression = GuidedExpression.all.first { $0.id == "frown" }!
        for i in 0..<20 {
            model.ingest(blendShapes: shapes(["browDownLeft": 0.6, "browDownRight": 0.6, "noseSneerLeft": 0.3, "noseSneerRight": 0.3]), timestamp: Double(i) / 30)
        }
        XCTAssertEqual(model.topActivations.first?.groupId, "corrugator")
        XCTAssertTrue(model.expressionPerformed)
        model.trackingLost()
        XCTAssertFalse(model.isTracking)
        XCTAssertEqual(model.topActivations.first?.value, 0)
    }

    func testRecordUploadAndSend() async throws {
        let (model, api) = try await makeModel()
        XCTAssertTrue(model.canSend)
        await model.toggleRecording()
        guard case .recording = model.recording else { return XCTFail("\(model.recording)") }
        await model.toggleRecording()
        guard case .recorded = model.recording else { return XCTFail("\(model.recording)") }
        await model.sendToPatient(note: nil)
        XCTAssertEqual(model.recording, .sent)
        let sent = await api.server.mediaSent()
        XCTAssertEqual(sent.count, 1)
    }

    func testSendingNeedsConsent() async throws {
        let (model, _) = try await makeModel(patient: "Camila Rocha") // face capture only, no video consent
        XCTAssertFalse(model.canSend)
        await model.toggleRecording()
        await model.toggleRecording()
        await model.sendToPatient(note: nil)
        guard case .recorded = model.recording else { return XCTFail("sent without consent") }
    }
}

final class MirrorCatalogTests: XCTestCase {
    func testEveryMuscleExpressionAndLayerHasText() throws {
        let pt = try MessageCatalog.messages(for: "pt-BR")
        for group in MuscleCatalog.groupIds {
            XCTAssertNotNil(pt["muscle.\(group)"], group)
            XCTAssertNotNil(pt["muscle.\(group).action"], group)
        }
        for e in GuidedExpression.all {
            XCTAssertNotNil(pt[e.labelKey], e.id)
            XCTAssertNotNil(pt[e.explanationKey], e.id)
        }
        for l in MirrorLayer.allCases { XCTAssertNotNil(pt[l.labelKey], l.rawValue) }
        for p in DevelopmentSeed.plannedPoints() { XCTAssertNotNil(pt["region.\(p.regionId)"], p.regionId) }
    }
}
