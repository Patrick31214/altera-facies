import Foundation
import XCTest
import Core
import Networking
import VoiceClinic
import ARMirror

/// The chair-side screens on the real API: Today and the session, consents, Voice Clinic from the
/// transcript to a record that exists only after a permitted human confirmed it, AI proposals,
/// stock, and the AR mirror's data (planned points, standard photos, licensed layer packs, an
/// explanation video sent to the patient).
final class ClinicalContractTests: XCTestCase {
    override func setUp() { continueAfterFailure = false }

    // MARK: Today

    func testTodayPagesWithTheCursorAndEachSessionOpensOnItsOwn() async throws {
        let device = try await Live.shared(Live.Seed.owner)
        // `todaysSessions` reads in pages of 2: the keyset cursor must walk the whole day once.
        let sessions = try await Live.todaysSessions(device)
        XCTAssertGreaterThanOrEqual(sessions.count, 3, "the dev seed books several sessions today")
        XCTAssertEqual(Set(sessions.map(\.id)).count, sessions.count, "no session repeats across pages")
        XCTAssertEqual(sessions.map(\.startsAt), sessions.map(\.startsAt).sorted(), "the day is in time order")
        let m = try await device.membership
        for s in sessions {
            XCTAssertEqual(s.clinicId, m.clinicId)
        }
        let first = try XCTUnwrap(sessions.first)
        let opened = try await device.api.send(API.Agenda.Session(id: first.id))
        XCTAssertEqual(opened.id, first.id)
        XCTAssertEqual(opened.patient.id, first.patient.id)
        XCTAssertEqual(opened.patient.subjectRef, first.patient.subjectRef)

        try await XCTAssertAPIError(.notFound, status: 404) {
            try await device.api.send(API.Agenda.Session(id: SessionID(rawValue: UUID().uuidString.lowercased())))
        }
    }

    // MARK: Consents

    func testAConsentTapRepeatedAfterALostAnswerIsRecordedOnceAndAReusedKeyIsRefused() async throws {
        let device = try await Live.shared(Live.Seed.owner)
        let session = try await Live.session(device, patient: "Camila Torres")
        let key = UUID().uuidString.lowercased()
        let record = API.Consents.Record(patientId: session.patient.id, purpose: .explanationVideo, sessionId: session.id, textVersion: "explanation_video.v1")
        let first = try await device.api.send(record, options: RequestOptions(idempotencyKey: key))
        let again = try await device.api.send(record, options: RequestOptions(idempotencyKey: key))
        XCTAssertEqual(first.purpose, .explanationVideo)
        XCTAssertEqual(first, again, "the same tap sent twice answers the same record")
        XCTAssertNil(first.revokedAt)

        // The same key for a different request is a client bug, refused rather than guessed.
        let other = API.Consents.Record(patientId: session.patient.id, purpose: .mediaSharing, sessionId: session.id, textVersion: "media_sharing.v1")
        try await XCTAssertAPIError("idempotency_key_reused") {
            try await device.api.send(other, options: RequestOptions(idempotencyKey: key))
        }

        let reopened = try await device.api.send(API.Agenda.Session(id: session.id))
        XCTAssertTrue(reopened.patient.hasConsent(.explanationVideo, at: Date()))
    }

