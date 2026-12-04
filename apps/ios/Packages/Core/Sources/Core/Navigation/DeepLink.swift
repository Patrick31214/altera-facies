import Foundation

/// Every place in the app has a URL (interaction rule: each overlay has its own
/// URL and closing returns to where you were). The same routes are reachable from
/// the custom scheme (`<scheme>://scan?session=…`) and from universal links, which
/// are the website's own paths (`https://<domain>/sessoes/<id>`): with the app
/// installed they open the same screen here, without it they stay on the website.
public enum AppRoute: Hashable, Sendable {
    public enum Tab: String, Hashable, Sendable, CaseIterable {
        case today, scan, mirror, voice, copilot
    }

    public enum ScanMode: String, Hashable, Sendable {
        case truedepth, photos
    }

    case tab(Tab)
    case session(SessionID)
    case scan(session: SessionID?, mode: ScanMode)
    case mirror(session: SessionID?, layer: String?)
    case voice(session: SessionID?)
    case emergency(session: SessionID?, incident: IncidentID?)
    case copilot(prompt: String?)
    case uploads
    case settings
    case privacy
    /// The person's notifications (`/notificacoes`).
    case notifications
    /// Notification settings: this device's push, categories and quiet hours (`/conta/notificacoes`).
    case notificationSettings
    /// A 3D reconstruction followed live until its result (`/estudio-3d/<patient>?reconstrucao=<id>`).
    case reconstruction(id: String)

    /// The tab that hosts this route (overlays open over it).
    public var hostTab: Tab {
        switch self {
        case .tab(let t): return t
        case .session, .emergency, .uploads, .settings, .privacy, .notifications, .notificationSettings: return .today
        case .scan, .reconstruction: return .scan
        case .mirror: return .mirror
        case .voice: return .voice
        case .copilot: return .copilot
        }
    }
}

public enum DeepLinkParser {
    /// Parses a custom-scheme or universal link. Unknown or malformed links return
    /// nil and the app stays where it is (a universal link the app cannot show opens
    /// on the website instead: see `isAppPath`).
    public static func parse(_ url: URL, scheme: String, universalHost: String? = nil) -> AppRoute? {
        guard let components = URLComponents(url: url, resolvingAgainstBaseURL: false) else { return nil }
        if components.scheme?.lowercased() == scheme.lowercased() {
            // scheme://scan/… → host is the first segment.
            let segments = ([components.host].compactMap { $0 } + components.path.split(separator: "/").map(String.init)).filter { !$0.isEmpty }
            return parseScheme(segments, query: query(of: components))
        }
        if let host = universalHost, components.scheme?.lowercased() == "https", components.host?.lowercased() == host.lowercased(),
           components.port == nil {
            return parseWebPath(components.path, query: query(of: components))
        }
        return nil
    }

    /// Maps a website path (a universal link, or the `link` of a notification such as
    /// `/estudio-3d/<patient>?reconstrucao=<id>`) to the app's screen; nil when the app has
    /// no such screen (the link then opens on the website).
    public static func parse(webLink: String) -> AppRoute? {
        guard webLink.hasPrefix("/"), !webLink.hasPrefix("//"),
              let components = URLComponents(string: "https://link.invalid" + webLink) else { return nil }
        return parseWebPath(components.path, query: query(of: components))
    }

    /// The website paths the app opens (the same list as apps/web's apple-app-site-association).
    public static let appPaths: [String] = [
        "/inicio", "/agenda", "/sessoes/*", "/emergencia", "/emergencia/intercorrencias/*", "/copilot", "/voz",
        "/espelho-ar", "/estudio-3d/*", "/notificacoes", "/conta/notificacoes",
    ]

    private static func query(of components: URLComponents) -> [String: String] {
        Dictionary((components.queryItems ?? []).compactMap { item in item.value.map { (item.name, $0) } },
                   uniquingKeysWith: { first, _ in first })
    }

