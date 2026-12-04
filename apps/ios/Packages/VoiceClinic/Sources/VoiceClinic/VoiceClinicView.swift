#if os(iOS)
import SwiftUI
import Core
import DesignSystem
import Networking

/// Screen 8 · iPhone Voice Clinic (clinic theme).
public struct VoiceClinicView: View {
    @Bindable var model: VoiceClinicModel
    let toasts: ToastCenter
    let onClose: () -> Void
    @State private var editing: ClinicalApplication?
    @State private var editingTranscript = false
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    private let locale = Locale(identifier: "pt_BR")

    public init(model: VoiceClinicModel, toasts: ToastCenter, onClose: @escaping () -> Void) {
        self.model = model
        self.toasts = toasts
        self.onClose = onClose
    }

    public var body: some View {
        ScrollView {
            VStack(spacing: 16) {
                header
                micOrb
                Waveform(levels: model.levels, active: model.phase == .listening)
                    .frame(height: 56)
                transcriptCard
                if let error = model.errorMessage { ErrorNotice(error) }
                if model.draft != nil { structuredCard }
                actions
            }
            .padding(.horizontal, 20)
            .padding(.bottom, 24)
            .frame(maxWidth: 640)
            .frame(maxWidth: .infinity)
        }
        .nacreTheme(.clinic)
        .sheet(item: $editing) { app in
            ApplicationEditor(application: app) { updated in
                model.updateApplication(updated)
                editing = nil
                toasts.showSaved()
            }
        }
        .sheet(isPresented: Binding(get: { if case .confirming = model.phase { return true }; return model.phase == .saving },
                                    set: { if !$0 { Task { await model.cancelConfirmation() } } })) {
            ConfirmRecordSheet(model: model) { saved in
                if saved {
                    toasts.showSaved()
                }
            }
            .presentationDetents([.medium, .large])
        }
        .sheet(isPresented: $editingTranscript) {
            TranscriptEditor(text: model.transcript) { model.editTranscript($0); editingTranscript = false }
        }
        .onDisappear { model.stopListening() }
    }

    private var header: some View {
        HStack(alignment: .top) {
            CircleIconButton(.caretLeft, label: L10n.tr("common.back")) { model.stopListening(); onClose() }
            VStack(alignment: .leading, spacing: 2) {
                if let s = model.context.session {
                    Text(L10n.tr("scan.session_subtitle", ["patient": s.patient.displayName, "number": String(s.number)]))
                        .nacreFont(.caption).foregroundStyle(Color(NacrePalette.clinic.textTertiary))
                }
                Text(L10n.tr("voice.title")).nacreFont(.headline)
            }
            Spacer()
            Text(Formatting.elapsed(model.elapsed))
                .nacreFont(.captionEmphasis).monospacedDigit()
                .padding(.horizontal, 10).padding(.vertical, 5)
                .background(Color(NacreTokens.Light.porcelain2), in: Capsule())
                .accessibilityLabel(L10n.tr("voice.elapsed"))
                .accessibilityValue(Formatting.elapsed(model.elapsed))
        }
        .padding(.top, 8)
    }

    private var micOrb: some View {
        Button {
            Task { await model.toggleListening() }
        } label: {
            ZStack {
                Circle().fill(NacreGradient.pearl().opacity(0.25)).frame(width: 150, height: 150)
                    .scaleEffect(model.phase == .listening && !reduceMotion ? 1.06 : 1)
                    .animation(reduceMotion ? nil : .easeInOut(duration: 0.9).repeatForever(autoreverses: true), value: model.phase == .listening)
                Circle().fill(NacreGradient.pearl()).frame(width: 110, height: 110)
                IconView(model.phase == .listening ? .stop : .microphone, size: 26).foregroundStyle(Color(NacreTokens.Light.ink))
            }
        }
        .buttonStyle(.plain)
        .disabled(!model.canDictate)
        .accessibilityLabel(model.phase == .listening ? L10n.tr("voice.stop") : L10n.tr("voice.start"))
        .accessibilityIdentifier("voice-mic")
    }

