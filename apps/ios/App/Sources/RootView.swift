import SwiftUI
import Core
import DesignSystem
import Auth

/// Sign-in or the app, plus deep links and state restoration.
struct RootView: View {
    let env: AppEnvironment
    @State private var model: AppModel
    @SceneStorage("app.route") private var savedRoute: String?

    init(env: AppEnvironment) {
        self.env = env
        let model = AppModel(env: env, push: AppServices.push)
        AppServices.model = model
        _model = State(initialValue: model)
    }

    var body: some View {
        #if DEBUG
        if env.showsTypeSpecimen {
            TypeSpecimenView()
        } else {
            app
        }
        #else
        app
        #endif
    }

    private var app: some View {
        Group {
            switch model.auth {
            case .loading:
                ZStack {
                    Color(NacreTokens.Light.porcelain).ignoresSafeArea()
                    LogoMark(size: 56)
                }
            case .signedOut:
                if let flow = model.authFlow {
                    AuthFlowView(model: flow, brand: env.brand)
                        .onChange(of: flow.step) { _, step in
                            if step == .done { Task { await model.authFlowFinished() } }
                        }
                }
            case .signedIn:
                MainShell(model: model)
            }
        }
        .toastHost(model.toasts)
        .task {
            await model.bootstrap()
            restore()
        }
        .onOpenURL { url in model.open(url: url) }
        .onContinueUserActivity(NSUserActivityTypeBrowsingWeb) { activity in
            // Universal links (https://<associated domain>/…): the exact screen.
            if let url = activity.webpageURL { model.open(url: url) }
        }
        .onChange(of: model.currentURL) { _, url in savedRoute = url.absoluteString }
        .onReceive(NotificationCenter.default.publisher(for: UIApplication.willEnterForegroundNotification)) { _ in
            Task {
                await model.refreshUnread()
                await model.refreshPush()
            }
        }
    }

    /// Reopens where the user was (scroll and filters live in each view's state).
    private func restore() {
        // A link or notification that opened the app wins over the last place.
        guard model.auth == .signedIn, model.sheet == nil, model.fullScreen == nil,
              let saved = savedRoute, let url = URL(string: saved) else { return }
        // Never resume a camera or emergency screen by itself after a relaunch.
        if let route = DeepLinkParser.parse(url, scheme: env.brand.urlScheme) {
            switch route {
            case .scan, .mirror, .voice, .emergency: model.open(.tab(route.hostTab))
            default: model.open(route)
            }
        }
    }
}
