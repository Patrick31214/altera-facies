import SwiftUI
import Core
import DesignSystem
import Auth

/// Sign-in or the app, plus deep links and state restoration.
struct RootView: View {
    let env: AppEnvironment
    @State private var model: AppModel
    @SceneStorage("app.route") private var savedRoute: String?
    @State private var pendingURL: URL?

    init(env: AppEnvironment) {
        self.env = env
        _model = State(initialValue: AppModel(env: env))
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
        .onOpenURL { url in
            if model.auth == .signedIn { model.open(url: url) } else { pendingURL = url }
        }
        .onChange(of: model.auth) { _, auth in
            if auth == .signedIn, let url = pendingURL {
                pendingURL = nil
                model.open(url: url)
            }
        }
        .onChange(of: model.currentURL) { _, url in savedRoute = url.absoluteString }
    }

    /// Reopens where the user was (scroll and filters live in each view's state).
    private func restore() {
        guard model.auth == .signedIn, let saved = savedRoute, let url = URL(string: saved) else { return }
        // Never resume a camera or emergency screen by itself after a relaunch.
        if let route = DeepLinkParser.parse(url, scheme: env.brand.urlScheme) {
            switch route {
            case .scan, .mirror, .voice, .emergency: model.open(.tab(route.hostTab))
            default: model.open(route)
            }
        }
    }
}
