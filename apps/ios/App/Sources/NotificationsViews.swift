import SwiftUI
import UIKit
import Core
import DesignSystem
import Networking
import FaceScan

/// The person's notifications, newest first (keyset pages), each opening its exact screen.
struct NotificationsView: View {
    let model: AppModel
    @Environment(\.dismiss) private var dismiss
    @State private var items: [AppNotification] = []
    @State private var nextCursor: String?
    @State private var loaded = false
    @State private var isLoadingMore = false
    @State private var errorMessage: String?
    @State private var unreadOnly = false
    @State private var showSettings = false

    var body: some View {
        NavigationStack {
            List {
                Picker(L10n.tr("notifications.filter"), selection: $unreadOnly) {
                    Text(L10n.tr("notifications.filter.all")).tag(false)
                    Text(L10n.tr("notifications.filter.unread")).tag(true)
                }
                .pickerStyle(.segmented)
                .listRowSeparator(.hidden)
                if let errorMessage {
                    ErrorNotice(errorMessage) { Task { await reload() } }
                }
                if loaded && items.isEmpty && errorMessage == nil {
                    EmptyStateView(icon: .bell, title: L10n.tr(unreadOnly ? "notifications.empty_unread" : "notifications.empty"))
                }
                ForEach(items) { item in
                    Button { open(item) } label: { NotificationRow(item: item) }
                        .buttonStyle(.plain)
                        .accessibilityIdentifier("notification-\(item.id)")
                        .onAppear { if item.id == items.last?.id { Task { await loadMore() } } }
                }
                if isLoadingMore { ProgressView().frame(maxWidth: .infinity) }
                if !loaded { ForEach(0..<4, id: \.self) { _ in SkeletonBlock(height: 56) } }
            }
            .listStyle(.plain)
            .navigationDestination(isPresented: $showSettings) { NotificationSettingsView(model: model, standalone: false) }
            .refreshable { await reload() }
            .navigationTitle(L10n.tr("notifications.title"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button(L10n.tr("common.close")) { dismiss() } }
                ToolbarItem(placement: .primaryAction) {
                    Menu {
                        Button { Task { await markAllRead() } } label: { Label(L10n.tr("notifications.read_all"), systemImage: "checkmark.circle") }
                            .disabled(model.unreadNotifications == 0)
                        Button { showSettings = true } label: { Label(L10n.tr("notifications.settings"), systemImage: "gearshape") }
                    } label: { IconView(.sliders, size: 20) }
                    .accessibilityLabel(L10n.tr("notifications.actions"))
                    .accessibilityIdentifier("notifications-actions")
                }
            }
        }
        .nacreTheme(.clinic, fillBackground: false)
        .task(id: unreadOnly) { await reload() }
    }

    private func reload() async {
        do {
            let page = try await model.env.api.send(API.Notifications.List(unreadOnly: unreadOnly))
            items = page.items
            nextCursor = page.nextCursor
            errorMessage = nil
        } catch let error as APIError {
            errorMessage = error.message
        } catch {
            errorMessage = L10n.tr("error.generic")
        }
        loaded = true
        await model.refreshUnread()
    }

    private func loadMore() async {
        guard let cursor = nextCursor, !isLoadingMore else { return }
        isLoadingMore = true
        defer { isLoadingMore = false }
        guard let page = try? await model.env.api.send(API.Notifications.List(cursor: cursor, unreadOnly: unreadOnly)) else { return }
        let known = Set(items.map(\.id))
        items += page.items.filter { !known.contains($0.id) }
        nextCursor = page.nextCursor
    }

    private func open(_ item: AppNotification) {
        if item.isUnread {
            if let i = items.firstIndex(where: { $0.id == item.id }) { items[i].readAt = model.env.clock.now() }
            Task {
                _ = try? await model.env.api.send(API.Notifications.MarkRead(notificationId: item.id),
                                                  options: RequestOptions(idempotencyKey: "read-\(item.id)"))
                await model.refreshUnread()
            }
        }
        model.openNotificationLink(item.link)
    }

    private func markAllRead() async {
        do {
            _ = try await model.env.api.send(API.Notifications.MarkAllRead(), options: RequestOptions(idempotencyKey: UUID().uuidString.lowercased()))
            model.toasts.showSaved()
            await reload()
        } catch let error as APIError {
            model.toasts.show(error.message, kind: .error)
        } catch {
            model.toasts.show(L10n.tr("error.generic"), kind: .error)
        }
    }
}

private struct NotificationRow: View {
    let item: AppNotification

