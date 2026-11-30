import Foundation

/// Every place in the app has a URL (interaction rule: each overlay has its own
/// URL and closing returns to where you were). The same routes are reachable from
/// the custom scheme (`<scheme>://scan?session=…`) and, later, from universal links
/// (`https://<host>/app/scan?session=…`).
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

    /// The tab that hosts this route (overlays open over it).
    public var hostTab: Tab {
        switch self {
        case .tab(let t): return t
        case .session, .emergency, .uploads, .settings, .privacy: return .today
        case .scan: return .scan
        case .mirror: return .mirror
        case .voice: return .voice
        case .copilot: return .copilot
        }
    }
}

public enum DeepLinkParser {
    /// Parses a custom-scheme or universal link. Unknown or malformed links return
    /// nil and the app stays where it is.
    public static func parse(_ url: URL, scheme: String, universalHost: String? = nil) -> AppRoute? {
        guard let components = URLComponents(url: url, resolvingAgainstBaseURL: false) else { return nil }
        var segments: [String]
        if components.scheme?.lowercased() == scheme.lowercased() {
            // scheme://scan/… → host is the first segment.
            segments = ([components.host].compactMap { $0 } + components.path.split(separator: "/").map(String.init)).filter { !$0.isEmpty }
        } else if let host = universalHost, components.scheme == "https", components.host?.lowercased() == host.lowercased() {
            segments = components.path.split(separator: "/").map(String.init)
            guard segments.first == "app" else { return nil }
            segments.removeFirst()
        } else {
            return nil
        }
        let query = Dictionary((components.queryItems ?? []).compactMap { item in item.value.map { (item.name, $0) } },
                               uniquingKeysWith: { first, _ in first })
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