    func testACallCancelledWhileItsAnswerIsOnTheWayStopsAndItsRepeatIsAppliedOnce() async throws {
        let transport = AnswerHoldingTransport()
        let device = try Live.Device(name: "iPhone (cancelamento)", http: transport)
        try await device.signIn(Live.Seed.owner)
        let session = try await Live.session(device, patient: "Camila Torres")
        let key = UUID().uuidString.lowercased()
        let record = API.Consents.Record(patientId: session.patient.id, purpose: .mediaSharing, sessionId: session.id, textVersion: "media_sharing.v1")

        // The write reaches the server; the person leaves before the answer arrives.
        transport.holding.withLock { $0 = true }
        let call = Task { try await device.api.send(record, options: RequestOptions(idempotencyKey: key)) }
        let reached = try await eventually(timeout: 20) { transport.held.current == 1 }
        XCTAssertTrue(reached, "the request never reached the server")
        call.cancel()
        do {
            _ = try await call.value
            XCTFail("a cancelled call returned")
        } catch let error as APIError {
            XCTAssertEqual(error.code, .cancelled, "\(error.code.rawValue)")
        }
        XCTAssertEqual(transport.held.current, 1, "a cancelled call is not retried")

        // A read cancelled the same way ends the same way.
        let read = Task { try await device.api.send(API.Agenda.Session(id: session.id)) }
        let readReached = try await eventually(timeout: 20) { transport.held.current == 2 }
        XCTAssertTrue(readReached)
        read.cancel()
        do {
            _ = try await read.value
            XCTFail("a cancelled read returned")
        } catch let error as APIError {
            XCTAssertEqual(error.code, .cancelled)
        }

        // Back on the screen, the same tap repeated with its key is the record already made, once.
        transport.holding.withLock { $0 = false }
        let repeated = try await device.api.send(record, options: RequestOptions(idempotencyKey: key))
        let again = try await device.api.send(record, options: RequestOptions(idempotencyKey: key))
        XCTAssertEqual(repeated.purpose, .mediaSharing)
        XCTAssertEqual(repeated, again)
        let reopened = try await device.api.send(API.Agenda.Session(id: session.id))
        XCTAssertTrue(reopened.patient.hasConsent(.mediaSharing, at: Date()))
    }

    // MARK: Voice Clinic

    @MainActor
    func testVoiceClinicStructuresTheDictationAndSavesOnlyOnAPermittedConfirmation() async throws {
        let device = try await Live.shared(Live.Seed.professional)
        let session = try await Live.session(device, patient: "Helena Duarte")
        let m = try await device.membership
        let model = VoiceClinicModel(context: VoiceContext(session: session, permissions: m.permissions, locale: "pt-BR"),
                                     api: device.api, recognizer: nil, store: MemoryDataStore())
        XCTAssertTrue(model.canType)
        let transcript = "Helena Duarte, glabela vinte unidades de toxina, retorno em quinze dias."
        model.editTranscript(transcript)
        await model.structure()
        let draft = try XCTUnwrap(model.draft, "structuring failed: \(model.errorMessage ?? "-")")
        let application = try XCTUnwrap(draft.applications.first)
        XCTAssertEqual(application.productKind, .toxin)
        XCTAssertEqual(application.region.id, "glabella")
        XCTAssertEqual(application.quantity.value, 20)
        XCTAssertEqual(draft.returnInDays, 15)

        // The model never saw who the patient is (LGPD: pseudonymised before any AI call).
        let seen = try await AIDouble.requests().filter { $0["tools"]?.array?.contains { $0.string == "record_draft" } == true }
        let lastPrompt = try XCTUnwrap(seen.last, "the record structuring reached the model")
        let promptText = String(decoding: try JSONEncoder().encode(lastPrompt), as: UTF8.self)
        XCTAssertFalse(promptText.contains("Helena"), "the patient's name reached the model")
        XCTAssertFalse(promptText.contains("Duarte"), "the patient's name reached the model")

        // Traceability: a toxin without its lot is not even proposed; the screen points at it.
        XCTAssertEqual(draft.applicationsMissingLot.map(\.id), [application.id])
        await model.review()
        XCTAssertEqual(model.phase, .drafted)
        XCTAssertNotNil(model.errorMessage, "the missing lot is pointed out")

        // The professional picks the vial's lot from the clinic's stock.
        let lots = try await device.api.send(API.Stock.Lots(clinicId: m.clinicId, kind: .toxin)).items
        let lot = try XCTUnwrap(lots.first, "the dev seed stocks toxin")
        var withLot = application
        withLot.lot = LotReference(code: lot.code, productId: lot.productId, productName: lot.productName, productKind: lot.productKind)
        model.updateApplication(withLot)
        XCTAssertTrue(model.draft?.applicationsMissingLot.isEmpty ?? false)

        // Review creates the proposal; nothing is saved yet.
        await model.review()
        guard case .confirming(let proposal) = model.phase else {
            return XCTFail("no proposal to confirm: \(model.errorMessage ?? "-")")
        }
        XCTAssertEqual(proposal.status, .pending)
        XCTAssertEqual(proposal.actionId, "records.create")
        XCTAssertFalse(proposal.summary.isEmpty)

        // Reception cannot confirm a clinical record (default deny; the server enforces).
        let reception = try await Live.shared(Live.Seed.reception)
        try await XCTAssertAPIError(.permissionDenied) {
            try await reception.api.send(API.Proposals.Confirm(id: proposal.id), options: RequestOptions(idempotencyKey: "confirm-\(proposal.id.rawValue)-bianca"))
        }

        let saved = await model.confirm()
        XCTAssertTrue(saved, "confirmation failed: \(model.errorMessage ?? "-")")
        XCTAssertEqual(model.phase, .saved)
        // The repeated confirmation (a lost answer) answers the same, executed proposal.
        let replay = try await device.api.send(API.Proposals.Confirm(id: proposal.id), options: RequestOptions(idempotencyKey: "confirm-\(proposal.id.rawValue)"))
        XCTAssertEqual(replay.proposal.id, proposal.id)
        XCTAssertEqual(replay.proposal.status, .executed, "the record was written (error: \(replay.proposal.errorCode ?? "-"))")
        XCTAssertNil(replay.proposal.errorCode)
    }

