import Foundation
import Observation
import Core
import Networking
import Auth
import DesignSystem

/// A route shown as an overlay. Its id is the route's URL (each overlay has
/// its own URL; closing it returns to the page below, untouched).
struct PresentedRoute: Identifiable, Hashable {
    let route: AppRoute
    let id: String

    init(_ route: AppRoute) {
        self.route = route
        id = DeepLinkParser.url(for: route, scheme: "route").absoluteString
    }
}

/// App-wide state: sign-in, navigation, today's agenda, connectivity.
@MainActor
@Observable
final class AppModel {
    enum AuthState: Equatable {
        case loading
        case signedOut
        case signedIn
    }

    private(set) var auth: AuthState = .loading
    private(set) var storedSession: StoredSession?
    var authFlow: AuthFlowModel?
    var selectedTab: AppRoute.Tab = .today
    /// Sheets over the current tab (session, uploads, settings, privacy).
    var sheet: PresentedRoute?
    /// Full-screen experiences (scan, mirror, voice, emergency).
    var fullScreen: PresentedRoute?
    private(set) var today: [SessionContext]?
    private(set) var todayError: String?
    private(set) var isOnline = true
    private(set) var uploadJobs: [UploadJob] = []
    private(set) var pendingOutbox = 0

    let env: AppEnvironment
    let toasts = ToastCenter()
    private var started = false

    init(env: AppEnvironment) {
        self.env = env
    }

    var membership: ClinicMembership? { storedSession?.selectedMembership }
    var permissions: PermissionSet { membership?.permissions ?? .none }
    var activeUploads: Int { uploadJobs.filter(\.isActive).count }

    // MARK: Lifecycle

    func bootstrap() async {
        guard !started else { return }
        started = true
        await env.session.attach(api: env.api)
        if env.isUITesting, ProcessInfo.processInfo.arguments.contains(LaunchArgument.signedIn) {
            await signInForUITests()
        }
        if await env.session.isSignedIn {
            await didSignIn()
        } else {
            showSignIn()
        }
        observeSessionEvents()
        observeConnectivity()
        observeUploads()
        try? await env.uploads.resumeAll()
    }

    private func showSignIn() {
        storedSession = nil
        authFlow = AuthFlowModel(api: env.api, session: env.session,
                                 passkeys: env.isUITesting ? nil : PlatformPasskeyAuthenticator(), deviceName: env.deviceName)
        auth = .signedOut
    }

    func didSignIn() async {
        storedSession = await env.session.current
        guard storedSession?.selectedMembership != nil else {
            // Several clinics and none chosen yet: the flow asks.
            if let memberships = storedSession?.memberships, memberships.count > 1 {
                let flow = AuthFlowModel(api: env.api, session: env.session, passkeys: nil, deviceName: env.deviceName)
                flow.step = .clinicChoice(memberships)
                authFlow = flow
                auth = .signedOut
            } else {
                showSignIn()
            }
            return
        }
        authFlow = nil
        auth = .signedIn
        try? await env.session.reloadProfile()
        storedSession = await env.session.current
        await loadToday()
    }

    /// Called when the auth flow reaches `.done`.
    func authFlowFinished() async {
        await didSignIn()
    }

    func signOut() async {
        await env.session.signOut()
        today = nil
        sheet = nil
        fullScreen = nil
        showSignIn()
    }

    private func observeSessionEvents() {
        Task { [weak self] in
            guard let events = await self?.env.session.events() else { return }
            for await event in events {
                guard let self else { return }
                switch event {
                case .signedOut(let reason):
                    if reason == .sessionExpired { self.toasts.show(L10n.tr("auth.error.session_expired"), kind: .info) }
                    self.today = nil
                    self.sheet = nil
                    self.fullScreen = nil
                    self.showSignIn()
                case .clinicChanged:
                    self.storedSession = await self.env.session.current
                    await self.loadToday()
                case .signedIn:
                    break
                }
            }
        }
    }

