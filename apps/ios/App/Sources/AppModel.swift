import Foundation
import UIKit
import UserNotifications
import Observation
import Core
import Networking
import Auth
import DesignSystem
import Copilot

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

/// App-wide state: sign-in, navigation, today's agenda, connectivity, push, live updates and
/// re-authentication before sensitive actions.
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
    /// Sheets over the current tab (session, uploads, settings, privacy, notifications).
    var sheet: PresentedRoute?
    /// Full-screen experiences (scan, mirror, voice, emergency).
    var fullScreen: PresentedRoute?
    private(set) var today: [SessionContext]?
    private(set) var todayError: String?
    private(set) var isOnline = true
    private(set) var uploadJobs: [UploadJob] = []
    private(set) var pendingOutbox = 0
    /// Unread notifications (the bell and the app icon badge), kept live over realtime.
    private(set) var unreadNotifications = 0
    private(set) var realtimeState: RealtimeConnectionState = .idle
    /// Re-authentication asked by the server before a sensitive action.
    var stepUp: StepUpModel?
    /// Whether Today offers to turn on notifications (the right moment: see PushCoordinator).
    private(set) var offersPush = false

    let env: AppEnvironment
    let toasts = ToastCenter()
    let push: PushCoordinator
    private var started = false
    /// Where the person was when their session ended; reopened after they sign in again.
    private(set) var resumeURL: URL?
    private var userChannelTask: Task<Void, Never>?

    init(env: AppEnvironment, push: PushCoordinator? = nil) {
        self.env = env
        self.push = push ?? AppServices.push
        self.push.onOpenLink = { [weak self] link in self?.openNotificationLink(link) }
        self.push.onForegroundNotification = { [weak self] in Task { await self?.refreshUnread() } }
        env.stepUp.attach(StepUpBridge(model: self))
    }

    var membership: ClinicMembership? { storedSession?.selectedMembership }
    var permissions: PermissionSet { membership?.permissions ?? .none }
    var activeUploads: Int { uploadJobs.filter(\.isActive).count }

    // MARK: Lifecycle

    func bootstrap() async {
        guard !started else { return }
        started = true
        await env.session.attach(api: env.api)
        #if DEBUG
        if env.startsSignedIn {
            await DevelopmentAPI.signInForUITests(api: env.api, session: env.session, clock: env.clock)
        }
        #endif
        observeSessionEvents()
        observeConnectivity()
        observeUploads()
        observeRealtimeState()
        if await env.session.isSignedIn {
            await didSignIn()
        } else {
            showSignIn()
        }
        try? await env.uploads.resumeAll()
    }

    private var passkeys: (any PasskeyAuthenticating)? {
        env.isUITesting ? nil : PlatformPasskeyAuthenticator(associatedDomain: env.associatedDomain)
    }

    private func showSignIn() {
        storedSession = nil
        authFlow = AuthFlowModel(api: env.api, session: env.session, passkeys: passkeys, deviceName: env.deviceName)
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
        env.realtime?.restartDetached()
        followUserChannel()
        await loadToday()
        await refreshUnread()
        await refreshPush()
        // A session that ended returns to the same place; a tapped notification wins.
        if let link = push.takePendingLink() {
            resumeURL = nil
            openNotificationLink(link)
        } else if let url = resumeURL {
            resumeURL = nil
            open(url: url)
        }
    }

    /// Called when the auth flow reaches `.done`.
    func authFlowFinished() async {
        await didSignIn()
    }

    /// Signs out on this device, or on every device (the server revokes the other sessions first).
    func signOut(everywhere: Bool = false) async {
        if everywhere {
            do {
                let result = try await env.api.send(API.Security.RevokeOtherSessions(), options: RequestOptions(idempotencyKey: UUID().uuidString.lowercased()))
                toasts.show(L10n.plural("settings.sign_out_everywhere.done", count: result.revoked), kind: .info)
            } catch let error as APIError {
                // Nothing is half-done: this device stays signed in so the person can try again.
                toasts.show(error.message, kind: .error)
                return
            } catch {
                toasts.show(L10n.tr("error.generic"), kind: .error)
                return
            }
        }
        resumeURL = nil
        await env.session.signOut()
        await endSignedInState()
        showSignIn()
    }

    private func endSignedInState() async {
        userChannelTask?.cancel()
        userChannelTask = nil
        await env.realtime?.stop()
        push.reset()
        today = nil
        sheet = nil
        fullScreen = nil
        stepUp?.cancel()
        stepUp = nil
        unreadNotifications = 0
        UNBadge.set(0)
    }

    private func observeSessionEvents() {
        Task { [weak self] in
            guard let events = await self?.env.session.events() else { return }
            for await event in events {
                guard let self else { return }
                switch event {
                case .signedOut(let reason):
                    await self.sessionEnded(reason: reason)
                case .clinicChanged:
                    self.storedSession = await self.env.session.current
                    self.env.realtime?.restartDetached()
                    await self.loadToday()
                case .signedIn:
                    break
                }
            }
        }
    }

    /// The session ended. Expired or revoked elsewhere: sign in again and come back to the same place.
    func sessionEnded(reason: SignOutReason) async {
        guard auth != .signedOut || reason == .sessionExpired else { return }
        if reason == .sessionExpired {
            if auth == .signedIn { resumeURL = currentURL }
            toasts.show(L10n.tr("auth.error.session_expired"), kind: .info)
        }
        await endSignedInState()
        showSignIn()
    }

    private func observeConnectivity() {
        let stream = env.connectivity.updates()
        Task { [weak self] in
            for await online in stream {
                guard let self else { return }
                self.isOnline = online
                await self.env.uploads.setNetworkAvailable(online)
                await self.env.realtime?.setOnline(online)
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

    private func observeRealtimeState() {
        guard let realtime = env.realtime else { return }
        Task { [weak self] in
            let states = await realtime.stateUpdates()
            for await state in states {
                self?.realtimeState = state
            }
        }
    }

    /// The person's own channel: new notifications update the bell and the badge at once.
    private func followUserChannel() {
        userChannelTask?.cancel()
        guard let realtime = env.realtime, let user = storedSession?.user.id else { return }
        userChannelTask = Task { [weak self] in
            let messages = await realtime.subscribe(RealtimeChannel.user(user))
            for await message in messages {
                guard let self, !Task.isCancelled else { return }
                switch message {
                case .resync:
                    await self.refreshUnread()
                case .event(let type, _) where type == "notification.created" || type == "notification.read":
                    await self.refreshUnread()
                default:
                    continue
                }
            }
        }
    }

    // MARK: Notifications and push

    func refreshUnread() async {
        guard auth == .signedIn else { return }
        guard let count = try? await env.api.send(API.Notifications.UnreadCount()) else { return }
        unreadNotifications = count.unreadCount
        UNBadge.set(count.unreadCount)
    }

    func refreshPush() async {
        guard auth == .signedIn, !env.isUITesting || env.server != nil else { return }
        await push.refresh(api: env.api)
        await push.registerPending(api: env.api, sandbox: env.apnsSandbox, deviceName: env.deviceName)
        offersPush = push.shouldOfferPermission
    }

    func enablePush() async {
        _ = await push.requestPermission()
        offersPush = false
    }

    func dismissPushOffer() {
        push.dismissOffer()
        offersPush = false
    }

    func didRegisterForPush(deviceToken: Data) async {
        await push.didRegister(deviceToken: deviceToken, api: env.api, signedIn: auth == .signedIn,
                               sandbox: env.apnsSandbox, deviceName: env.deviceName)
    }

    /// A notification's link (a website path): the exact screen when the app has it, the website otherwise.
    func openNotificationLink(_ link: String) {
        guard auth == .signedIn else {
            // Opened after sign-in (cold start or expired session).
            resumeURL = DeepLinkParser.parse(webLink: link).map { DeepLinkParser.url(for: $0, scheme: env.brand.urlScheme) } ?? resumeURL
            if resumeURL == nil, let url = env.websiteURL(for: link) { UIApplication.shared.open(url) }
            return
        }
        if let route = DeepLinkParser.parse(webLink: link) {
            open(route)
        } else if let url = env.websiteURL(for: link) {
            UIApplication.shared.open(url)
        }
    }

    // MARK: Step-up

    /// Asks the person to confirm who they are; resolves when they confirm (true) or cancel (false).
    func requestStepUp() async -> Bool {
        guard auth == .signedIn else { return false }
        // One prompt at a time: a second sensitive action waits for the same answer.
        if let current = stepUp {
            return await current.waitForAnswer()
        }
        let model = StepUpModel(api: env.api, passkeys: passkeys)
        stepUp = model
        StepUpPresentation.present(model)
        let answer = await model.waitForAnswer()
        if stepUp === model { stepUp = nil }
        return answer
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

    // MARK: Live channels for screens

    /// The clinic's channel of a topic (nil without realtime: screens read again instead).
    func clinicUpdates(_ topic: String) async -> AsyncStream<RealtimeMessage>? {
        guard let realtime = env.realtime, let m = membership else { return nil }
        return await realtime.subscribe(RealtimeChannel.clinic(m.organizationId, m.clinicId, topic: topic))
    }

    var copilotStreaming: (any CopilotStreaming)? {
        guard let realtime = env.realtime, let user = storedSession?.user.id else { return nil }
        return RealtimeCopilotStreaming(userId: user, realtime: realtime)
    }

    // MARK: Navigation

    func open(url: URL) {
        guard let route = DeepLinkParser.parse(url, scheme: env.brand.urlScheme, universalHost: env.associatedDomain) else {
            // A link on our website the app has no screen for: the website opens it.
            if url.scheme == "https", url.host == env.associatedDomain { UIApplication.shared.open(url) }
            return
        }
        guard auth == .signedIn else {
            resumeURL = DeepLinkParser.url(for: route, scheme: env.brand.urlScheme)
            return
        }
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
        case .session, .uploads, .settings, .privacy, .notifications, .notificationSettings, .reconstruction:
            fullScreen = nil
            sheet = PresentedRoute(route)
        case .scan, .mirror, .voice, .emergency:
            sheet = nil
            fullScreen = PresentedRoute(route)
        }
    }

    /// Opens a link from a Copilot answer ("session/<id>").
    func openRelativeLink(_ link: String) {
        if link.hasPrefix("/") {
            openNotificationLink(link)
            return
        }
        guard let url = URL(string: "\(env.brand.urlScheme)://\(link)") else { return }
        open(url: url)
    }

    /// The URL of what is on screen now, for state restoration.
    var currentURL: URL {
        let route = fullScreen?.route ?? sheet?.route ?? .tab(selectedTab)
        return DeepLinkParser.url(for: route, scheme: env.brand.urlScheme)
    }
}

/// The app icon's badge (the unread notifications).
enum UNBadge {
    @MainActor static func set(_ count: Int) {
        UNUserNotificationCenter.current().setBadgeCount(max(0, count)) { _ in }
    }
}

/// Sends the step-up question from the API client (any task) to the app model (main actor).
private struct StepUpBridge: StepUpHandling {
    weak var model: AppModel?

    init(model: AppModel) { self.model = model }

    func reauthenticate(reason: APIError) async -> Bool {
        guard let model else { return false }
        return await model.requestStepUp()
    }
}

extension RealtimeClient {
    /// Reconnects without waiting (from the main actor).
    nonisolated func restartDetached() {
        Task { await self.restart() }
    }
}