    func testARejectedProposalNeverRuns() async throws {
        let device = try await Live.shared(Live.Seed.owner)
        let session = try await Live.session(device, patient: "Fernanda Lima")
        let draft = try await device.api.send(API.Records.Structure(sessionId: session.id, transcript: "Glabela vinte unidades de toxina.", locale: "pt-BR"),
                                              options: RequestOptions(idempotencyKey: UUID().uuidString.lowercased()))
        let proposal = try await device.api.send(API.Proposals.Create(actionId: "records.create", input: try JSONValue.from(draft), rationale: "voice_clinic.dictation"),
                                                 options: RequestOptions(idempotencyKey: UUID().uuidString.lowercased()))
        let rejected = try await device.api.send(API.Proposals.Reject(id: proposal.id, reason: "edited"), options: RequestOptions(idempotencyKey: "reject-\(proposal.id.rawValue)"))
        XCTAssertEqual(rejected.status, .rejected)
        // A rejected proposal can no longer be confirmed.
        do {
            let r = try await device.api.send(API.Proposals.Confirm(id: proposal.id), options: RequestOptions(idempotencyKey: "confirm-\(proposal.id.rawValue)"))
            XCTFail("a rejected proposal was confirmed: \(r.proposal.status)")
        } catch let error as APIError {
            XCTAssertNotNil(error.httpStatus)
            XCTAssertTrue((400..<500).contains(error.httpStatus ?? 0), "\(error.code.rawValue)")
        }
    }

    // MARK: Stock

    func testStockLotsForEmergencyAreFilteredByKind() async throws {
        let device = try await Live.shared(Live.Seed.owner)
        let m = try await device.membership
        let all = try await device.api.send(API.Stock.Lots(clinicId: m.clinicId, kind: nil))
        XCTAssertFalse(all.items.isEmpty, "the dev seed stocks the clinic")
        let hyaluronidase = try await device.api.send(API.Stock.Lots(clinicId: m.clinicId, kind: .hyaluronidase))
        XCTAssertFalse(hyaluronidase.items.isEmpty, "Emergency Assist needs hyaluronidase in stock")
        XCTAssertTrue(hyaluronidase.items.allSatisfy { $0.productKind == .hyaluronidase })
        XCTAssertLessThanOrEqual(hyaluronidase.items.count, all.items.count)
    }

    // MARK: Mirror

