import XCTest
@testable import VoiceClinic
import Core
import Networking
import NetworkingMock

/// Plays a dictation as the on-device recogniser would (growing partials).
@MainActor
final class ScriptedRecognizer: SpeechRecognizing {
    var isAvailable: Bool { true }
    let phrases: [String]
    var failure: SpeechFailure?
    private var continuation: AsyncStream<SpeechEvent>.Continuation?

    init(phrases: [String], failure: SpeechFailure? = nil) {
        self.phrases = phrases
        self.failure = failure
    }

    func start(locale: String) async throws -> AsyncStream<SpeechEvent> {
        if let failure { throw failure }
        let (stream, c) = AsyncStream<SpeechEvent>.makeStream()
        continuation = c
        var text = ""
        for p in phrases {
            text += (text.isEmpty ? "" : " ") + p
            c.yield(.level(0.6))
            c.yield(.transcript(text, isFinal: false))
        }
        c.yield(.transcript(text, isFinal: true))
        c.finish()
        return stream
    }

    func stop() { continuation?.finish() }
}

@MainActor
final class VoiceClinicModelTests: XCTestCase {
    final class Provider: RequestContextProvider, @unchecked Sendable {
        let ctx = LockIsolated(RequestContext(accessToken: nil, deviceId: "d", organizationId: nil, clinicId: nil, locale: "pt-BR", appVersion: "1"))
        func requestContext(refreshingIfNeeded: Bool) async throws -> RequestContext { ctx.current }
    }

    let mockup = ["Aplicado toxina A, quatro unidades na glabela e quatro no corregador esquerdo, lote TX-88A1.",
                  "Lábio superior 0,4 ml, lote AH-23F9.", "Sem intercorrências.", "Retorno em 14 dias."]

    func makeModel(recognizer: (any SpeechRecognizing)?, store: any DataStore = MemoryDataStore(),
                   permissions: PermissionSet = DevelopmentSeed.allMobilePermissions) async throws -> (VoiceClinicModel, MockAPIClient) {
        let clock = ManualClock(start: Date())
        let api = MockAPIClient(configuration: .instant, clock: clock)
        let p = Provider()
        api.attach(contextProvider: p)
        let ch = try await api.send(API.Auth.SignIn(email: "marina@aurora.dev", password: "Aurora#2026", deviceName: "t"), options: RequestOptions(idempotencyKey: "1"))
        let r = try await api.send(API.Auth.VerifyTOTP(challengeId: ch.challengeId, code: TOTP.code(secretBase32: "JBSWY3DPEHPK3PXP", at: clock.now())!), options: RequestOptions(idempotencyKey: "2"))
        p.ctx.withLock { $0.accessToken = r.tokens.accessToken; $0.organizationId = r.memberships[0].organizationId; $0.clinicId = r.memberships[0].clinicId }
        let session = DevelopmentSeed.sessions(day: clock.now(), now: clock.now())[0]
        let model = VoiceClinicModel(context: VoiceContext(session: session, permissions: permissions, locale: "pt-BR"), api: api,
                                     recognizer: recognizer, store: store, clock: clock)
        return (model, api)
    }

    func waitFor(_ c: @escaping @MainActor () -> Bool) async throws {
        let deadline = Date().addingTimeInterval(5)
        while !c() {
            if Date() > deadline { XCTFail("timeout"); return }
            try await Task.sleep(nanoseconds: 2_000_000)
        }
    }

    func testDictationStructureReviewConfirm() async throws {
        let (model, api) = try await makeModel(recognizer: ScriptedRecognizer(phrases: mockup))
        await model.startListening()
        try await waitFor { model.phase == .stopped }
        XCTAssertTrue(model.transcript.hasPrefix("Aplicado toxina A"))
        XCTAssertNil(model.draft, "nothing is structured without the explicit tap")

        await model.structure()
        XCTAssertEqual(model.phase, .drafted)
        let draft = try XCTUnwrap(model.draft)
        XCTAssertEqual(draft.lotCodes, ["TX-88A1", "AH-23F9"])
        XCTAssertEqual(draft.totals, [Quantity(8, .units), Quantity(0.4, .milliliters)])
        XCTAssertEqual(draft.intercurrences, [])
        XCTAssertEqual(draft.returnInDays, 14)

        await model.review()
        guard case .confirming(let proposal) = model.phase else { return XCTFail("\(model.phase)") }
        XCTAssertTrue(proposal.effects.contains("Estoque −8 U"))
        XCTAssertTrue(proposal.effects.contains("Estoque −0,4 ml"))
        let before = await api.server.createdRecords()
        XCTAssertTrue(before.isEmpty, "nothing saved before the human confirms")

        let saved = await model.confirm()
        XCTAssertTrue(saved)
        XCTAssertEqual(model.phase, .saved)
        let records = await api.server.createdRecords()
        XCTAssertEqual(records.count, 1)
    }

