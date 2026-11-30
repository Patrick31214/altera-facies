import SwiftUI
import Core
import DesignSystem
import Networking
import FaceScan
import ARMirror
import VoiceClinic
import EmergencyAssist
import Copilot

/// The scan, mirror and voice tabs: pick today's session, then open the tool
/// full screen over the tab.
struct FeaturePicker: View {
    enum Feature { case scan, mirror, voice }
    @Bindable var model: AppModel
    let feature: Feature

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 14) {
                EmphasisTitle(title, emphasis: nil, style: .title)
                Text(subtitle).nacreFont(.callout).foregroundStyle(Color(NacrePalette.clinic.textSecondary))
                if !allowed {
                    EmptyStateView(icon: .lock, title: L10n.tr("feature.no_permission"))
                } else {
                    if feature == .mirror {
                        Button { model.open(.mirror(session: nil, layer: nil)) } label: {
                            IconLabel(L10n.tr("mirror.without_patient"), icon: .faceMask)
                        }
                        .buttonStyle(.nacre(.ghost, fullWidth: true))
                    }
                    SectionLabel(L10n.tr("feature.choose_session"), icon: .calendar)
                    if let today = model.today {
                        if today.isEmpty {
                            NacreCard(padding: 0) { EmptyStateView(icon: .calendar, title: L10n.tr("today.empty")) }
                        }
                        ForEach(today) { s in
                            Button { open(s) } label: { SessionRow(session: s) }
                                .buttonStyle(.plain)
                                .accessibilityIdentifier("pick-\(s.patient.displayName)")
                        }
                    } else {
                        SkeletonBlock(height: 64)
                    }
                }
            }
            .padding(20)
            .frame(maxWidth: 760, alignment: .leading)
            .frame(maxWidth: .infinity)
        }
        .nacreTheme(.clinic)
    }

    private var allowed: Bool {
        switch feature {
        case .scan: return model.permissions.allows(.scanCapture)
        case .mirror: return model.permissions.allows(.mirrorUse)
        case .voice: return model.permissions.allows(.recordsDictate)
        }
    }

    private var title: String {
        switch feature {
        case .scan: return L10n.tr("scan.title")
        case .mirror: return L10n.tr("mirror.title")
        case .voice: return L10n.tr("voice.title")
        }
    }

    private var subtitle: String {
        switch feature {
        case .scan: return L10n.tr("scan.picker.subtitle")
        case .mirror: return L10n.tr("mirror.picker.subtitle")
        case .voice: return L10n.tr("voice.picker.subtitle")
        }
    }

    private func open(_ s: SessionContext) {
        switch feature {
        case .scan: model.open(.scan(session: s.id, mode: .truedepth))
        case .mirror: model.open(.mirror(session: s.id, layer: nil))
        case .voice: model.open(.voice(session: s.id))
        }
    }
}

/// Resolves the session of a route before building a feature model.
struct SessionResolver<Content: View>: View {
    let model: AppModel
    let sessionId: SessionID?
    let required: Bool
    @ViewBuilder let content: (SessionContext?) -> Content
    @State private var session: SessionContext?
    @State private var resolved = false

    var body: some View {
        Group {
            if resolved {
                if required && session == nil {
                    VStack(spacing: 14) {
                        EmptyStateView(icon: .calendar, title: L10n.tr("feature.session_required"))
                        Button(L10n.tr("common.close")) { model.fullScreen = nil }.buttonStyle(.nacre(.primary))
                    }
                    .padding(24)
                    .nacreTheme(.clinic)
                } else {
                    content(session)
                }
            } else {
                ProgressView()
            }
        }
        .task {
            session = await model.session(for: sessionId)
            resolved = true
        }
    }
}

struct ScanHost: View {
    let model: AppModel
    let sessionId: SessionID?
    let mode: AppRoute.ScanMode

    var body: some View {
        SessionResolver(model: model, sessionId: sessionId, required: true) { session in
            if let session { ScanScreen(model: model, session: session, mode: mode) }
        }
    }
}

private struct ScanScreen: View {
    @State private var scan: ScanSessionModel

    init(model: AppModel, session: SessionContext, mode: AppRoute.ScanMode) {
        let env = model.env
        let context = ScanContext(session: session, permissions: model.permissions, appVersion: env.appVersion,
                                  deviceModel: DeviceInfo.modelIdentifier, osVersion: UIDevice.current.systemVersion,
                                  workingDirectory: env.workingDirectory.appendingPathComponent("Scans", isDirectory: true))
        let scan = ScanSessionModel(context: context, api: env.api, uploads: env.uploads, clock: env.clock,
                                    sourceFactory: { CaptureSourceFactory.make(mode: $0) })
        scan.mode = mode == .photos ? .photos : .truedepth
        _scan = State(initialValue: scan)
        self.appModel = model
    }