    private func observeConnectivity() {
        let stream = env.connectivity.updates()
        Task { [weak self] in
            for await online in stream {
                guard let self else { return }
                self.isOnline = online
                await self.env.uploads.setNetworkAvailable(online)
                if online {
                    _ = try? await self.env.outbox.flush()
                    if self.today == nil && self.auth == .signedIn { await self.loadToday() }
                }
                self.pendingOutbox = await self.env.outbox.pendingCount
            }
        }
    }

    private func observeUploads() {
        Task { [weak self] in
            guard let self else { return }
            self.uploadJobs = (try? await self.env.uploads.allJobs()) ?? []
            let events = await self.env.uploads.events()
            for await _ in events {
                self.uploadJobs = (try? await self.env.uploads.allJobs()) ?? []
            }
        }
    }

    // MARK: Agenda

    func loadToday() async {
        guard let membership, permissions.allows(.agendaRead) else {
            today = []
            return
        }
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(identifier: membership.timeZone) ?? Formatting.defaultTimeZone
        let c = calendar.dateComponents([.year, .month, .day], from: env.clock.now())
        let day = String(format: "%04d-%02d-%02d", c.year ?? 0, c.month ?? 0, c.day ?? 0)
        do {
            var all: [SessionContext] = []
            var cursor: String?
            repeat {
                let page = try await env.api.send(API.Agenda.Sessions(clinicId: membership.clinicId, day: day, limit: 50, cursor: cursor))
                all += page.items
                cursor = page.nextCursor
            } while cursor != nil
            today = all
            todayError = nil
        } catch let error as APIError {
            todayError = error.code == .offline ? L10n.tr("today.offline") : error.message
            if today == nil { today = [] }
        } catch {
            todayError = L10n.tr("error.generic")
        }
    }

    /// The session for a route (from today's agenda, or fetched).
    func session(for id: SessionID?) async -> SessionContext? {
        guard let id else { return nil }
        if let s = today?.first(where: { $0.id == id }) { return s }
        return try? await env.api.send(API.Agenda.Session(id: id))
    }

    // MARK: Navigation

    func open(url: URL) {
        guard let route = DeepLinkParser.parse(url, scheme: env.brand.urlScheme) else { return }
        open(route)
    }

    /// Opens a route over the current page (rule 11) or switches tab.
    func open(_ route: AppRoute) {
        guard auth == .signedIn else { return }
        switch route {
        case .tab(let tab):
            sheet = nil
            fullScreen = nil
            selectedTab = tab
        case .copilot:
            sheet = nil
            fullScreen = nil
            selectedTab = .copilot
        case .session, .uploads, .settings, .privacy:
            fullScreen = nil
            sheet = PresentedRoute(route)
        case .scan, .mirror, .voice, .emergency:
            sheet = nil
            fullScreen = PresentedRoute(route)
        }
    }

    /// Opens a link from a Copilot answer ("session/<id>").
    func openRelativeLink(_ link: String) {
        guard let url = URL(string: "\(env.brand.urlScheme)://\(link)") else { return }
        open(url: url)
    }

    /// The URL of what is on screen now, for state restoration.
    var currentURL: URL {
        let route = fullScreen?.route ?? sheet?.route ?? .tab(selectedTab)
        return DeepLinkParser.url(for: route, scheme: env.brand.urlScheme)
    }

    // MARK: UI tests

    private func signInForUITests() async {
        do {
            let challenge = try await env.api.send(API.Auth.SignIn(email: "marina@aurora.dev", password: "Aurora#2026", deviceName: "UI tests"),
                                                   options: RequestOptions(idempotencyKey: UUID().uuidString))
            guard let code = TOTP.code(secretBase32: "JBSWY3DPEHPK3PXP", at: env.clock.now()) else { return }
            let result = try await env.api.send(API.Auth.VerifyTOTP(challengeId: challenge.challengeId, code: code),
                                                options: RequestOptions(idempotencyKey: UUID().uuidString))
            try await env.session.establish(result)
        } catch {
            // Falls back to the sign-in screen.
        }
    }
}
