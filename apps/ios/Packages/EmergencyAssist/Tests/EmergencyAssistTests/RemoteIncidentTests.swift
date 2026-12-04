import XCTest
@testable import EmergencyAssist
import Core
import Networking

/// Answers the incident endpoints from a JSON document the test controls.
final class IncidentServer: APIClient, @unchecked Sendable {
    let state = LockIsolated<(json: String, acknowledged: Int, reads: Int)>(("", 0, 0))

    func send<E: Endpoint>(_ endpoint: E, options: RequestOptions) async throws -> E.Response {
        let json = state.withLock { s -> String in
            if endpoint.operationId == "emergency.incidents.acknowledge" {
                s.acknowledged += 1
                s.json = s.json.replacingOccurrences(of: #""acknowledgedAt":null"#, with: #""acknowledgedAt":"2026-12-04T10:01:00Z""#)
                    .replacingOccurrences(of: #""acknowledgedByName":null"#, with: #""acknowledgedByName":"Dra. Marina""#)
            } else {
                s.reads += 1
            }
            return s.json
        }
        return try JSONCoding.makeDecoder().decode(E.Response.self, from: Data(json.utf8))
    }

    func uploadPart(_ part: UploadPartRequest) async throws -> UploadPartReceipt { throw APIError.client(.invalidResponse) }
    func download(_ request: DownloadRequest) async throws -> URL { throw APIError.client(.invalidResponse) }

    static func incident(_ id: String) -> String {
        #"{"id":"\#(id)","status":"open","startedAt":"2026-12-04T10:00:00Z","context":null,"protocol":{"title":"Oclusão vascular","steps":[{"id":"stop","title":"Interromper a aplicação","critical":true}]},"patientName":"Ana","startedByName":"Dr. Paulo","acknowledgedAt":null,"acknowledgedByName":null,"escalationLevel":1,"closedAt":null,"events":[{"id":"e1","kind":"step_completed","stepId":"stop","occurredAt":"2026-12-04T10:00:30Z","elapsedSeconds":30,"note":null,"recordedByName":"Dr. Paulo"}]}"#
    }
}

@MainActor
final class RemoteIncidentTests: XCTestCase {
    let id = IncidentID(rawValue: "0193a5f2-7c1e-7b40-9d2a-3f6c1e8b9a01")

    func testLoadsFollowsAndTakesOver() async {
        let server = IncidentServer()
        server.state.withLock { $0.json = IncidentServer.incident(id.rawValue) }
        let model = RemoteIncidentModel(incidentId: id, api: server, permissions: PermissionSet([.incidentRead, .incidentRespond]))
        await model.load()
        XCTAssertEqual(model.incident?.protocol.title, "Oclusão vascular")
        XCTAssertTrue(model.describe(model.incident!.events[0]).contains("Interromper a aplicação"))
        XCTAssertTrue(model.canAcknowledge)

        // Live: an event about this incident reloads it; others are ignored.
        let (stream, continuation) = AsyncStream<RealtimeMessage>.makeStream()
        continuation.yield(.event(type: "emergency.incident.events", data: .object(["incidentId": .string("other")])))
        continuation.yield(.event(type: "emergency.incident.events", data: .object(["incidentId": .string(id.rawValue)])))
        continuation.finish()
        await model.follow(stream)
        XCTAssertEqual(server.state.current.reads, 2)

        await model.acknowledge()
        XCTAssertEqual(server.state.current.acknowledged, 1)
        XCTAssertEqual(model.incident?.acknowledgedByName, "Dra. Marina")
        XCTAssertFalse(model.canAcknowledge)
    }

    func testWithoutRespondPermissionNobodyTakesOver() async {
        let server = IncidentServer()
        server.state.withLock { $0.json = IncidentServer.incident(id.rawValue) }
        let model = RemoteIncidentModel(incidentId: id, api: server, permissions: PermissionSet([.incidentRead]))
        await model.load()
        XCTAssertNotNil(model.incident)
        XCTAssertFalse(model.canAcknowledge)
        await model.acknowledge()
        XCTAssertEqual(server.state.current.acknowledged, 0)
    }

    func testNoPermissionLoadsNothing() async {
        let server = IncidentServer()
        let model = RemoteIncidentModel(incidentId: id, api: server, permissions: .none)
        await model.load()
        XCTAssertNil(model.incident)
        XCTAssertNotNil(model.errorMessage)
        XCTAssertEqual(server.state.current.reads, 0)
    }
}
