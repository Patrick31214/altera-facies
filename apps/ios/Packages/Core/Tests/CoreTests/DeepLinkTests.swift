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

    func testUniversalLinksAreTheWebsitePaths() {
        let host = "clinica.example.com"
        func u(_ path: String) -> AppRoute? { DeepLinkParser.parse(URL(string: "https://\(host)\(path)")!, scheme: scheme, universalHost: host) }
        XCTAssertEqual(u("/inicio"), .tab(.today))
        XCTAssertEqual(u("/agenda"), .tab(.today))
        XCTAssertEqual(u("/sessoes/\(session)"), .session(SessionID(rawValue: session)))
        XCTAssertEqual(u("/emergencia"), .emergency(session: nil, incident: nil))
        XCTAssertEqual(u("/emergencia/intercorrencias/\(session)"), .emergency(session: nil, incident: IncidentID(rawValue: session)))
        XCTAssertEqual(u("/copilot?q=Quem%20volta"), .copilot(prompt: "Quem volta"))
        XCTAssertEqual(u("/voz"), .tab(.voice))
        XCTAssertEqual(u("/voz?sessao=\(session)"), .voice(session: SessionID(rawValue: session)))
        XCTAssertEqual(u("/espelho-ar"), .tab(.mirror))
        XCTAssertEqual(u("/estudio-3d/\(session)?rosto=scan&reconstrucao=\(session)"), .reconstruction(id: session))
        XCTAssertEqual(u("/notificacoes"), .notifications)
        XCTAssertEqual(u("/conta/notificacoes"), .notificationSettings)
        // Pages the app does not have stay on the website.
        XCTAssertNil(u("/financeiro/recebimentos"))
        XCTAssertNil(u("/sessoes/not-a-uuid"))
        XCTAssertNil(u("/emergencia/protocolos/\(session)"))
        // Another host, plain http or another port is never the app's.
        XCTAssertNil(DeepLinkParser.parse(URL(string: "https://evil.example.com/inicio")!, scheme: scheme, universalHost: host))
        XCTAssertNil(DeepLinkParser.parse(URL(string: "http://\(host)/inicio")!, scheme: scheme, universalHost: host))
        XCTAssertNil(DeepLinkParser.parse(URL(string: "https://\(host):8443/inicio")!, scheme: scheme, universalHost: host))
    }

    func testNotificationLinks() {
        XCTAssertEqual(DeepLinkParser.parse(webLink: "/conta/notificacoes"), .notificationSettings)
        XCTAssertEqual(DeepLinkParser.parse(webLink: "/emergencia/intercorrencias/\(session)"), .emergency(session: nil, incident: IncidentID(rawValue: session)))
        XCTAssertEqual(DeepLinkParser.parse(webLink: "/estudio-3d?reconstrucao=\(session)"), .reconstruction(id: session))
        XCTAssertNil(DeepLinkParser.parse(webLink: "/mensagens/\(session)"))
        XCTAssertNil(DeepLinkParser.parse(webLink: "//evil.example.com/inicio"))
        XCTAssertNil(DeepLinkParser.parse(webLink: "https://evil.example.com/inicio"))
    }

    func testAppPathsMatchTheWebsiteAssociation() {
        // apps/web/src/lib/apple-app-site-association.ts serves the same list.
        XCTAssertEqual(DeepLinkParser.appPaths.count, 11)
        XCTAssertTrue(DeepLinkParser.appPaths.contains("/estudio-3d/*"))
    }

    func testRoundTrip() {
        let routes: [AppRoute] = [
            .tab(.copilot), .session(SessionID(rawValue: session)), .scan(session: SessionID(rawValue: session), mode: .photos),
            .mirror(session: nil, layer: "points"), .voice(session: nil), .emergency(session: SessionID(rawValue: session), incident: IncidentID(rawValue: session)),
            .copilot(prompt: "Quem precisa de retorno?"), .uploads, .settings, .privacy, .notifications, .notificationSettings,
            .reconstruction(id: session),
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
