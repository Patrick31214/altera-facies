import XCTest
@testable import Copilot
import Core
import Networking
import NetworkingMock
import VoiceClinic

@MainActor
final class FakeRecognizer: SpeechRecognizing {
    var isAvailable: Bool { true }
    func start(locale: String) async throws -> AsyncStream<SpeechEvent> {
        let (s, c) = AsyncStream<SpeechEvent>.makeStream()
        c.yield(.transcript("Tenho estoque", isFinal: false))
        c.yield(.transcript("Tenho estoque para amanhã?", isFinal: true))
        c.finish()
        return s
    }
    func stop() {}
}

@MainActor
final class CopilotModelTests: XCTestCase {
    final class Provider: RequestContextProvider, @unchecked Sendable {
        let ctx = LockIsolated(RequestContext(accessToken: nil, deviceId: "d", organizationId: nil, clinicId: nil, locale: "pt-BR", appVersion: "1"))
        func requestContext(refreshingIfNeeded: Bool) async throws -> RequestContext { ctx.current }
    }

    func make(permissions: PermissionSet = DevelopmentSeed.allMobilePermissions) async throws -> (CopilotModel, MockAPIClient) {
        let clock = ManualClock(start: Date())
        let api = MockAPIClient(configuration: .instant, clock: clock)
        let p = Provider()
        api.attach(contextProvider: p)
        let ch = try await api.send(API.Auth.SignIn(email: "marina@aurora.dev", password: "Aurora#2026", deviceName: "t"), options: RequestOptions(idempotencyKey: "1"))
        let r = try await api.send(API.Auth.VerifyTOTP(challengeId: ch.challengeId, code: TOTP.code(secretBase32: "JBSWY3DPEHPK3PXP", at: clock.now())!), options: RequestOptions(idempotencyKey: "2"))
        p.ctx.withLock { $0.accessToken = r.tokens.accessToken; $0.organizationId = r.memberships[0].organizationId; $0.clinicId = r.memberships[0].clinicId }
        return (CopilotModel(api: api, recognizer: FakeRecognizer(), permissions: permissions, locale: "pt-BR", clock: clock), api)
    }

    func testAskShowsStockCardAndProposalThatNeedsConfirmation() async throws {
        let (model, _) = try await make()
        await model.send("Tenho estoque para amanhã?")
        XCTAssertEqual(model.messages.count, 2)
        let answer = model.messages[1]
        guard case .stockCheck(_, let lines) = answer.blocks.first else { return XCTFail("no stock card") }
        XCTAssertEqual(lines.count, 3)
        let proposal = try XCTUnwrap(answer.proposals.first)
        XCTAssertEqual(proposal.status, .pending, "the AI proposes; nothing ran")
        model.requestDecision(proposal)
        await model.confirm()
        XCTAssertNil(model.pendingDecision)
        XCTAssertEqual(model.messages[1].proposals.first?.status, .executed)
    }

    func testRejectKeepsTheActionFromRunning() async throws {
        let (model, _) = try await make()
        await model.send("Tenho estoque para amanhã?")
        model.requestDecision(model.messages[1].proposals[0])
        await model.reject()
        XCTAssertEqual(model.messages[1].proposals.first?.status, .rejected)
    }

    func testWithoutConfirmPermissionNothingRuns() async throws {
        var perms = DevelopmentSeed.allMobilePermissions.granted
        perms.remove(.proposalsConfirm)
        let (model, _) = try await make(permissions: PermissionSet(perms))
        await model.send("Tenho estoque para amanhã?")
        model.requestDecision(model.messages[1].proposals[0])
        await model.confirm()
        XCTAssertEqual(model.messages[1].proposals.first?.status, .pending)
    }

    func testVoiceFillsInputButDoesNotSend() async throws {
        let (model, _) = try await make()
        await model.toggleListening()
        let deadline = Date().addingTimeInterval(2)
        while model.isListening && Date() < deadline { try await Task.sleep(nanoseconds: 1_000_000) }
        XCTAssertEqual(model.input, "Tenho estoque para amanhã?")
        XCTAssertTrue(model.messages.isEmpty, "speaking never sends by itself (AI calls cost money)")
        await model.send()
        XCTAssertEqual(model.messages.count, 2)
    }

    func testOfflineKeepsTheQuestion() async throws {
        let (model, api) = try await make()
        api.setOffline(true)
        await model.send("Quem precisa de retorno?")
        XCTAssertEqual(model.errorMessage, L10n.tr("copilot.offline"))
        XCTAssertEqual(model.input, "Quem precisa de retorno?")
    }

    func testListAnswersCarryDeepLinks() async throws {
        let (model, _) = try await make()
        await model.send("Quem precisa de retorno?")
        guard case .list(_, let items) = model.messages[1].blocks.first else { return XCTFail() }
        XCTAssertTrue(items.allSatisfy { $0.link?.hasPrefix("session/") == true })
    }

    final class StreamDouble: CopilotStreaming, @unchecked Sendable {
        let requested = LockIsolated<[String]>([])
        func textDeltas(streamId: String) async -> AsyncStream<String> {
            requested.withLock { $0.append(streamId) }
            let (s, c) = AsyncStream<String>.makeStream()
            c.yield("Sim, ")
            c.yield("há estoque.")
            return s
        }
    }

    func testStreamsTheAnswerWhileItIsWrittenAndKeepsTheFinalOne() async throws {
        let (base, api) = try await make()
        _ = base
        let stream = StreamDouble()
        let model = CopilotModel(api: api, recognizer: nil, permissions: DevelopmentSeed.allMobilePermissions, locale: "pt-BR", streaming: stream)
        await model.send("Tenho estoque para amanhã?")
        XCTAssertEqual(stream.requested.current.count, 1, "one stream per question, subscribed before asking")
        XCTAssertNil(model.streamingText, "the stream ends with the request")
        XCTAssertEqual(model.messages.last?.role, .assistant)
        XCTAssertFalse(model.isSending)
    }

    func testRealtimeStreamingTakesOnlyThisStreamsTextUntilDone() async throws {
        let (source, push) = AsyncStream<RealtimeMessage>.makeStream()
        let subscribed = LockIsolated<[String]>([])
        let streaming = RealtimeCopilotStreaming(userId: UserID(rawValue: "u1")) { channel in
            subscribed.withLock { $0.append(channel) }
            return source
        }
        let deltas = await streaming.textDeltas(streamId: "s1")
        XCTAssertEqual(subscribed.current, ["user:u1"])
        push.yield(.resync)
        push.yield(.event(type: "ai.stream", data: .object(["streamId": .string("s1"), "type": .string("text"), "delta": .string("Você tem ")])))
        push.yield(.event(type: "ai.stream", data: .object(["streamId": .string("other"), "type": .string("text"), "delta": .string("X")])))
        push.yield(.event(type: "notification.created", data: .object(["id": .string("n1")])))
        push.yield(.event(type: "ai.stream", data: .object(["streamId": .string("s1"), "type": .string("tool"), "delta": .string("stock.lots")])))
        push.yield(.event(type: "ai.stream", data: .object(["streamId": .string("s1"), "type": .string("text"), "delta": .string("3 frascos.")])))
        push.yield(.event(type: "ai.stream", data: .object(["streamId": .string("s1"), "type": .string("done")])))
        push.yield(.event(type: "ai.stream", data: .object(["streamId": .string("s1"), "type": .string("text"), "delta": .string("late")])))
        var text: [String] = []
        for await delta in deltas { text.append(delta) }
        XCTAssertEqual(text, ["Você tem ", "3 frascos."])
    }
}