    var body: some View {
        HStack(alignment: .top, spacing: 12) {
            Circle()
                .fill(item.isUnread ? Color(NacreTokens.Light.ink) : .clear)
                .frame(width: 8, height: 8)
                .padding(.top, 7)
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 3) {
                Text(item.title).nacreFont(item.isUnread ? .bodyEmphasis : .body)
                if let body = item.body, !body.isEmpty {
                    Text(body).nacreFont(.callout).foregroundStyle(Color(NacrePalette.clinic.textSecondary)).lineLimit(3)
                }
                Text(Formatting.stamp(item.createdAt, now: Date(), locale: Formatting.locale(for: MessageCatalog.current.locale))).nacreFont(.caption).foregroundStyle(Color(NacrePalette.clinic.textTertiary))
            }
            Spacer(minLength: 4)
            if item.priority == .urgent || item.priority == .high {
                IconView(.warning, size: 16).foregroundStyle(Color(NacreTokens.AccessibleText.danger))
                    .accessibilityLabel(L10n.tr("notifications.priority.high"))
            }
        }
        .padding(.vertical, 6)
        .accessibilityElement(children: .combine)
        .accessibilityValue(item.isUnread ? L10n.tr("notifications.unread") : "")
    }
}

/// Push on this device: the system permission, whether the server sends push, and the per-category
/// preferences (kept on the account, edited on the website where every channel is listed).
struct NotificationSettingsView: View {
    let model: AppModel
    /// Opened by its own URL (a sheet with a close button) or pushed inside Settings and Notifications.
    var standalone = true
    @Environment(\.dismiss) private var dismiss
    @State private var refreshed = false

    var body: some View {
        if standalone {
            NavigationStack {
                content.toolbar { ToolbarItem(placement: .cancellationAction) { Button(L10n.tr("common.close")) { dismiss() } } }
            }
            .nacreTheme(.clinic, fillBackground: false)
        } else {
            content
        }
    }

    private var content: some View {
            List {
                Section(L10n.tr("notifications.settings.device")) {
                    LabeledContent(L10n.tr("notifications.settings.permission"), value: permissionText)
                        .accessibilityIdentifier("push-permission")
                    LabeledContent(L10n.tr("notifications.settings.server"),
                                   value: L10n.tr(model.push.serverEnabled ? "notifications.settings.server.on" : "notifications.settings.server.off"))
                        .accessibilityIdentifier("push-server")
                    if model.push.authorization == .notDetermined && model.push.serverEnabled {
                        Button(L10n.tr("push.offer.enable")) { Task { await model.enablePush(); refreshed.toggle() } }
                    } else if model.push.authorization == .denied {
                        Button(L10n.tr("notifications.settings.open_system")) {
                            if let url = URL(string: UIApplication.openNotificationSettingsURLString) { UIApplication.shared.open(url) }
                        }
                    }
                }
                Section {
                    Button(L10n.tr("notifications.settings.categories")) {
                        if let url = model.env.websiteURL(for: "/conta/notificacoes") { UIApplication.shared.open(url) }
                    }
                    .disabled(model.env.websiteURL(for: "/conta/notificacoes") == nil)
                } footer: {
                    Text(L10n.tr("notifications.settings.categories.footer")).nacreFont(.caption)
                }
            }
            .navigationTitle(L10n.tr("notifications.settings"))
            .navigationBarTitleDisplayMode(.inline)
            .id(refreshed)
            .task {
                await model.refreshPush()
                refreshed.toggle()
            }
    }

    private var permissionText: String {
        switch model.push.authorization {
        case .allowed: return L10n.tr("notifications.settings.permission.allowed")
        case .denied: return L10n.tr("notifications.settings.permission.denied")
        case .notDetermined, .unknown: return L10n.tr("notifications.settings.permission.not_asked")
        }
    }
}

/// A 3D reconstruction opened from its notification or link: its live status and result.
struct ReconstructionSheet: View {
    let model: AppModel
    @State private var tracker: ReconstructionTracker
    @Environment(\.dismiss) private var dismiss

    init(model: AppModel, reconstructionId: String) {
        self.model = model
        _tracker = State(initialValue: ReconstructionTracker(reconstructionId: reconstructionId, api: model.env.api))
    }

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 16) {
                    if model.permissions.allows(.reconstructionRead) {
                        ReconstructionStatusCard(tracker: tracker, openStudio: openStudio)
                    } else {
                        EmptyStateView(icon: .lock, title: L10n.tr("feature.no_permission"))
                    }
                }
                .padding(20)
            }
            .navigationTitle(L10n.tr("scan.reconstruction.title"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button(L10n.tr("common.close")) { dismiss() } } }
        }
        .nacreTheme(.clinic)
        .task {
            guard model.permissions.allows(.reconstructionRead) else { return }
            await tracker.follow(await model.clinicUpdates(RealtimeChannel.Topic.face3d))
        }
    }

    private var openStudio: ((String) -> Void)? {
        guard model.env.associatedDomain != nil else { return nil }
        return { id in
            if let url = model.env.websiteURL(for: "/estudio-3d?reconstrucao=\(id)") { UIApplication.shared.open(url) }
        }
    }
}
