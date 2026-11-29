#if os(iOS)
import SwiftUI
import UIKit
import Core
import DesignSystem
import Networking

/// Screen 9 · iPhone Emergency Assist (full screen, emergency theme).
public struct EmergencyView: View {
    @Bindable var model: EmergencyModel
    let resume: IncidentID?
    let onClose: () -> Void
    @Environment(\.openURL) private var openURL
    @State private var protocolStep: EmergencyProtocol.Step?
    @State private var photoStep: EmergencyProtocol.Step?
    @State private var confirmEnd = false
    @State private var note = ""
    private let locale = Locale(identifier: "pt_BR")

    /// `resume` reopens a specific incident (from its deep link).
    public init(model: EmergencyModel, resume: IncidentID? = nil, onClose: @escaping () -> Void) {
        self.model = model
        self.resume = resume
        self.onClose = onClose
    }

    public var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 14) {
                header
                timer
                if let cachedAt = model.cachedAt {
                    Pill(L10n.tr("emergency.cached", ["time": Formatting.time(cachedAt)]), kind: .warn, icon: .wifiSlash)
                }
                if let error = model.errorMessage { ErrorNotice(error) }
                steps
                callButton
                Text(L10n.tr("emergency.footer")).nacreFont(.caption).multilineTextAlignment(.center)
                    .foregroundStyle(Color(NacrePalette.emergency.textTertiary)).frame(maxWidth: .infinity)
                if model.pendingSync > 0 {
                    Text(L10n.plural("emergency.pending_sync", count: model.pendingSync)).nacreFont(.caption)
                        .foregroundStyle(Color(NacrePalette.emergency.textTertiary)).frame(maxWidth: .infinity)
                }
                noteField
                Button(L10n.tr("emergency.end")) { confirmEnd = true }
                    .buttonStyle(.nacre(.ghost, fullWidth: true))
                    .disabled(model.timeline?.isEnded ?? true)
            }
            .padding(.horizontal, 20)
            .padding(.vertical, 12)
            .frame(maxWidth: 640)
            .frame(maxWidth: .infinity)
        }
        .nacreTheme(.emergency)
        .task { await model.start(resume: resume) }
        .onAppear { UIApplication.shared.isIdleTimerDisabled = true }
        .onDisappear { UIApplication.shared.isIdleTimerDisabled = false }
        .sheet(item: $protocolStep) { step in ProtocolStepSheet(step: step, protocolTitle: model.emergencyProtocol?.title ?? "") {
            if !model.isDone(step) { model.toggle(step) }
            protocolStep = nil
        } }
        .sheet(item: $photoStep) { step in
            CameraCapture { data in
                photoStep = nil
                if let data { Task { await model.attachPhoto(jpeg: data, step: step) } }
            }
            .ignoresSafeArea()
        }
        .confirmationDialog(L10n.tr("emergency.end.confirm"), isPresented: $confirmEnd, titleVisibility: .visible) {
            Button(L10n.tr("emergency.end"), role: .destructive) {
                model.end()
                onClose()
            }
            Button(L10n.tr("common.cancel"), role: .cancel) {}
        }
    }

    private var header: some View {
        HStack(alignment: .top, spacing: 10) {
            IconView(.siren, size: 26).foregroundStyle(Color(NacrePalette.emergency.text))
            VStack(alignment: .leading, spacing: 2) {
                Text(L10n.tr("emergency.title")).nacreFont(.headline)
                if let subtitle {
                    Text(subtitle).nacreFont(.caption).foregroundStyle(Color(NacrePalette.emergency.textSecondary))
                }
            }
            Spacer()
            CircleIconButton(.xmark, label: L10n.tr("emergency.minimize")) { onClose() }
        }
        .accessibilityElement(children: .contain)
    }

    private var subtitle: String? {
        let patient = model.context.session.map { s -> String in
            let parts = s.patient.displayName.split(separator: " ")
            return parts.count > 1 ? "\(parts[0]) \(parts.last!.prefix(1))." : s.patient.displayName
        }
        return [patient, model.context.procedureContext].compactMap { $0 }.joined(separator: " · ").nilIfEmpty
    }

    private var timer: some View {
        VStack(spacing: 4) {
            Text(L10n.tr("emergency.elapsed")).nacreFont(.overline).foregroundStyle(Color(NacrePalette.emergency.textSecondary))
            TimelineView(.periodic(from: .now, by: 1)) { _ in
                Text(Formatting.elapsed(model.elapsed))
                    .nacreFont(.timer)
                    .monospacedDigit()
                    .accessibilityIdentifier("emergency-timer")
            }
        }
        .frame(maxWidth: .infinity)
        .accessibilityElement(children: .combine)
    }

    @ViewBuilder private var steps: some View {
        if let proto = model.emergencyProtocol {
            ForEach(Array(proto.steps.enumerated()), id: \.element.id) { index, step in
                Button {
                    tap(step)
                } label: {
                    StepRow(number: index + 1, title: step.title, subtitle: subtitle(for: step), done: model.isDone(step)) {
                        accessory(for: step)
                    }
                }
                .buttonStyle(.plain)
                .accessibilityHint(hint(for: step))
                .accessibilityIdentifier("emergency-step-\(step.id)")
            }
        } else {
            ForEach(0..<5, id: \.self) { _ in SkeletonBlock(height: 54) }
        }
    }

    private func tap(_ step: EmergencyProtocol.Step) {
        switch step.kind {
        case .protocolReview: protocolStep = step
        case .referralCall: call(step)
        default: model.toggle(step)
        }
    }

    @ViewBuilder private func accessory(for step: EmergencyProtocol.Step) -> some View {
        switch step.kind {
        case .protocolReview: IconView(.caretRight, size: 16)
        case .referralCall: IconView(.phoneCall, size: 18)
        case .assessment:
            Button { photoStep = step } label: { IconView(.camera, size: 18) }
                .buttonStyle(.plain)
                .accessibilityLabel(L10n.tr("emergency.attach_photo"))
        default: EmptyView()
        }
    }

    private func subtitle(for step: EmergencyProtocol.Step) -> String? {
        if let done = model.completionTime(step), step.kind != .stockCheck, step.kind != .referralCall {
            let photos = model.timeline?.photos(for: step.id).count ?? 0
            let base = L10n.tr("emergency.step.recorded", ["time": Formatting.time(done)])
            return photos > 0 ? "\(base) · \(L10n.plural("emergency.photos", count: photos))" : (step.detail.map { "\(base) · \($0)" } ?? base)
        }
        switch step.kind {
        case .stockCheck:
            guard model.canSeeStock else { return L10n.tr("emergency.stock.no_permission") }
            let h = model.hyaluronidase
            guard h.packages > 0 else { return L10n.tr("emergency.stock.none") }
            var parts = [L10n.plural("emergency.vials", count: h.packages)]
            parts += h.locations
            if let e = h.nearestExpiry { parts.append(L10n.tr("emergency.expiry", ["date": Formatting.monthYear(e)])) }
            return parts.joined(separator: " · ")
        case .referralCall:
            guard let c = model.primaryContact else { return L10n.tr("emergency.contact.none") }
            return "\(c.name) · \(c.role)"
        default:
            return step.detail
        }
    }

    private func hint(for step: EmergencyProtocol.Step) -> String {
        switch step.kind {
        case .protocolReview: return L10n.tr("emergency.hint.open")
        case .referralCall: return L10n.tr("emergency.hint.call")
        default: return model.isDone(step) ? L10n.tr("emergency.hint.reopen") : L10n.tr("emergency.hint.done")
        }
    }

    @ViewBuilder private var callButton: some View {
        if let contact = model.primaryContact {
            Button {
                call(model.emergencyProtocol?.steps.first { $0.kind == .referralCall })
            } label: {
                IconLabel(L10n.tr("emergency.call_now"), icon: .phoneCall)
            }
            .buttonStyle(.nacre(.danger, fullWidth: true))
            .accessibilityHint(contact.name)
            .accessibilityIdentifier("emergency-call")
        }
    }

    private func call(_ step: EmergencyProtocol.Step?) {
        guard let contact = model.primaryContact,
              let url = URL(string: "tel:\(contact.phone.filter { $0.isNumber || $0 == "+" })") else { return }
        model.callStarted(contact, step: step)
        openURL(url)
    }

    private var noteField: some View {
        HStack {
            TextField(L10n.tr("emergency.note"), text: $note)
                .nacreFont(.body)
                .padding(.horizontal, 12)
                .frame(minHeight: 44)
                .background(Color.white.opacity(0.06), in: RoundedRectangle(cornerRadius: NacreTokens.Radius.control))
            Button(L10n.tr("emergency.note.add")) {
                model.addNote(note)
                note = ""
            }
            .buttonStyle(.nacre(.glass, size: .small))
            .disabled(note.trimmingCharacters(in: .whitespaces).isEmpty)
        }
    }
}

