#if os(iOS)
import SwiftUI
import Core
import DesignSystem
import Networking

/// Someone else's incident, opened from its push or link: the server's timeline, live, with
/// "Assumir o atendimento" for a permitted person (law 10: a named human answers).
public struct RemoteIncidentView: View {
    @Bindable var model: RemoteIncidentModel
    let updates: AsyncStream<RealtimeMessage>?
    let onClose: () -> Void

    public init(model: RemoteIncidentModel, updates: AsyncStream<RealtimeMessage>?, onClose: @escaping () -> Void) {
        self.model = model
        self.updates = updates
        self.onClose = onClose
    }

    public var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 14) {
                header
                if let error = model.errorMessage { ErrorNotice(error) { Task { await model.load() } } }
                if let incident = model.incident {
                    summary(incident)
                    if model.canAcknowledge {
                        Button { Task { await model.acknowledge() } } label: {
                            IconLabel(L10n.tr("emergency.remote.acknowledge"), icon: .handTap)
                        }
                        .buttonStyle(.nacre(.danger, fullWidth: true))
                        .disabled(model.isAcknowledging)
                        .accessibilityIdentifier("incident-acknowledge")
                    }
                    timeline(incident)
                } else if model.isLoading {
                    SkeletonBlock(height: 120)
                }
            }
            .padding(.horizontal, 20)
            .padding(.vertical, 12)
            .frame(maxWidth: 640)
            .frame(maxWidth: .infinity)
        }
        .nacreTheme(.emergency)
        .refreshable { await model.load() }
        .task {
            await model.load()
            if let updates { await model.follow(updates) }
        }
    }

    private var header: some View {
        HStack(alignment: .top, spacing: 10) {
            IconView(.siren, size: 26).foregroundStyle(Color(NacrePalette.emergency.text))
            VStack(alignment: .leading, spacing: 4) {
                Text(L10n.tr(model.incident?.status == .closed ? "emergency.remote.closed" : "emergency.remote.title"))
                    .nacreFont(.title)
                    .foregroundStyle(Color(NacrePalette.emergency.text))
                    .accessibilityAddTraits(.isHeader)
                if updates != nil {
                    Text(L10n.tr("emergency.remote.live")).nacreFont(.caption)
                        .foregroundStyle(Color(NacrePalette.emergency.textTertiary))
                }
            }
            Spacer()
            Button(L10n.tr("common.close"), action: onClose)
                .buttonStyle(.nacre(.ghost))
                .accessibilityIdentifier("incident-close")
        }
    }

    private func summary(_ incident: RemoteIncident) -> some View {
        NacreCard {
            VStack(alignment: .leading, spacing: 6) {
                Text(incident.protocol.title).nacreFont(.headline)
                Text(L10n.tr("emergency.remote.started_by", ["name": incident.startedByName ?? L10n.tr("emergency.remote.someone"),
                                                             "time": Formatting.time(incident.startedAt)]))
                    .nacreFont(.callout)
                if let patient = incident.patientName {
                    Text(L10n.tr("emergency.remote.patient", ["name": patient])).nacreFont(.callout)
                }
                if incident.acknowledgedAt != nil {
                    Pill(L10n.tr("emergency.remote.acknowledged_by", ["name": incident.acknowledgedByName ?? L10n.tr("emergency.remote.someone")]),
                         kind: .ok, icon: .checkCircle)
                } else if incident.escalationLevel > 0 {
                    Pill(L10n.tr("emergency.remote.escalation", ["level": String(incident.escalationLevel)]), kind: .err, icon: .warning)
                }
            }
        }
    }

    private func timeline(_ incident: RemoteIncident) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            SectionLabel(L10n.tr("emergency.remote.timeline"), icon: .timer)
            ForEach(incident.events.sorted { $0.occurredAt < $1.occurredAt }) { event in
                HStack(alignment: .top, spacing: 10) {
                    Text(Formatting.elapsed(event.elapsedSeconds)).nacreFont(.caption).monospacedDigit()
                        .frame(width: 56, alignment: .leading)
                    VStack(alignment: .leading, spacing: 2) {
                        Text(model.describe(event)).nacreFont(.bodyEmphasis)
                        if let note = event.note, !note.isEmpty { Text(note).nacreFont(.callout) }
                        if let by = event.recordedByName { Text(by).nacreFont(.caption) }
                    }
                }
                .accessibilityElement(children: .combine)
            }
        }
    }
}
#endif