    func testEditingFixesWarnings() async throws {
        let (model, _) = try await makeModel(recognizer: ScriptedRecognizer(phrases: ["Toxina 4 U glabela."]))
        await model.startListening()
        try await waitFor { model.phase == .stopped }
        await model.structure()
        var app = try XCTUnwrap(model.draft?.applications.first)
        XCTAssertTrue(model.draft!.warnings.contains { $0.code == .lotMissing })
        app.lot = LotReference(code: "TX-88A1")
        app.quantity.value = 6
        model.updateApplication(app)
        XCTAssertFalse(model.draft!.warnings.contains { $0.code == .lotMissing })
        XCTAssertEqual(model.draft?.totals, [Quantity(6, .units)])
        model.setReturnDate(Date())
        XCTAssertFalse(model.draft!.warnings.contains { $0.code == .returnDateMissing })
    }

    func testOfflineKeepsTheDraftLocally() async throws {
        let store = MemoryDataStore()
        let (model, api) = try await makeModel(recognizer: ScriptedRecognizer(phrases: mockup), store: store)
        await model.startListening()
        try await waitFor { model.phase == .stopped }
        api.setOffline(true)
        await model.structure()
        XCTAssertTrue(model.savedOffline)
        XCTAssertEqual(model.phase, .stopped)
        // A relaunch restores the transcript from the (encrypted on device) store.
        let (restored, _) = try await makeModel(recognizer: nil, store: store)
        XCTAssertEqual(restored.transcript, model.transcript)
        XCTAssertEqual(restored.phase, .stopped)
    }

    func testOnDeviceUnavailableIsExplained() async throws {
        let (model, _) = try await makeModel(recognizer: ScriptedRecognizer(phrases: [], failure: .onDeviceUnavailable))
        await model.startListening()
        XCTAssertEqual(model.errorMessage, L10n.tr("voice.error.on_device"))
        XCTAssertEqual(model.phase, .idle)
    }

    func testATraceableProductWithoutItsLotIsNotProposed() async throws {
        let (model, api) = try await makeModel(recognizer: nil)
        model.editTranscript("Toxina 4 U glabela.")
        await model.structure()
        var app = try XCTUnwrap(model.draft?.applications.first)
        XCTAssertNil(app.lot)
        await model.review()
        XCTAssertEqual(model.phase, .drafted, "no proposal while a toxin has no lot")
        XCTAssertEqual(model.errorMessage, L10n.tr("voice.error.lot_required", ["count": "1"]))
        let records = await api.server.createdRecords()
        XCTAssertTrue(records.isEmpty)

        app.lot = LotReference(code: "TX-88A1")
        model.updateApplication(app)
        await model.review()
        guard case .confirming = model.phase else { return XCTFail("\(model.phase)") }
        XCTAssertNil(model.errorMessage)
    }

    func testTypedNoteWithoutSpeechIsStructuredLikeDictation() async throws {
        // No recognizer (Simulator, speech unavailable): the professional types the note.
        let (model, _) = try await makeModel(recognizer: nil)
        XCTAssertFalse(model.canDictate)
        XCTAssertTrue(model.canType)
        model.editTranscript(mockup.joined(separator: " "))
        XCTAssertEqual(model.phase, .stopped)
        await model.structure()
        XCTAssertEqual(model.phase, .drafted)
        XCTAssertFalse(model.draft?.applications.isEmpty ?? true)
        XCTAssertFalse(model.canType, "the transcript is fixed once a draft exists")
        model.editTranscript("outra coisa")
        XCTAssertNotEqual(model.transcript, "outra coisa")
    }

    func testClearingATypedNoteGoesBackToIdle() async throws {
        let (model, _) = try await makeModel(recognizer: nil)
        model.editTranscript("Toxina 20 unidades na glabela")
        XCTAssertEqual(model.phase, .stopped)
        model.editTranscript("   ")
        XCTAssertEqual(model.phase, .idle)
        let (denied, _) = try await makeModel(recognizer: nil, permissions: PermissionSet([.agendaRead]))
        XCTAssertFalse(denied.canType)
        denied.editTranscript("texto")
        XCTAssertEqual(denied.transcript, "")
    }

    func testWithoutPermissionNoDictation() async throws {
        let (model, _) = try await makeModel(recognizer: ScriptedRecognizer(phrases: mockup), permissions: PermissionSet([.agendaRead]))
        XCTAssertFalse(model.canDictate)
        await model.startListening()
        XCTAssertEqual(model.phase, .idle)
    }

    func testCancellingConfirmationRejectsTheProposal() async throws {
        let (model, api) = try await makeModel(recognizer: ScriptedRecognizer(phrases: mockup))
        await model.startListening()
        try await waitFor { model.phase == .stopped }
        await model.structure()
        await model.review()
        await model.cancelConfirmation()
        XCTAssertEqual(model.phase, .drafted)
        let records = await api.server.createdRecords()
        XCTAssertTrue(records.isEmpty)
    }
}
