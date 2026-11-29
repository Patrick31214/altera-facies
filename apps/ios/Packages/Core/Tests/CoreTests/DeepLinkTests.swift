import XCTest
@testable import Core

final class DeepLinkTests: XCTestCase {
    let scheme = "altera"
    let session = "0193a5f2-7c1e-7b40-9d2a-3f6c1e8b9a01"

    func testParsesEveryRoute() {
        func p(_ s: String) -> AppRoute? { DeepLinkParser.parse(URL(string: s)!, scheme: scheme) }
        XCTAssertEqual(p("altera://today"), .tab(.today))
        XCTAssertEqual(p("altera://"), .tab(.today))
        XCTAssertEqual(p("altera://scan?session=\(session)&mode=photos"), .scan(session: SessionID(rawValue: session), mode: .photos))
        XCTAssertEqual(p("altera://scan"), .scan(session: nil, mode: .truedepth))
        XCTAssertEqual(p("altera://mirror?layer=nerves"), .mirror(session: nil, layer: "nerves"))
        XCTAssertEqual(p("altera://mirror?layer=../../etc"), .mirror(session: nil, layer: nil))
        XCTAssertEqual(p("altera://voice?session=\(session.uppercased())"), .voice(session: SessionID(rawValue: session)))
        XCTAssertEqual(p("altera://emergency"), .emergency(session: nil, incident: nil))
        XCTAssertEqual(p("altera://copilot?q=Tenho%20estoque"), .copilot(prompt: "Tenho estoque"))
        XCTAssertEqual(p("altera://session/\(session)"), .session(SessionID(rawValue: session)))
        XCTAssertEqual(p("altera://uploads"), .uploads)
        XCTAssertEqual(p("altera://privacy"), .privacy)
    }

    func testRejectsMalformedAndForeignLinks() {
        XCTAssertNil(DeepLinkParser.parse(URL(string: "other://scan")!, scheme: scheme))
        XCTAssertNil(DeepLinkParser.parse(URL(string: "altera://session/not-a-uuid")!, scheme: scheme))
        XCTAssertNil(DeepLinkParser.parse(URL(string: "altera://unknown")!, scheme: scheme))
        XCTAssertEqual(DeepLinkParser.parse(URL(string: "altera://scan?session=DROP")!, scheme: scheme), .scan(session: nil, mode: .truedepth))
    }

    func testUniversalLinks() {
        let url = URL(string: "https://app.example.com/app/voice?session=\(session)")!
        XCTAssertEqual(DeepLinkParser.parse(url, scheme: scheme, universalHost: "app.example.com"), .voice(session: SessionID(rawValue: session)))
        XCTAssertNil(DeepLinkParser.parse(URL(string: "https://evil.example.com/app/voice")!, scheme: scheme, universalHost: "app.example.com"))
        XCTAssertNil(DeepLinkParser.parse(URL(string: "https://app.example.com/voice")!, scheme: scheme, universalHost: "app.example.com"))
    }

    func testRoundTrip() {
        let routes: [AppRoute] = [
            .tab(.copilot), .session(SessionID(rawValue: session)), .scan(session: SessionID(rawValue: session), mode: .photos),
            .mirror(session: nil, layer: "points"), .voice(session: nil), .emergency(session: SessionID(rawValue: session), incident: IncidentID(rawValue: session)),
            .copilot(prompt: "Quem precisa de retorno?"), .uploads, .settings, .privacy,
        ]
        for route in routes {
            let url = DeepLinkParser.url(for: route, scheme: scheme)
            XCTAssertEqual(DeepLinkParser.parse(url, scheme: scheme), route, url.absoluteString)
        }
    }

    func testHostTabs() {
        XCTAssertEqual(AppRoute.emergency(session: nil, incident: nil).hostTab, .today)
        XCTAssertEqual(AppRoute.scan(session: nil, mode: .photos).hostTab, .scan)
    }
}
