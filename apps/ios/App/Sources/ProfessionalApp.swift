import SwiftUI
import BackgroundTasks
import Core
import Networking
import DesignSystem

@main
struct ProfessionalApp: App {
    @UIApplicationDelegateAdaptor(AppDelegate.self) private var delegate

    init() {
        NacreFonts.registerAll()
    }

    var body: some Scene {
        WindowGroup {
            switch AppEnvironment.shared {
            case .success(let env):
                RootView(env: env)
            case .failure(let error):
                ConfigurationErrorView(error: error)
            }
        }
    }
}

/// Background uploads: an expiring background task while the app leaves the
/// foreground with uploads running, a BGProcessingTask to resume them later
/// (uploads continue part by part from the journal) and the background URLSession
/// that carries scan parts. Native push: the notification delegate is set before
/// launch finishes (a tap that launched the app opens its screen), and the device
/// token goes to the API.
final class AppDelegate: NSObject, UIApplicationDelegate {
    func application(_ application: UIApplication, didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil) -> Bool {
        if case .success(let env) = AppEnvironment.shared {
            BackgroundUploads.register(identifier: env.uploadTaskIdentifier, uploads: env.uploads)
        }
        _ = AppServices.push
        return true
    }

    func application(_ application: UIApplication, didRegisterForRemoteNotificationsWithDeviceToken deviceToken: Data) {
        Task { @MainActor in await AppServices.model?.didRegisterForPush(deviceToken: deviceToken) }
    }

    func application(_ application: UIApplication, didFailToRegisterForRemoteNotificationsWithError error: any Error) {
        // No token (Simulator without push support, or no network): the bell still updates over realtime.
    }

    func application(_ application: UIApplication, handleEventsForBackgroundURLSession identifier: String,
                     completionHandler: @escaping () -> Void) {
        guard case .success(let env) = AppEnvironment.shared, let parts = env.backgroundParts else {
            completionHandler()
            return
        }
        nonisolated(unsafe) let done = completionHandler
        parts.handleBackgroundEvents { DispatchQueue.main.async { done() } }
    }

    func applicationDidEnterBackground(_ application: UIApplication) {
        guard case .success(let env) = AppEnvironment.shared else { return }
        BackgroundUploads.schedule(identifier: env.uploadTaskIdentifier)
        let uploads = env.uploads
        let box = BackgroundTaskBox()
        box.id = application.beginBackgroundTask(withName: "uploads") {
            // UIKit calls the expiration handler on the main thread.
            MainActor.assumeIsolated { box.end(application) }
        }
        Task { @MainActor in
            await uploads.waitForIdle()
            box.end(application)
        }
    }
}

/// Process-wide pieces the app delegate reaches: the push coordinator (created at launch) and
/// the app model of the window (set when the root view appears).
@MainActor
enum AppServices {
    static let push = PushCoordinator()
    static weak var model: AppModel?
}

@MainActor
final class BackgroundTaskBox {
    var id: UIBackgroundTaskIdentifier = .invalid

    func end(_ application: UIApplication) {
        guard id != .invalid else { return }
        application.endBackgroundTask(id)
        id = .invalid
    }
}

enum BackgroundUploads {
    static func register(identifier: String, uploads: UploadService) {
        BGTaskScheduler.shared.register(forTaskWithIdentifier: identifier, using: nil, launchHandler: handler(uploads: uploads))
    }

    /// Built outside the main actor: the scheduler calls it on a background queue.
    private nonisolated static func handler(uploads: UploadService) -> @Sendable (BGTask) -> Void {
        { task in
            nonisolated(unsafe) let task = task
            let work = Task {
                try? await uploads.resumeAll()
                await uploads.waitForIdle()
                task.setTaskCompleted(success: true)
            }
            task.expirationHandler = { work.cancel() }
        }
    }

    static func schedule(identifier: String) {
        let request = BGProcessingTaskRequest(identifier: identifier)
        request.requiresNetworkConnectivity = true
        request.requiresExternalPower = false
        try? BGTaskScheduler.shared.submit(request)
    }
}

/// Shown only if the build is misconfigured (e.g. BRAND_NAME missing).
struct ConfigurationErrorView: View {
    let error: AppEnvironment.SetupError

    var body: some View {
        VStack(spacing: 12) {
            IconView(.warningCircle, size: 32)
            Text(L10n.tr("app.config_error")).nacreFont(.headline).multilineTextAlignment(.center)
            Text(String(describing: error)).nacreFont(.caption).multilineTextAlignment(.center)
        }
        .padding(32)
        .nacreTheme(.clinic)
    }
}
