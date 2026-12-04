import Foundation
import XCTest
import Core
import Networking
import Copilot

/// Copilot on the real API: the answer is streamed live over the person's realtime channel, and an
/// action the AI proposes runs only when a permitted human confirms it.
final class CopilotContractTests: XCTestCase {
    override func setUp() { continueAfterFailure = false }

    func testTheAnswerIsStreamedLiveAndMatchesTheFinalReply() async throws {
        let device = try await Live.shared(Live.Seed.owner)
        let user = try await device.userId()
        let realtime = device.realtime()
        let streaming = RealtimeCopilotStreaming(userId: user, realtime: realtime)
        let ready = Collector(await realtime.subscribe(RealtimeChannel.user(user)))
        _ = await ready.next(timeout: 20) { $0.isResync }

        let streamId = UUID().uuidString.lowercased()
        let deltas = Collector(await streaming.textDeltas(streamId: streamId))
        let reply = try await device.api.send(API.Copilot.Ask(conversationId: nil, message: "Como está a agenda de hoje?", viaVoice: false,
                                                              locale: "pt-BR", streamId: streamId),
                                              options: RequestOptions(idempotencyKey: UUID().uuidString.lowercased()))
        let text = try XCTUnwrap(reply.text)
        let complete = try await eventually(timeout: 20) { deltas.all.joined() == text }
        XCTAssertTrue(complete, "streamed: \(deltas.all.joined()) | final: \(text)")
        XCTAssertGreaterThan(deltas.all.count, 1, "the answer arrives in several pieces as it is written")
        XCTAssertTrue(reply.proposals.isEmpty)
        await realtime.stop()
    }

    @MainActor
    func testAProposalRunsOnlyAfterAPermittedHumanConfirmsIt() async throws {
        let device = try await Live.shared(Live.Seed.owner)
        let m = try await device.membership
        let user = try await device.userId()
        let realtime = device.realtime()
        let model = CopilotModel(api: device.api, recognizer: nil, permissions: m.permissions, locale: "pt-BR",
                                 streaming: RealtimeCopilotStreaming(userId: user, realtime: realtime))
        XCTAssertTrue(model.canUse)
        // A new name on every run: the stack may already hold the places earlier runs created.
        let place = "geladeira de apoio \(Hex.random(bytes: 3))"
        await model.send("Crie um novo local de estoque: \(place).")
        XCTAssertNil(model.errorMessage)
        let answer = try XCTUnwrap(model.messages.last)
        XCTAssertEqual(answer.role, .assistant)
        let proposal = try XCTUnwrap(answer.proposals.first, "the AI proposed the action")
        XCTAssertEqual(proposal.actionId, "stock.locations.create")
        XCTAssertEqual(proposal.status, .pending, "nothing ran yet")
        XCTAssertFalse(proposal.summary.isEmpty)

        // Reception is not permitted to decide it (the server refuses, whatever the app shows).
        let reception = try await Live.shared(Live.Seed.reception)
        do {
            _ = try await reception.api.send(API.Proposals.Confirm(id: proposal.id), options: RequestOptions(idempotencyKey: UUID().uuidString.lowercased()))
            XCTFail("reception confirmed someone else's proposal")
        } catch let error as APIError {
            XCTAssertTrue([.permissionDenied, .notFound].contains(error.code), "\(error.code.rawValue)")
        }

        model.requestDecision(proposal)
        XCTAssertEqual(model.pendingDecision?.id, proposal.id)
        await model.confirm()
        XCTAssertNil(model.errorMessage)
        XCTAssertNil(model.pendingDecision)
        let decided = try XCTUnwrap(model.messages.last?.proposals.first { $0.id == proposal.id })
        XCTAssertEqual(decided.status, .executed, "the location was created (error: \(decided.errorCode ?? "-"))")
        // A second confirmation (another tap, another key) is refused: the decision is final, the place exists once.
        await XCTAssertAPIError("proposal_not_pending") {
            try await device.api.send(API.Proposals.Confirm(id: proposal.id), options: RequestOptions(idempotencyKey: UUID().uuidString.lowercased()))
        }
        await realtime.stop()
    }
}