    private var transcriptCard: some View {
        NacreCard {
            VStack(alignment: .leading, spacing: 8) {
                HStack {
                    SectionLabel(L10n.tr("voice.live_transcript"), icon: .waveform)
                    Spacer()
                    if model.canType {
                        Button(L10n.tr(model.transcript.isEmpty ? "voice.type" : "common.edit")) { editingTranscript = true }
                            .buttonStyle(.nacre(.ghost, size: .small))
                            .accessibilityIdentifier(model.transcript.isEmpty ? "voice-type" : "voice-edit")
                    }
                }
                if model.transcript.isEmpty {
                    Text(L10n.tr("voice.hint")).nacreFont(.callout).foregroundStyle(Color(NacrePalette.clinic.textTertiary))
                } else {
                    Text(verbatim: "“\(model.transcript)”").nacreFont(.body).textSelection(.enabled)
                        .accessibilityIdentifier("voice-transcript")
                }
                if model.phase == .listening, !model.liveEntities.isEmpty {
                    FlowLayout(spacing: 6) {
                        ForEach(Array(model.liveEntities.enumerated()), id: \.offset) { _, e in
                            Pill(e.text, kind: kind(e.kind))
                        }
                    }
                }
            }
        }
    }

    private func kind(_ k: DictationParser.EntityKind) -> Pill.Kind {
        switch k {
        case .region: return .toxin
        case .quantity: return .ink
        case .lot: return .line
        case .product: return .filler
        }
    }

    @ViewBuilder private var structuredCard: some View {
        if let draft = model.draft {
            NacreCard {
                VStack(alignment: .leading, spacing: 2) {
                    SectionLabel(L10n.tr("voice.structured"), icon: .sparkle)
                    CheckRow(L10n.tr("voice.row.regions"), checked: !draft.regions.isEmpty) {
                        FlowLayout(spacing: 4) {
                            ForEach(draft.regions, id: \.self) { r in
                                Pill(RegionLabel.text(r), kind: .forProduct(draft.applications.first { $0.region == r }?.productKind ?? .other))
                            }
                        }
                        .frame(maxWidth: 200, alignment: .trailing)
                    }
                    Divider()
                    CheckRow(L10n.tr("voice.row.products"), checked: !draft.warnings.contains { [DraftWarning.Code.lotMissing, .lotNotInStock, .lotExpired].contains($0.code) }) {
                        Text(draft.lotCodes.isEmpty ? L10n.tr("voice.row.no_lot") : draft.lotCodes.joined(separator: " · ")).nacreFont(.bodyEmphasis)
                    }
                    Divider()
                    CheckRow(L10n.tr("voice.row.quantities"), checked: !draft.totals.isEmpty) {
                        Text(draft.totals.map { Formatting.quantity($0, locale: locale) }.joined(separator: " · ")).nacreFont(.bodyEmphasis)
                    }
                    Divider()
                    CheckRow(L10n.tr("voice.row.intercurrences"), checked: draft.intercurrences != nil) {
                        Text(draft.intercurrences.map { $0.isEmpty ? L10n.tr("voice.none") : $0.joined(separator: "; ") } ?? L10n.tr("voice.not_said"))
                            .nacreFont(.bodyEmphasis).multilineTextAlignment(.trailing)
                    }
                    Divider()
                    CheckRow(L10n.tr("voice.row.return"), checked: draft.returnDate != nil) {
                        DatePicker("", selection: Binding(get: { draft.returnDate ?? Date() }, set: { model.setReturnDate($0) }), displayedComponents: .date)
                            .labelsHidden()
                            .environment(\.locale, locale)
                    }
                    if !draft.applications.isEmpty {
                        Divider()
                        ForEach(draft.applications) { app in
                            Button { editing = app } label: {
                                HStack {
                                    Text("\(RegionLabel.text(app.region)) · \(Formatting.quantity(app.quantity, locale: locale))").nacreFont(.callout)
                                    Spacer()
                                    Text(app.lot?.code ?? L10n.tr("voice.row.no_lot")).nacreFont(.caption)
                                        .foregroundStyle(app.lot == nil ? Color(NacreTokens.AccessibleText.warning) : Color(NacrePalette.clinic.textTertiary))
                                    IconView(.pencil, size: 14)
                                }
                                .padding(.vertical, 6)
                            }
                            .buttonStyle(.plain)
                            .accessibilityHint(L10n.tr("voice.edit_hint"))
                        }
                    }
                    if !draft.unparsedFragments.isEmpty {
                        Text(L10n.tr("voice.unparsed", ["text": draft.unparsedFragments.joined(separator: " · ")]))
                            .nacreFont(.caption).foregroundStyle(Color(NacreTokens.AccessibleText.warning)).padding(.top, 6)
                    }
                }
            }
            .accessibilityIdentifier("voice-structured")
        }
    }