struct ProtocolStepSheet: View {
    let step: EmergencyProtocol.Step
    let protocolTitle: String
    let onReviewed: () -> Void

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 12) {
                    Text(protocolTitle).nacreFont(.titleSmall)
                    ForEach(Array(step.instructions.enumerated()), id: \.offset) { i, line in
                        HStack(alignment: .top, spacing: 10) {
                            Text("\(i + 1)").nacreFont(.captionEmphasis).frame(width: 22, height: 22)
                                .background(Color.white.opacity(0.1), in: Circle())
                            Text(line).nacreFont(.body)
                        }
                    }
                    Text(L10n.tr("emergency.protocol.note")).nacreFont(.caption).foregroundStyle(Color(NacrePalette.emergency.textTertiary))
                    Button(L10n.tr("emergency.protocol.reviewed"), action: onReviewed)
                        .buttonStyle(.nacre(.primary, fullWidth: true))
                }
                .padding(20)
            }
            .navigationTitle(step.title)
            .navigationBarTitleDisplayMode(.inline)
        }
        .nacreTheme(.emergency)
    }
}

/// The system camera for photos of the signs (the photo library only on
/// devices without a camera).
struct CameraCapture: UIViewControllerRepresentable {
    let onFinish: (Data?) -> Void

    func makeCoordinator() -> Coordinator { Coordinator(onFinish: onFinish) }

    func makeUIViewController(context: Context) -> UIImagePickerController {
        let picker = UIImagePickerController()
        picker.sourceType = UIImagePickerController.isSourceTypeAvailable(.camera) ? .camera : .photoLibrary
        picker.delegate = context.coordinator
        return picker
    }

    func updateUIViewController(_ uiViewController: UIImagePickerController, context: Context) {}

    final class Coordinator: NSObject, UIImagePickerControllerDelegate, UINavigationControllerDelegate {
        let onFinish: (Data?) -> Void
        init(onFinish: @escaping (Data?) -> Void) { self.onFinish = onFinish }

        func imagePickerController(_ picker: UIImagePickerController, didFinishPickingMediaWithInfo info: [UIImagePickerController.InfoKey: Any]) {
            let image = info[.originalImage] as? UIImage
            onFinish(image?.jpegData(compressionQuality: 0.92))
        }

        func imagePickerControllerDidCancel(_ picker: UIImagePickerController) {
            onFinish(nil)
        }
    }
}

extension String {
    var nilIfEmpty: String? { isEmpty ? nil : self }
}
#endif
