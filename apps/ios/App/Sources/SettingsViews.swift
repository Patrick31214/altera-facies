import SwiftUI
import Core
import DesignSystem
import Networking

/// Account, clinic, uploads, privacy and (DEBUG) developer switches.
struct SettingsView: View {
    let model: AppModel
    @Environment(\.dismiss) private var dismiss
    @State private var confirmSignOut = false
    @State private var confirmSignOutEverywhere = false
    @AppStorage("developer.uvDiagnostics") private var uvDiagnostics = false

    var body: some View {
        NavigationStack {
            List {
                if let s = model.storedSession {
                    Section(L10n.tr("settings.account")) {
                        LabeledContent(L10n.tr("settings.name"), value: s.user.displayName)
                        LabeledContent(L10n.tr("settings.email"), value: s.user.email)
                        if let m = s.selectedMembership {
                            LabeledContent(L10n.tr("settings.clinic"), value: m.clinicName)
                        }
                    }
                    if s.memberships.count > 1 {
                        Section(L10n.tr("settings.switch_clinic")) {
                            ForEach(s.memberships) { m in
                                Button {
                                    Task {
                                        try? await model.env.session.selectClinic(m.clinicId)
                                        model.toasts.showSaved()
                                        dismiss()
                                    }
                                } label: {
                                    HStack {
                                        Text(m.clinicName)
                                        Spacer()
                                        if m.clinicId == s.selectedClinicId { IconView(.check, size: 14) }
                                    }
                                }
                            }
                        }
                    }
                }
                Section {
                    NavigationLink(L10n.tr("notifications.settings")) { NotificationSettingsView(model: model, standalone: false) }
                        .accessibilityIdentifier("open-notification-settings")
                    NavigationLink(L10n.tr("uploads.title")) { UploadsList(model: model) }
                    NavigationLink(L10n.tr("privacy.title")) { PrivacyView() }
                    NavigationLink(L10n.tr("settings.licences")) { LicencesView() }
                }
                #if DEBUG
                Section(L10n.tr("mirror.developer")) {
                    Toggle(L10n.tr("mirror.uv_diagnostic"), isOn: $uvDiagnostics)
                }
                #endif
                Section {
                    LabeledContent(L10n.tr("settings.version"), value: model.env.appVersion)
                    if let server = model.env.server {
                        LabeledContent(L10n.tr("settings.server"), value: server.baseURL.host ?? server.baseURL.absoluteString)
                    }
                    #if DEBUG
                    if model.env.usesDevelopmentAPI {
                        Text(DevelopmentAPI.detail).nacreFont(.caption)
                    }
                    #endif
                }
                Section {
                    Button(L10n.tr("settings.sign_out"), role: .destructive) { confirmSignOut = true }
                        .accessibilityIdentifier("sign-out")
                    Button(L10n.tr("settings.sign_out_everywhere"), role: .destructive) { confirmSignOutEverywhere = true }
                        .accessibilityIdentifier("sign-out-everywhere")
                } footer: {
                    Text(L10n.tr("settings.sign_out_everywhere.footer")).nacreFont(.caption)
                }
            }
            .navigationTitle(L10n.tr("settings.title"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button(L10n.tr("common.close")) { dismiss() } } }
            .confirmationDialog(L10n.tr("settings.sign_out.confirm"), isPresented: $confirmSignOut, titleVisibility: .visible) {
                Button(L10n.tr("settings.sign_out"), role: .destructive) { Task { await model.signOut() } }
                Button(L10n.tr("common.cancel"), role: .cancel) {}
            }
            .confirmationDialog(L10n.tr("settings.sign_out_everywhere.confirm"), isPresented: $confirmSignOutEverywhere, titleVisibility: .visible) {
                Button(L10n.tr("settings.sign_out_everywhere"), role: .destructive) { Task { await model.signOut(everywhere: true) } }
                Button(L10n.tr("common.cancel"), role: .cancel) {}
            }
        }
        .nacreTheme(.clinic, fillBackground: false)
    }
}

struct UploadsView: View {
    let model: AppModel
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            UploadsList(model: model)
                .toolbar { ToolbarItem(placement: .cancellationAction) { Button(L10n.tr("common.close")) { dismiss() } } }
        }
    }
}

/// Every upload with its progress; failed ones can be retried.
struct UploadsList: View {
    let model: AppModel

    var body: some View {
        List {
            if model.uploadJobs.isEmpty {
                EmptyStateView(icon: .cloudCheck, title: L10n.tr("uploads.empty"))
            }
            ForEach(model.uploadJobs) { job in
                VStack(alignment: .leading, spacing: 6) {
                    HStack {
                        IconView(icon(job.kind), size: 16)
                        Text(L10n.tr("uploads.kind.\(job.kind.rawValue)")).nacreFont(.bodyEmphasis)
                        Spacer()
                        Text(ByteCountFormatter.string(fromByteCount: job.byteSize, countStyle: .file)).nacreFont(.caption)
                    }
                    if job.isActive { ProgressView(value: job.fractionCompleted) }
                    HStack {
                        Text(L10n.tr("uploads.state.\(job.state.rawValue)")).nacreFont(.caption)
                        if let error = job.lastError, job.state == .failed { Text(error).nacreFont(.caption).foregroundStyle(Color(NacreTokens.AccessibleText.danger)) }
                        Spacer()
                        if job.state == .failed || job.state == .cancelled {
                            Button(L10n.tr("common.retry")) { Task { try? await model.env.uploads.retryJob(job.id) } }
                                .buttonStyle(.nacre(.ghost, size: .small))
                        } else if job.isActive {
                            Button(L10n.tr("common.cancel")) { Task { try? await model.env.uploads.cancel(job.id) } }
                                .buttonStyle(.nacre(.ghost, size: .small))
                        }
                    }
                }
                .accessibilityElement(children: .combine)
            }
        }
        .navigationTitle(L10n.tr("uploads.title"))
    }

    private func icon(_ kind: UploadKind) -> NacreIcon {
        switch kind {
        case .scanPackage: return .cube
        case .explanationVideo: return .videoCamera
        case .incidentPhoto: return .camera
        }
    }
}

/// How face data is used (Apple's rules and LGPD).
struct PrivacyView: View {
    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 14) {
                ForEach(1...6, id: \.self) { i in
                    VStack(alignment: .leading, spacing: 4) {
                        Text(L10n.tr("privacy.item\(i).title")).nacreFont(.headline)
                        Text(L10n.tr("privacy.item\(i).body")).nacreFont(.body)
                    }
                }
            }
            .padding(20)
        }
        .navigationTitle(L10n.tr("privacy.title"))
        .nacreTheme(.clinic)
    }
}

/// Third-party fonts, icons and their licences.
struct LicencesView: View {
    var body: some View {
        List {
            LicenceRow(name: "Cardo", detail: "SIL Open Font License 1.1 · David J. Perry")
            LicenceRow(name: "Inter / Inter Display", detail: "SIL Open Font License 1.1 · The Inter Project Authors")
            LicenceRow(name: "Phosphor Icons", detail: "MIT License · Phosphor Icons")
        }
        .navigationTitle(L10n.tr("settings.licences"))
    }
}

private struct LicenceRow: View {
    let name: String
    let detail: String

    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(name).nacreFont(.bodyEmphasis)
            Text(detail).nacreFont(.caption)
        }
    }
}
