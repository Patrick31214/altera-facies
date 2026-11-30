import XCTest
@testable import Networking
import Core
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif

final class RequestBuilderTests: XCTestCase {
    let builder = HTTPRequestBuilder(baseURL: URL(string: "https://api.example.com")!)
    let context = RequestContext(accessToken: "at_1", deviceId: "dev-1", organizationId: OrganizationID(rawValue: "org-1"),
                                 clinicId: ClinicID(rawValue: "cli-1"), locale: "pt-BR", appVersion: "1.0.0 (7)")

    func testGetWithTenantAndQuery() throws {
        let req = try builder.build(API.Agenda.Sessions(clinicId: ClinicID(rawValue: "cli-1"), day: "2026-11-29", limit: 50, cursor: "abc"),
                                    context: context, options: .none)
        XCTAssertEqual(req.httpMethod, "GET")
        XCTAssertEqual(req.url?.absoluteString, "https://api.example.com/v1/clinics/cli-1/sessions?date=2026-11-29&limit=50&cursor=abc")
        XCTAssertEqual(req.value(forHTTPHeaderField: "Authorization"), "Bearer at_1")
        XCTAssertEqual(req.value(forHTTPHeaderField: "X-Device-Id"), "dev-1")
        XCTAssertEqual(req.value(forHTTPHeaderField: "X-Org-Id"), "org-1")
        XCTAssertEqual(req.value(forHTTPHeaderField: "X-Clinic-Id"), "cli-1")
        XCTAssertEqual(req.value(forHTTPHeaderField: "Accept-Language"), "pt-BR")
        XCTAssertNil(req.value(forHTTPHeaderField: "Idempotency-Key"))
        XCTAssertNil(req.httpBody)
    }

    func testMutationRequiresIdempotencyKeyAndEncodesBody() throws {
        let endpoint = API.Proposals.Create(actionId: "records.create", input: .object(["a": .number(1)]), rationale: "r")
        XCTAssertThrowsError(try builder.build(endpoint, context: context, options: .none)) {
            XCTAssertEqual($0 as? HTTPRequestBuilder.BuildError, .missingIdempotencyKey)
        }
        let req = try builder.build(endpoint, context: context, options: RequestOptions(idempotencyKey: "k-1"))
        XCTAssertEqual(req.httpMethod, "POST")
        XCTAssertEqual(req.value(forHTTPHeaderField: "Idempotency-Key"), "k-1")
        XCTAssertEqual(req.value(forHTTPHeaderField: "Content-Type"), "application/json")
        XCTAssertEqual(String(data: req.httpBody!, encoding: .utf8), #"{"actionId":"records.create","input":{"a":1},"rationale":"r"}"#)
    }

    func testSignInNeedsNoTokenOrTenant() throws {
        var ctx = context
        ctx.accessToken = nil
        ctx.organizationId = nil
        let req = try builder.build(API.Auth.SignIn(email: "a@b.c", password: "x", deviceName: "iPhone"), context: ctx, options: RequestOptions(idempotencyKey: "k"))
        XCTAssertNil(req.value(forHTTPHeaderField: "Authorization"))
        XCTAssertNil(req.value(forHTTPHeaderField: "X-Org-Id"))
        XCTAssertEqual(req.value(forHTTPHeaderField: "X-Device-Id"), "dev-1")
    }

    func testMissingTokenOrTenantFails() {
        var ctx = context
        ctx.accessToken = nil
        XCTAssertThrowsError(try builder.build(API.Auth.Me(), context: ctx, options: .none)) {
            XCTAssertEqual($0 as? HTTPRequestBuilder.BuildError, .missingAccessToken)
        }
        ctx = context
        ctx.clinicId = nil
        XCTAssertThrowsError(try builder.build(API.Emergency.Protocols(clinicId: ClinicID(rawValue: "c")), context: ctx, options: .none)) {
            XCTAssertEqual($0 as? HTTPRequestBuilder.BuildError, .missingTenant)
        }
    }

    func testPathInjectionRejectedAndSegmentsEncoded() throws {
        XCTAssertThrowsError(try builder.build(API.Agenda.Session(id: SessionID(rawValue: "../admin")), context: context, options: .none))
        let req = try builder.build(API.Agenda.Session(id: SessionID(rawValue: "a b")), context: context, options: .none)
        XCTAssertEqual(req.url?.absoluteString, "https://api.example.com/v1/sessions/a%20b")
    }

    func testErrorEnvelopeDecoding() {
        let data = Data(#"{"error":{"code":"permission_denied","message":"Sem permissão.","details":{"permission":"x"},"requestId":"req_1"}}"#.utf8)
        XCTAssertThrowsError(try HTTPRequestBuilder.decode(MeResponse.self, data: data, status: 403)) { error in
            let e = error as! APIError
            XCTAssertEqual(e.code, .permissionDenied)
            XCTAssertEqual(e.message, "Sem permissão.")
            XCTAssertEqual(e.requestId, "req_1")
            XCTAssertEqual(e.httpStatus, 403)
            XCTAssertEqual(e.details?["permission"]?.stringValue, "x")
            XCTAssertFalse(e.isTransient)
        }
        XCTAssertThrowsError(try HTTPRequestBuilder.decode(MeResponse.self, data: Data("<html>".utf8), status: 502)) { error in
            let e = error as! APIError
            XCTAssertEqual(e.code, .invalidResponse)
            XCTAssertTrue(e.isTransient)
        }
        XCTAssertEqual(try HTTPRequestBuilder.decode(EmptyResponse.self, data: Data(), status: 204), EmptyResponse())
    }

    func testTransientClassification() {
        XCTAssertTrue(APIError.client(.offline).isTransient)
        XCTAssertTrue(APIError(code: .rateLimited, message: "").isTransient)
        XCTAssertFalse(APIError(code: .validationFailed, message: "").isTransient)
        XCTAssertTrue(APIError(code: .invalidGrant, message: "").requiresSignIn)
    }

    func testRetryPolicyBackoff() {
        let p = RetryPolicy(baseDelay: 2, maxDelay: 60, maxAttempts: 5)
        XCTAssertEqual(p.delay(forAttempt: 1, random: 1), 2)
        XCTAssertEqual(p.delay(forAttempt: 3, random: 1), 8)
        XCTAssertEqual(p.delay(forAttempt: 10, random: 1), 60)
        XCTAssertEqual(p.delay(forAttempt: 3, random: 0), 4)
    }
}

final class NetworkingCatalogTests: XCTestCase {
    func testStatesAndMethodsHaveText() throws {
        let pt = try MessageCatalog.messages(for: "pt-BR")
        let states: [UploadJob.State] = [.queued, .uploading, .waitingForNetwork, .completing, .completed, .failed, .cancelled]
        for s in states { XCTAssertNotNil(pt["uploads.state.\(s.rawValue)"], s.rawValue) }
        for k in [UploadKind.scanPackage, .explanationVideo, .incidentPhoto] { XCTAssertNotNil(pt["uploads.kind.\(k.rawValue)"]) }
        for m in SecondFactorMethod.allCases { XCTAssertNotNil(pt["auth.2fa.use.\(m.rawValue)"], m.rawValue) }
        let jobStates: [ScanProcessingJob.State] = [.queued, .processing, .done, .failed]
        for s in jobStates { XCTAssertNotNil(pt["scan.process.state.\(s.rawValue)"]) }
    }
}
