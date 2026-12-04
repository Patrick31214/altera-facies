import XCTest
@testable import Networking
import Core
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif

final class StepUpHandlerDouble: StepUpHandling, @unchecked Sendable {
    let answer: Bool
    let asked = LockIsolated(0)
    init(answer: Bool) { self.answer = answer }
    func reauthenticate(reason: APIError) async -> Bool {
        asked.withLock { $0 += 1 }
        return answer
    }
}

final class StepUpRetryingClientTests: XCTestCase {
    let server = try! APIServer(baseURL: "https://api.example.com", allowsLoopbackHTTP: false)
    let stepUp = ScriptedTransport.Reply.json(403, #"{"error":{"code":"step_up_required","message":"Confirme que é você"}}"#)

    func client(_ t: ScriptedTransport, handler: StepUpHandlerDouble?) -> StepUpRetryingClient {
        let c = StepUpRetryingClient(base: URLSessionAPIClient(server: server, context: RotatingContext(), http: t, sleeper: InstantSleeper()))
        if let handler { c.attach(handler) }
        return c
    }

    func testConfirmedStepUpRepeatsTheSameRequestOnce() async throws {
        let t = ScriptedTransport([stepUp, .json(201, #"{"id":"new"}"#)])
        let handler = StepUpHandlerDouble(answer: true)
        let thing = try await client(t, handler: handler).send(CreateThing())
        XCTAssertEqual(thing.id, "new")
        XCTAssertEqual(handler.asked.current, 1)
        XCTAssertEqual(t.count, 2)
        // The refusal is the stored answer to the first key: the repeat carries a key derived from it.
        let first = try XCTUnwrap(t.request(0).value(forHTTPHeaderField: "Idempotency-Key"))
        XCTAssertEqual(t.request(1).value(forHTTPHeaderField: "Idempotency-Key"), first + ".step-up")
    }

    func testCancelledStepUpReportsTheError() async throws {
        let t = ScriptedTransport([stepUp])
        do {
            _ = try await client(t, handler: StepUpHandlerDouble(answer: false)).send(CreateThing())
            XCTFail("expected step_up_required")
        } catch let error as APIError {
            XCTAssertEqual(error.code, .stepUpRequired)
        }
        XCTAssertEqual(t.count, 1)
    }

    func testWithoutAHandlerNothingIsRepeated() async throws {
        let t = ScriptedTransport([stepUp])
        do {
            _ = try await client(t, handler: nil).send(CreateThing())
            XCTFail("expected step_up_required")
        } catch let error as APIError {
            XCTAssertEqual(error.code, .stepUpRequired)
        }
        XCTAssertEqual(t.count, 1)
    }
}