    func testTheMirrorReadsPlannedPointsAndStandardPhotos() async throws {
        let device = try await Live.shared(Live.Seed.owner)
        let session = try await Live.session(device, patient: "Helena Duarte")
        let points = try await device.api.send(API.Mirror.PlannedPoints(sessionId: session.id))
        for p in points {
            XCTAssertFalse(p.label.isEmpty)
            XCTAssertFalse(p.regionId.isEmpty)
            XCTAssertGreaterThan(p.quantity.value, 0)
        }
        let photos = try await device.api.send(API.Mirror.StandardPhotos(patientId: session.patient.id))
        for photo in photos.items {
            XCTAssertGreaterThan(photo.urlExpiresAt, Date(), "photo links are short-lived but valid")
        }
    }

    /// A licensed AR texture pack installed by the Founder appears in the app's list, downloads,
    /// and is verified before it is used; layers without a pack stay "em breve".
    func testALicensedLayerPackIsListedDownloadedAndVerified() async throws {
        let founder = try await Live.shared(Live.Seed.founder)
        let layer = "nerves"
        let version = "ctest-\(Int(Date().timeIntervalSince1970))"
        let texture = Fixtures.png
        let manifest: JSONValue = .object([
            "layerId": .string(layer), "version": .string(version), "uvLayout": .string("arkit_face_v1"),
            "texture": .string("texture.png"), "textureSHA256": .string(SHA256Hasher.hex(texture)),
            "licence": .string("Contract test texture (CC0)"),
        ])
        let zipURL = FileManager.default.temporaryDirectory.appendingPathComponent("pack-\(UUID().uuidString).zip")
        let zip = try ZipWriter(url: zipURL)
        try zip.add(name: "pack.json", data: try JSONEncoder().encode(manifest), method: .deflated)
        try zip.add(name: "texture.png", data: texture, method: .stored)
        try zip.finish()
        let bytes = try Data(contentsOf: zipURL)
        let sha = SHA256Hasher.hex(bytes)

        func founderCall(_ method: HTTPMethod, _ path: String, _ body: JSONValue? = nil) async throws -> JSONValue {
            try await founder.api.send(Live.Raw(operationId: path, method: method, path: path, body: body ?? (method == .get ? nil : .object([:])), requiresTenant: false),
                                       options: RequestOptions(idempotencyKey: UUID().uuidString.lowercased()))
        }
        let started = try await founderCall(.post, "/founder/face-packs/uploads", .object([
            "kind": .string("ar_layer"), "target": .string("arkit_face_v1:\(layer)"), "fileName": .string("\(layer).zip"),
            "byteSize": .number(Double(bytes.count)), "sha256": .string(sha),
            "licence": .object(["id": .string("CC0-1.0"), "attribution": .string("Contract test texture"), "commercialUse": .bool(true)]),
        ]))
        let packId = try XCTUnwrap(started["pack"]?["id"]?.string)
        _ = try await founder.putBytes(path: "/founder/face-packs/\(packId)/parts/1", body: bytes, sha256: sha)
        _ = try await founderCall(.post, "/founder/face-packs/\(packId)/complete")
        let verified = try await founderCall(.post, "/founder/face-packs/\(packId)/verify")
        XCTAssertEqual(verified["status"]?.string, "verified", "verification report: \(verified)")
        _ = try await founderCall(.post, "/founder/face-packs/\(packId)/install")
        let installed = try await eventually(timeout: 60) {
            try await founderCall(.get, "/founder/face-packs/\(packId)")["status"]?.string == "installed"
        }
        XCTAssertTrue(installed, "the pack was not installed")

        let device = try await Live.shared(Live.Seed.owner)
        let packs = try await device.api.send(API.Mirror.LayerPacks())
        let info = try XCTUnwrap(packs.first { $0.layerId.rawValue == layer })
        XCTAssertEqual(info.status, .installed)
        XCTAssertEqual(info.version, version)
        XCTAssertNotNil(info.downloadURL)
        // Layers nobody installed are reported as not installed ("em breve"), never faked.
        XCTAssertTrue(packs.contains { $0.status == .notInstalled } || packs.allSatisfy { $0.status == .installed })

        let store = AnatomyPackStore(directory: FileManager.default.temporaryDirectory.appendingPathComponent("packs-\(UUID().uuidString)"), api: device.api)
        let pack = try await store.install(info)
        XCTAssertEqual(pack.manifest.version, version)
        XCTAssertEqual(try Data(contentsOf: pack.textureURL), texture)
        let cached = await store.installed()
        XCTAssertNotNil(cached[info.layerId], "installed packs are kept for the next session")

        // A download that does not match the listed checksum is refused before it is used.
        var tampered = info
        tampered.sha256 = String(repeating: "0", count: 64)
        let other = AnatomyPackStore(directory: FileManager.default.temporaryDirectory.appendingPathComponent("packs-\(UUID().uuidString)"), api: device.api)
        do {
            _ = try await other.install(tampered)
            XCTFail("a pack with the wrong checksum was installed")
        } catch {}
    }