    private let appModel: AppModel

    var body: some View {
        ScanView(model: scan) { appModel.fullScreen = nil }
    }
}

struct MirrorHost: View {
    let model: AppModel
    let sessionId: SessionID?
    let layer: String?

    var body: some View {
        SessionResolver(model: model, sessionId: sessionId, required: false) { session in
            MirrorScreen(model: model, session: session, layer: layer)
        }
    }
}

private struct MirrorScreen: View {
    @State private var mirror: MirrorModel
    private let appModel: AppModel

    init(model: AppModel, session: SessionContext?, layer: String?) {
        let env = model.env
        let mirror = MirrorModel(context: MirrorContext(session: session, permissions: model.permissions,
                                                        plannerName: session?.professionalName, diagnosticsAllowed: env.diagnosticsAllowed),
                                 api: env.api, uploads: env.uploads, packs: env.packs,
                                 recorder: ReplayKitExplanationRecorder(directory: env.workingDirectory.appendingPathComponent("Videos", isDirectory: true)),
                                 clock: env.clock)
        if let layer, let selected = MirrorLayer(rawValue: layer) { mirror.selectedLayer = selected }
        _mirror = State(initialValue: mirror)
        appModel = model
    }

    var body: some View {
        MirrorView(model: mirror) { appModel.fullScreen = nil }
            .onChange(of: mirror.recording) { _, state in
                if state == .sent { appModel.toasts.show(L10n.tr("mirror.sent")) }
            }
    }
}

struct VoiceHost: View {
    let model: AppModel
    let sessionId: SessionID?

    var body: some View {
        SessionResolver(model: model, sessionId: sessionId, required: true) { session in
            if let session { VoiceScreen(model: model, session: session) }
        }
    }
}

private struct VoiceScreen: View {
    @State private var voice: VoiceClinicModel
    private let appModel: AppModel

    init(model: AppModel, session: SessionContext) {
        let env = model.env
        _voice = State(initialValue: VoiceClinicModel(context: VoiceContext(session: session, permissions: model.permissions, locale: env.locale),
                                                      api: env.api, recognizer: OnDeviceSpeechRecognizer(), store: env.clinicalStore, clock: env.clock))
        appModel = model
    }

    var body: some View {
        VoiceClinicView(model: voice, toasts: appModel.toasts) { appModel.fullScreen = nil }
            .toastHost(appModel.toasts)
    }
}

struct EmergencyHost: View {
    let model: AppModel
    let sessionId: SessionID?
    let incidentId: IncidentID?

    var body: some View {
        SessionResolver(model: model, sessionId: sessionId, required: false) { session in
            EmergencyScreen(model: model, session: session, incidentId: incidentId)
        }
    }
}

private struct EmergencyScreen: View {
    @State private var emergency: EmergencyModel?
    private let appModel: AppModel
    private let incidentId: IncidentID?

    init(model: AppModel, session: SessionContext?, incidentId: IncidentID?) {
        let env = model.env
        appModel = model
        self.incidentId = incidentId
        if let clinic = model.membership?.clinicId {
            _emergency = State(initialValue: EmergencyModel(
                context: EmergencyContext(session: session, clinicId: clinic, userId: model.storedSession?.user.id,
                                          permissions: model.permissions, procedureContext: session?.procedureSummary),
                api: env.api, store: env.clinicalStore, outbox: env.outbox, uploads: env.uploads, clock: env.clock))
        }
    }

    var body: some View {
        if let emergency {
            EmergencyView(model: emergency, resume: incidentId) { appModel.fullScreen = nil }
        }
    }
}

struct CopilotHost: View {
    let model: AppModel
    @State private var copilot: CopilotModel?

    var body: some View {
        ZStack {
            if let copilot {
                CopilotView(model: copilot, toasts: model.toasts) { model.openRelativeLink($0) }
            } else {
                // The theatre background until the model exists: an empty view would never run `.task`.
                Color(NacreTokens.Theatre.d0).ignoresSafeArea()
            }
        }
        .toolbar(.hidden, for: .navigationBar)
        .task {
            if copilot == nil {
                copilot = CopilotModel(api: model.env.api, recognizer: OnDeviceSpeechRecognizer(), permissions: model.permissions,
                                       locale: model.env.locale, clock: model.env.clock)
            }
        }
    }
}

enum DeviceInfo {
    /// "iPhone16,1".
    static var modelIdentifier: String {
        if let simulated = ProcessInfo.processInfo.environment["SIMULATOR_MODEL_IDENTIFIER"] { return simulated }
        var info = utsname()
        uname(&info)
        return withUnsafeBytes(of: &info.machine) { raw in
            String(decoding: raw.prefix { $0 != 0 }, as: UTF8.self)
        }
    }
}
