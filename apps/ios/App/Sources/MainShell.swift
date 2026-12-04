import SwiftUI
import Core
import DesignSystem
import Networking

/// Tab bar on iPhone, sidebar on iPad. Overlays (sheets and full-screen
/// covers) carry their own URL and return to the same place when closed.
struct MainShell: View {
    @Bindable var model: AppModel
    @Environment(\.horizontalSizeClass) private var sizeClass

    var body: some View {
        Group {
            if sizeClass == .regular {
                splitView
            } else {
                tabView
            }
        }
        .safeAreaInset(edge: .top, spacing: 0) {
            if !model.isOnline {
                OfflineBanner(pendingCount: model.pendingOutbox + model.activeUploads)
            }
        }
        .sheet(item: $model.sheet) { presented in
            OverlayHost(model: model, presented: presented)
        }
        .fullScreenCover(item: $model.fullScreen) { presented in
            OverlayHost(model: model, presented: presented)
        }
    }

    private var tabView: some View {
        TabView(selection: $model.selectedTab) {
            ForEach(AppRoute.Tab.allCases, id: \.self) { tab in
                NavigationStack { content(for: tab) }
                    .tabItem { Label { Text(TabInfo.title(tab)) } icon: { Image(nacre: TabInfo.icon(tab)) } }
                    .tag(tab)
                    .accessibilityIdentifier("tab-\(tab.rawValue)")
            }
        }
        .tint(Color(NacreTokens.Light.ink))
    }

    private var splitView: some View {
        NavigationSplitView {
            List(selection: Binding<AppRoute.Tab?>(get: { model.selectedTab }, set: { if let t = $0 { model.selectedTab = t } })) {
                ForEach(AppRoute.Tab.allCases, id: \.self) { tab in
                    Label { Text(TabInfo.title(tab)).nacreFont(.body) } icon: { IconView(TabInfo.icon(tab), size: 18) }
                        .tag(tab)
                        .accessibilityIdentifier("sidebar-\(tab.rawValue)")
                }
                Section {
                    Button { model.open(.emergency(session: nil, incident: nil)) } label: {
                        Label { Text(L10n.tr("emergency.title")).nacreFont(.bodyEmphasis) } icon: { IconView(.siren, size: 18) }
                    }
                    .foregroundStyle(Color(NacreTokens.AccessibleText.danger))
                }
            }
            .navigationTitle(model.env.brand.name)
        } detail: {
            NavigationStack { content(for: model.selectedTab) }
        }
        .tint(Color(NacreTokens.Light.ink))
    }

    @ViewBuilder private func content(for tab: AppRoute.Tab) -> some View {
        switch tab {
        case .today: TodayView(model: model)
        case .scan: FeaturePicker(model: model, feature: .scan)
        case .mirror: FeaturePicker(model: model, feature: .mirror)
        case .voice: FeaturePicker(model: model, feature: .voice)
        case .copilot: CopilotHost(model: model)
        }
    }
}

enum TabInfo {
    static func title(_ tab: AppRoute.Tab) -> String { L10n.tr("tab.\(tab.rawValue)") }

    static func icon(_ tab: AppRoute.Tab) -> NacreIcon {
        switch tab {
        case .today: return .house
        case .scan: return .scan
        case .mirror: return .faceMask
        case .voice: return .microphone
        case .copilot: return .sparkle
        }
    }
}

/// Resolves an overlay route to its screen.
struct OverlayHost: View {
    let model: AppModel
    let presented: PresentedRoute

    var body: some View {
        switch presented.route {
        case .session(let id): SessionSheet(model: model, sessionId: id)
        case .uploads: UploadsView(model: model)
        case .settings: SettingsView(model: model)
        case .privacy: NavigationStack { PrivacyView() }
        case .scan(let session, let mode): ScanHost(model: model, sessionId: session, mode: mode)
        case .mirror(let session, let layer): MirrorHost(model: model, sessionId: session, layer: layer)
        case .voice(let session): VoiceHost(model: model, sessionId: session)
        case .emergency(let session, let incident): EmergencyHost(model: model, sessionId: session, incidentId: incident)
        case .notifications: NotificationsView(model: model)
        case .notificationSettings: NotificationSettingsView(model: model)
        case .reconstruction(let id): ReconstructionSheet(model: model, reconstructionId: id)
        case .tab, .copilot: EmptyView()
        }
    }
}
