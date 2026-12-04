import Foundation
import UIKit
import UserNotifications
import Core
import Networking

/// Native push (APNs): permission at the right moment, the device token registered in the same
/// push-subscription model as Web Push, and every notification opening its exact screen.
@MainActor
final class PushCoordinator: NSObject {
    enum Authorization: Equatable { case unknown, notDetermined, denied, allowed }

    private(set) var authorization: Authorization = .unknown
    /// Whether the server can send APNs at all (off, and reported off, while its keys are missing).
    private(set) var serverEnabled = false
    private var lastRegisteredToken: String?
    private var pendingToken: Data?
    /// The link of a notification tapped before the app was ready (cold start, signed out).
    private(set) var pendingLink: String?

    var onOpenLink: ((String) -> Void)?
    var onForegroundNotification: (() -> Void)?

    private let center = UNUserNotificationCenter.current()
    private let defaults = UserDefaults.standard
    private static let dismissedKey = "push.prompt.dismissed"

    override init() {
        super.init()
        center.delegate = self
    }

    /// Refreshes what the system and the server say (after sign-in and when the app returns).
    func refresh(api: any APIClient) async {
        let settings = await center.notificationSettings()
        switch settings.authorizationStatus {
        case .notDetermined: authorization = .notDetermined
        case .denied: authorization = .denied
        case .authorized, .provisional, .ephemeral: authorization = .allowed
        @unknown default: authorization = .denied
        }
        serverEnabled = (try? await api.send(API.Notifications.APNsStatus()).enabled) ?? false
        if authorization == .allowed && serverEnabled {
            UIApplication.shared.registerForRemoteNotifications()
        }
    }

    /// The card on Today asks only when it can work (the server sends push), the person has not
    /// decided yet, and they did not put the card away.
    var shouldOfferPermission: Bool {
        serverEnabled && authorization == .notDetermined && !defaults.bool(forKey: Self.dismissedKey)
    }

    func dismissOffer() {
        defaults.set(true, forKey: Self.dismissedKey)
    }

    /// Asked from the person's tap on the card, never by itself.
    func requestPermission() async -> Bool {
        let granted = (try? await center.requestAuthorization(options: [.alert, .badge, .sound])) ?? false
        authorization = granted ? .allowed : .denied
        if granted { UIApplication.shared.registerForRemoteNotifications() }
        return granted
    }

    /// From the app delegate: registers the token with the API (once per token and session).
    func didRegister(deviceToken: Data, api: any APIClient, signedIn: Bool, sandbox: Bool, deviceName: String) async {
        let token = deviceToken.map { String(format: "%02x", $0) }.joined()
        guard signedIn else {
            pendingToken = deviceToken
            return
        }
        guard token != lastRegisteredToken else { return }
        do {
            _ = try await api.send(API.Notifications.RegisterAPNs(deviceToken: token, sandbox: sandbox,
                                                                  bundleId: Bundle.main.bundleIdentifier ?? "",
                                                                  label: deviceName),
                                   options: RequestOptions(idempotencyKey: "apns-\(token.prefix(32))"))
            lastRegisteredToken = token
            pendingToken = nil
        } catch {
            pendingToken = deviceToken
        }
    }

    /// After sign-in: registers a token that arrived while signed out.
    func registerPending(api: any APIClient, sandbox: Bool, deviceName: String) async {
        guard let pendingToken else { return }
        await didRegister(deviceToken: pendingToken, api: api, signedIn: true, sandbox: sandbox, deviceName: deviceName)
    }

    /// Sign-out: the next session registers the token again (the server ties it to the session).
    func reset() {
        lastRegisteredToken = nil
    }

    func takePendingLink() -> String? {
        defer { pendingLink = nil }
        return pendingLink
    }

    fileprivate func handleTap(link: String?) {
        guard let link, !link.isEmpty else { return }
        if let onOpenLink { onOpenLink(link) } else { pendingLink = link }
    }

    /// The link a notification carries (`link` in the payload, as the server sends it).
    nonisolated static func link(from userInfo: [AnyHashable: Any]) -> String? {
        if let link = userInfo["link"] as? String { return link }
        if let data = userInfo["data"] as? [String: Any], let link = data["link"] as? String { return link }
        return nil
    }
}

extension PushCoordinator: UNUserNotificationCenterDelegate {
    nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification,
                                            withCompletionHandler completionHandler: @escaping (UNNotificationPresentationOptions) -> Void) {
        // In the app the bell updates over realtime; the banner still shows for what needs a human now.
        Task { @MainActor in self.onForegroundNotification?() }
        completionHandler([.banner, .list, .sound])
    }

    nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse,
                                            withCompletionHandler completionHandler: @escaping () -> Void) {
        let link = Self.link(from: response.notification.request.content.userInfo)
        Task { @MainActor in
            self.handleTap(link: link)
            completionHandler()
        }
    }
}