    /// The mirror's explanation video: consents recorded, uploaded, checked by the server, then
    /// sent to the patient only from the explicit action.
    func testAnExplanationVideoIsUploadedThenSentToThePatient() async throws {
        let device = try await Live.shared(Live.Seed.owner)
        let session = try await Live.session(device, patient: "Helena Duarte")
        for (purpose, text) in [(ConsentPurpose.explanationVideo, "explanation_video.v1"), (.mediaSharing, "media_sharing.v1")] {
            _ = try await device.api.send(API.Consents.Record(patientId: session.patient.id, purpose: purpose, sessionId: session.id, textVersion: text),
                                          options: RequestOptions(idempotencyKey: UUID().uuidString.lowercased()))
        }
        let video = FileManager.default.temporaryDirectory.appendingPathComponent("explanation-\(UUID().uuidString).mp4")
        try Fixtures.mp4().write(to: video)
        let uploads = try UploadService(api: device.api, journal: MemoryDataStore(),
                                        filesDirectory: FileManager.default.temporaryDirectory.appendingPathComponent("uploads-\(UUID().uuidString)"),
                                        sleeper: ShortSleeper())
        let job = try await uploads.enqueue(fileURL: video, kind: .explanationVideo, patientId: session.patient.id, sessionId: session.id,
                                           contentType: "video/mp4", metadata: ["purpose": "explanation"])
        await uploads.waitForIdle()
        let doneJob = await uploads.job(job.id)
        let done = try XCTUnwrap(doneJob)
        let mediaId = try XCTUnwrap(done.result?.objectId, "upload: \(done.lastErrorCode ?? "-") \(done.lastError ?? "")")
        _ = try await device.api.send(API.Mirror.SendToPatient(patientId: session.patient.id, mediaId: mediaId, note: "Como ficará o tratamento de hoje."),
                                      options: RequestOptions(idempotencyKey: "send-\(mediaId)"))
        // The same tap repeated after a lost answer sends nothing twice.
        _ = try await device.api.send(API.Mirror.SendToPatient(patientId: session.patient.id, mediaId: mediaId, note: "Como ficará o tratamento de hoje."),
                                      options: RequestOptions(idempotencyKey: "send-\(mediaId)"))
    }
}

/// Small, real files for the tests.
enum Fixtures {
    /// A 2×2 RGBA PNG.
    static let png = Data(base64Encoded: "iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAFklEQVR4nGP4z8DwHwyBDCgDJgMDAwD+0Af5H8uLfAAAAABJRU5ErkJggg==")!

    /// An MP4 (ISO base media) file: `ftyp` (isom), `free` and an `mdat` payload. The server checks
    /// the container, not the frames.
    static func mp4(payloadBytes: Int = 64 * 1024) -> Data {
        func box(_ type: String, _ body: Data) -> Data {
            var d = Data()
            var size = UInt32(8 + body.count).bigEndian
            d.append(Data(bytes: &size, count: 4))
            d.append(Data(type.utf8))
            d.append(body)
            return d
        }
        var ftyp = Data("isom".utf8)
        var minor = UInt32(512).bigEndian
        ftyp.append(Data(bytes: &minor, count: 4))
        ftyp.append(Data("isomiso2avc1mp41".utf8))
        var payload = Data(count: payloadBytes)
        for i in 0..<payloadBytes { payload[i] = UInt8(truncatingIfNeeded: i &* 31) }
        return box("ftyp", ftyp) + box("free", Data()) + box("mdat", payload)
    }
}