    private static func parseWebPath(_ path: String, query: [String: String]) -> AppRoute? {
        let segments = path.split(separator: "/").map { String($0).lowercased() }
        let session = query["sessao"].flatMap(validID).map(SessionID.init(rawValue:))
        switch segments.first {
        case nil, "inicio": return segments.count <= 1 ? .tab(.today) : nil
        case "agenda": return segments.count == 1 ? .tab(.today) : nil
        case "sessoes":
            guard segments.count == 2, let id = validID(segments[1]) else { return nil }
            return .session(SessionID(rawValue: id))
        case "emergencia":
            if segments.count == 1 { return .emergency(session: session, incident: nil) }
            guard segments.count == 3, segments[1] == "intercorrencias", let id = validID(segments[2]) else { return nil }
            return .emergency(session: nil, incident: IncidentID(rawValue: id))
        case "copilot":
            return segments.count == 1 ? .copilot(prompt: query["q"].map { String($0.prefix(500)) }) : nil
        case "voz":
            return segments.count == 1 ? (session.map { .voice(session: $0) } ?? .tab(.voice)) : nil
        case "espelho-ar":
            return segments.count == 1 ? (session.map { .mirror(session: $0, layer: nil) } ?? .tab(.mirror)) : nil
        case "estudio-3d":
            if let id = query["reconstrucao"].flatMap(validID) { return .reconstruction(id: id) }
            return segments.count <= 2 ? .tab(.scan) : nil
        case "notificacoes": return segments.count == 1 ? .notifications : nil
        case "conta": return segments == ["conta", "notificacoes"] ? .notificationSettings : nil
        default: return nil
        }
    }

    private static func parseScheme(_ segments: [String], query: [String: String]) -> AppRoute? {
        let session = query["session"].flatMap(validID).map(SessionID.init(rawValue:))
        guard let head = segments.first?.lowercased() else { return .tab(.today) }

        switch head {
        case "today", "hoje": return .tab(.today)
        case "tab":
            guard segments.count > 1, let tab = AppRoute.Tab(rawValue: segments[1].lowercased()) else { return nil }
            return .tab(tab)
        case "session":
            guard segments.count > 1, let id = validID(segments[1]) else { return nil }
            return .session(SessionID(rawValue: id))
        case "scan":
            let mode = AppRoute.ScanMode(rawValue: query["mode"] ?? "truedepth") ?? .truedepth
            return .scan(session: session, mode: mode)
        case "mirror":
            let layer = query["layer"].flatMap { MirrorLayerKey.allowed.contains($0) ? $0 : nil }
            return .mirror(session: session, layer: layer)
        case "voice":
            return .voice(session: session)
        case "emergency":
            let incident = query["incident"].flatMap(validID).map(IncidentID.init(rawValue:))
            return .emergency(session: session, incident: incident)
        case "copilot":
            let prompt = query["q"].map { String($0.prefix(500)) }
            return .copilot(prompt: prompt)
        case "uploads": return .uploads
        case "settings": return .settings
        case "privacy": return .privacy
        case "notifications":
            return segments.count > 1 && segments[1].lowercased() == "settings" ? .notificationSettings : .notifications
        case "reconstruction":
            guard segments.count > 1, let id = validID(segments[1]) else { return nil }
            return .reconstruction(id: id)
        default: return nil
        }
    }

    /// The canonical URL of a route, used for state restoration and sharing.
    public static func url(for route: AppRoute, scheme: String) -> URL {
        var c = URLComponents()
        c.scheme = scheme
        var items: [URLQueryItem] = []
        switch route {
        case .tab(let t): c.host = "tab"; c.path = "/\(t.rawValue)"
        case .session(let id): c.host = "session"; c.path = "/\(id.rawValue)"
        case .scan(let s, let mode):
            c.host = "scan"
            if let s { items.append(.init(name: "session", value: s.rawValue)) }
            items.append(.init(name: "mode", value: mode.rawValue))
        case .mirror(let s, let layer):
            c.host = "mirror"
            if let s { items.append(.init(name: "session", value: s.rawValue)) }
            if let layer { items.append(.init(name: "layer", value: layer)) }
        case .voice(let s):
            c.host = "voice"
            if let s { items.append(.init(name: "session", value: s.rawValue)) }
        case .emergency(let s, let i):
            c.host = "emergency"
            if let s { items.append(.init(name: "session", value: s.rawValue)) }
            if let i { items.append(.init(name: "incident", value: i.rawValue)) }
        case .copilot(let p):
            c.host = "copilot"
            if let p { items.append(.init(name: "q", value: p)) }
        case .uploads: c.host = "uploads"
        case .settings: c.host = "settings"
        case .privacy: c.host = "privacy"
        case .notifications: c.host = "notifications"
        case .notificationSettings: c.host = "notifications"; c.path = "/settings"
        case .reconstruction(let id): c.host = "reconstruction"; c.path = "/\(id)"
        }
        if !items.isEmpty { c.queryItems = items }
        return c.url!
    }

    /// Server ids are UUID strings; anything else in a link is rejected.
    static func validID(_ raw: String) -> String? {
        guard UUID(uuidString: raw) != nil else { return nil }
        return raw.lowercased()
    }
}

/// Layer keys accepted in mirror deep links (the switcher's entries).
public enum MirrorLayerKey {
    public static let allowed: Set<String> = ["muscles", "vessels", "nerves", "points", "before_after"]
}