    @ViewBuilder private var actions: some View {
        switch model.phase {
        case .stopped:
            Button {
                Task { await model.structure() }
            } label: {
                IconLabel(L10n.tr("voice.structure"), icon: .sparkle)
            }
            .buttonStyle(.nacre(.nacre, fullWidth: true))
            .disabled(model.transcript.isEmpty)
            .accessibilityIdentifier("voice-structure")
            Text(L10n.tr("voice.structure.note")).nacreFont(.caption).foregroundStyle(Color(NacrePalette.clinic.textTertiary))
        case .structuring, .proposing:
            ProgressView().frame(maxWidth: .infinity)
        case .drafted:
            if let draft = model.draft, !draft.totals.isEmpty {
                Text(L10n.tr("voice.effects", ["stock": draft.totals.map { "−" + Formatting.quantity($0, locale: locale) }.joined(separator: " e ")]))
                    .nacreFont(.caption).foregroundStyle(Color(NacrePalette.clinic.textTertiary))
            }
            Button {
                Task { await model.review() }
            } label: {
                IconLabel(L10n.tr("voice.review_confirm"), icon: .check)
            }
            .buttonStyle(.nacre(.primary, fullWidth: true))
            .disabled(!model.canConfirm)
            .accessibilityIdentifier("voice-review")
        case .saved:
            Button(L10n.tr("voice.new")) { model.reset() }.buttonStyle(.nacre(.ghost, fullWidth: true))
        default:
            EmptyView()
        }
    }
}

/// The confirmation of the AI proposal: what will happen, then save.
struct ConfirmRecordSheet: View {
    @Bindable var model: VoiceClinicModel
    let onFinish: (Bool) -> Void

    var body: some View {
        NavigationStack {
            VStack(alignment: .leading, spacing: 14) {
                if case .confirming(let proposal) = model.phase {
                    Text(proposal.summary).nacreFont(.titleSmall)
                    ForEach(proposal.effects, id: \.self) { effect in
                        Label { Text(effect).nacreFont(.body) } icon: { IconView(.checkCircle, size: 16) }
                    }
                    if let warnings = model.draft?.warnings, !warnings.isEmpty {
                        ForEach(Array(warnings.enumerated()), id: \.offset) { _, w in
                            Label { Text(L10n.tr("voice.warning.\(w.code.rawValue)")).nacreFont(.callout) } icon: { IconView(.warning, size: 16) }
                                .foregroundStyle(Color(NacreTokens.AccessibleText.warning))
                        }
                    }
                    Text(L10n.tr("ai.never_decides")).nacreFont(.caption).foregroundStyle(Color(NacrePalette.clinic.textTertiary))
                }
                if let error = model.errorMessage { ErrorNotice(error) }
                Spacer()
                Button {
                    Task {
                        let saved = await model.confirm()
                        onFinish(saved)
                    }
                } label: {
                    if model.phase == .saving { ProgressView().tint(.white) } else { Text(L10n.tr("voice.confirm_save")) }
                }
                .buttonStyle(.nacre(.primary, fullWidth: true))
                .disabled(model.phase == .saving)
                .accessibilityIdentifier("voice-confirm")
            }
            .padding(20)
            .navigationTitle(L10n.tr("voice.review_confirm"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button(L10n.tr("common.back")) { Task { await model.cancelConfirmation() } }
                }
            }
        }
        .nacreTheme(.clinic)
    }
}

