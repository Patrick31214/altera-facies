import SwiftUI
import Core
import DesignSystem
import Networking

/// "Hoje": today's sessions, from which every clinical tool opens.
struct TodayView: View {
    @Bindable var model: AppModel

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 18) {
                header
                #if DEBUG
                if model.env.usesDevelopmentAPI {
                    Pill(DevelopmentAPI.label, kind: .warn, icon: .info)
                        .accessibilityIdentifier("demo-badge")
                }
                #endif
                if model.offersPush { pushOffer }
                if let error = model.todayError {
                    ErrorNotice(error) { Task { await model.loadToday() } }
                }
                sessions
                if model.activeUploads > 0 {
                    Button { model.open(.uploads) } label: {
                        NacreCard {
                            HStack {
                                IconView(.cloudUpload, size: 18)
                                Text(L10n.plural("uploads.active", count: model.activeUploads)).nacreFont(.bodyEmphasis)
                                Spacer()
                                IconView(.caretRight, size: 14)
                            }
                        }
                    }
                    .buttonStyle(.plain)
                }
            }
            .padding(20)
            .frame(maxWidth: 760, alignment: .leading)
            .frame(maxWidth: .infinity)
        }
        .refreshable { await model.loadToday() }
        .nacreTheme(.clinic)
        .toolbar {
            ToolbarItemGroup(placement: .topBarTrailing) {
                Button { model.open(.emergency(session: nil, incident: nil)) } label: { IconView(.siren, size: 20) }
                    .foregroundStyle(Color(NacreTokens.AccessibleText.danger))
                    .accessibilityLabel(L10n.tr("emergency.title"))
                    .accessibilityIdentifier("open-emergency")
                Button { model.open(.notifications) } label: { BellIcon(count: model.unreadNotifications) }
                    .accessibilityLabel(L10n.tr("notifications.title"))
                    .accessibilityValue(model.unreadNotifications > 0 ? L10n.plural("notifications.unread_count", count: model.unreadNotifications) : "")
                    .accessibilityIdentifier("open-notifications")
                Button { model.open(.uploads) } label: { IconView(.cloudUpload, size: 20) }
                    .accessibilityLabel(L10n.tr("uploads.title"))
                Button { model.open(.settings) } label: { IconView(.gear, size: 20) }
                    .accessibilityLabel(L10n.tr("settings.title"))
                    .accessibilityIdentifier("open-settings")
            }
        }
    }

    /// Asked at the right moment: the server sends push and the person has not decided yet.
    private var pushOffer: some View {
        NacreCard {
            VStack(alignment: .leading, spacing: 10) {
                HStack(spacing: 10) {
                    IconView(.bell, size: 20)
                    Text(L10n.tr("push.offer.title")).nacreFont(.bodyEmphasis)
                }
                Text(L10n.tr("push.offer.body")).nacreFont(.callout).foregroundStyle(Color(NacrePalette.clinic.textSecondary))
                HStack {
                    Button(L10n.tr("push.offer.enable")) { Task { await model.enablePush() } }
                        .buttonStyle(.nacre(.primary, size: .small))
                        .accessibilityIdentifier("push-enable")
                    Button(L10n.tr("push.offer.later")) { model.dismissPushOffer() }
                        .buttonStyle(.nacre(.ghost, size: .small))
                }
            }
        }
        .accessibilityIdentifier("push-offer")
    }

    private var header: some View {
        VStack(alignment: .leading, spacing: 4) {
            if let m = model.membership {
                Text(m.clinicName).nacreFont(.captionEmphasis).foregroundStyle(Color(NacrePalette.clinic.textTertiary))
            }
            EmphasisTitle(Greeting.lead(for: model.env.clock.now()), emphasis: model.storedSession.map { $0.user.salutation ?? $0.user.displayName.components(separatedBy: " ").first ?? "" }, style: .display)
            Text(Formatting.dayMonth(model.env.clock.now(), locale: Formatting.locale(for: MessageCatalog.current.locale)))
                .nacreFont(.callout).foregroundStyle(Color(NacrePalette.clinic.textSecondary))
        }
    }

    @ViewBuilder private var sessions: some View {
        SectionLabel(L10n.tr("today.sessions"), icon: .calendar)
        if !model.permissions.allows(.agendaRead) {
            EmptyStateView(icon: .lock, title: L10n.tr("today.no_permission"))
        } else if let today = model.today {
            if today.isEmpty {
                NacreCard(padding: 0) { EmptyStateView(icon: .calendar, title: L10n.tr("today.empty")) }
            } else {
                ForEach(today) { session in
                    Button { model.open(.session(session.id)) } label: { SessionRow(session: session) }
                        .buttonStyle(.plain)
                        .accessibilityIdentifier("session-\(session.patient.displayName)")
                }
            }
        } else {
            ForEach(0..<3, id: \.self) { _ in SkeletonBlock(height: 64) }
        }
    }
}

struct SessionRow: View {
    let session: SessionContext