/// Edits one application (region side, quantity, lot).
struct ApplicationEditor: View {
    @State var application: ClinicalApplication
    let onSave: (ClinicalApplication) -> Void
    @State private var lotCode = ""
    @Environment(\.dismiss) private var dismiss

    init(application: ClinicalApplication, onSave: @escaping (ClinicalApplication) -> Void) {
        _application = State(initialValue: application)
        _lotCode = State(initialValue: application.lot?.code ?? "")
        self.onSave = onSave
    }

    var body: some View {
        NavigationStack {
            Form {
                Section(L10n.tr("voice.row.regions")) {
                    Text(RegionLabel.text(application.region))
                    Picker(L10n.tr("voice.side"), selection: $application.region.side) {
                        Text(L10n.tr("side.left")).tag(FacialRegion.Side.left)
                        Text(L10n.tr("side.right")).tag(FacialRegion.Side.right)
                        Text(L10n.tr("side.bilateral")).tag(FacialRegion.Side.bilateral)
                        Text(L10n.tr("side.midline")).tag(FacialRegion.Side.midline)
                    }
                }
                Section(L10n.tr("voice.row.quantities")) {
                    Stepper(value: $application.quantity.value, in: 0...400, step: application.quantity.unit == .units ? 1 : 0.1) {
                        Text(Formatting.quantity(application.quantity, locale: Locale(identifier: "pt_BR")))
                    }
                }
                Section(L10n.tr("voice.lot")) {
                    TextField(L10n.tr("voice.lot"), text: $lotCode)
                        .textInputAutocapitalization(.characters)
                        .autocorrectionDisabled()
                }
            }
            .navigationTitle(L10n.tr("voice.edit_application"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button(L10n.tr("common.cancel")) { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button(L10n.tr("common.save")) {
                        var updated = application
                        let code = lotCode.trimmingCharacters(in: .whitespaces).uppercased()
                        updated.lot = code.isEmpty ? nil : LotReference(code: code, productId: application.lot?.code == code ? application.lot?.productId : nil,
                                                                         productName: application.lot?.productName, productKind: application.productKind)
                        onSave(updated)
                    }
                }
            }
        }
    }
}

struct TranscriptEditor: View {
    @State var text: String
    let onSave: (String) -> Void
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            TextEditor(text: $text)
                .nacreFont(.body)
                .accessibilityIdentifier("voice-transcript-editor")
                .padding()
                .navigationTitle(L10n.tr("voice.live_transcript"))
                .navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    ToolbarItem(placement: .cancellationAction) { Button(L10n.tr("common.cancel")) { dismiss() } }
                    ToolbarItem(placement: .confirmationAction) {
                        Button(L10n.tr("common.save")) { onSave(text) }.accessibilityIdentifier("voice-transcript-save")
                    }
                }
        }
    }
}

/// The animated bars under the microphone.
struct Waveform: View {
    let levels: [Float]
    let active: Bool

    var body: some View {
        HStack(alignment: .center, spacing: 4) {
            ForEach(Array(levels.enumerated()), id: \.offset) { i, level in
                Capsule()
                    .fill(Color(NacreTokens.Light.ink))
                    .frame(width: 4, height: barHeight(level, index: i))
            }
        }
        .animation(.easeOut(duration: 0.08), value: levels)
        .accessibilityHidden(true)
    }

    private func barHeight(_ level: Float, index: Int) -> CGFloat {
        let base: CGFloat = CGFloat(level) * 56
        let activity: CGFloat = active ? 1 : 0.2
        let shape: CGFloat = 0.6 + 0.4 * CGFloat(abs(sin(Double(index))))
        return max(6, base * activity * shape)
    }
}

/// "corrugador E", "glabela".
public enum RegionLabel {
    public static func text(_ r: FacialRegion) -> String {
        let base = L10n.tr(r.labelKey)
        switch r.side {
        case .left: return "\(base) \(L10n.tr("side.left.short"))"
        case .right: return "\(base) \(L10n.tr("side.right.short"))"
        default: return base
        }
    }
}
#endif