    var body: some View {
        NacreCard {
            HStack(spacing: 12) {
                Text(Formatting.time(session.startsAt)).nacreFont(.metric).monospacedDigit().frame(width: 64, alignment: .leading)
                InitialsAvatar(session.patient.displayName)
                VStack(alignment: .leading, spacing: 2) {
                    Text(session.patient.displayName).nacreFont(.bodyEmphasis)
                    Text([L10n.tr("today.session_number", ["number": String(session.number)]), session.procedureSummary].compactMap { $0 }.joined(separator: " · "))
                        .nacreFont(.caption).foregroundStyle(Color(NacrePalette.clinic.textTertiary)).lineLimit(2)
                }
                Spacer(minLength: 4)
                IconView(.caretRight, size: 14).foregroundStyle(Color(NacrePalette.clinic.textTertiary))
            }
        }
        .accessibilityElement(children: .combine)
    }
}

enum Greeting {
    /// "Bom dia, " / "Boa tarde, " / "Boa noite, " in the clinic time zone.
    static func lead(for date: Date, timeZone: TimeZone = Formatting.defaultTimeZone) -> String {
        var cal = Calendar(identifier: .gregorian)
        cal.timeZone = timeZone
        let hour = cal.component(.hour, from: date)
        switch hour {
        case 5..<12: return L10n.tr("today.greeting.morning")
        case 12..<18: return L10n.tr("today.greeting.afternoon")
        default: return L10n.tr("today.greeting.evening")
        }
    }
}

/// A session's actions, over the agenda.
struct SessionSheet: View {
    let model: AppModel
    let sessionId: SessionID
    @State private var session: SessionContext?
    @State private var loaded = false
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            ScrollView {
                if let session {
                    VStack(alignment: .leading, spacing: 16) {
                        HStack(spacing: 12) {
                            InitialsAvatar(session.patient.displayName, size: 48)
                            VStack(alignment: .leading) {
                                Text(session.patient.displayName).nacreFont(.titleSmall)
                                Text("\(Formatting.time(session.startsAt)) · \(L10n.tr("today.session_number", ["number": String(session.number)]))")
                                    .nacreFont(.caption)
                            }
                        }
                        if let p = session.procedureSummary { Text(p).nacreFont(.body) }
                        consents(session)
                        actions(session)
                    }
                    .padding(20)
                } else if loaded {
                    EmptyStateView(icon: .warningCircle, title: L10n.tr("session.not_found")).padding(20)
                } else {
                    ProgressView().padding(40)
                }
            }
            .navigationTitle(L10n.tr("session.title"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button(L10n.tr("common.close")) { dismiss() }.accessibilityIdentifier("session-close")
                }
            }
        }
        .nacreTheme(.clinic)
        .task {
            session = await model.session(for: sessionId)
            loaded = true
        }
    }

    private func consents(_ s: SessionContext) -> some View {
        NacreCard {
            VStack(alignment: .leading, spacing: 4) {
                SectionLabel(L10n.tr("session.consents"), icon: .identificationCard)
                ForEach(ConsentPurpose.allCases, id: \.self) { purpose in
                    CheckRow(L10n.tr("consent.purpose.\(purpose.rawValue)"), checked: s.patient.hasConsent(purpose, at: model.env.clock.now())) {
                        Text(s.patient.hasConsent(purpose, at: model.env.clock.now()) ? L10n.tr("consent.recorded") : L10n.tr("consent.missing"))
                            .nacreFont(.caption)
                    }
                }
            }
        }
    }

    private func actions(_ s: SessionContext) -> some View {
        VStack(spacing: 10) {
            if model.permissions.allows(.scanCapture) {
                Button { model.open(.scan(session: s.id, mode: .truedepth)) } label: { IconLabel(L10n.tr("session.action.scan"), icon: .scan) }
                    .buttonStyle(.nacre(.primary, fullWidth: true))
                    .accessibilityIdentifier("action-scan")
            }
            if model.permissions.allows(.mirrorUse) {
                Button { model.open(.mirror(session: s.id, layer: nil)) } label: { IconLabel(L10n.tr("session.action.mirror"), icon: .faceMask) }
                    .buttonStyle(.nacre(.ghost, fullWidth: true))
            }
            if model.permissions.allows(.recordsDictate) {
                Button { model.open(.voice(session: s.id)) } label: { IconLabel(L10n.tr("session.action.voice"), icon: .microphone) }
                    .buttonStyle(.nacre(.ghost, fullWidth: true))
                    .accessibilityIdentifier("action-voice")
            }
            if model.permissions.allows(.emergencyUse) {
                Button { model.open(.emergency(session: s.id, incident: nil)) } label: { IconLabel(L10n.tr("session.action.emergency"), icon: .siren) }
                    .buttonStyle(.nacre(.danger, fullWidth: true))
                    .accessibilityIdentifier("action-emergency")
            }
        }
    }
}

/// The bell with the unread count.
struct BellIcon: View {
    let count: Int
    /// The badge grows with Dynamic Type, like its text.
    @ScaledMetric(relativeTo: .caption2) private var badgeSize: CGFloat = 16

    var body: some View {
        IconView(.bell, size: 20)
            .overlay(alignment: .topTrailing) {
                if count > 0 {
                    Text(count > 99 ? "99+" : String(count))
                        .font(.caption2.weight(.semibold))
                        .monospacedDigit()
                        .foregroundStyle(.white)
                        .padding(.horizontal, 4)
                        .frame(minWidth: badgeSize, minHeight: badgeSize)
                        .background(Capsule().fill(Color(NacreTokens.AccessibleText.danger)))
                        .offset(x: 8, y: -6)
                        .accessibilityHidden(true)
                }
            }
    }
}
