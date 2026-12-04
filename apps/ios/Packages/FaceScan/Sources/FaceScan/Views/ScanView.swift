#if os(iOS)
import SwiftUI
import Core
import DesignSystem
import Networking

/// Screen 6 · iPhone 3D scan (dark theatre).
public struct ScanView: View {
    @Bindable var model: ScanSessionModel
    let onClose: () -> Void
    let openStudio: ((String) -> Void)?
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var showReview = false

    /// `openStudio` opens a finished reconstruction in the 3D Studio (the website).
    public init(model: ScanSessionModel, openStudio: ((String) -> Void)? = nil, onClose: @escaping () -> Void) {
        self.model = model
        self.openStudio = openStudio
        self.onClose = onClose
    }

    public var body: some View {
        VStack(spacing: 16) {
            header
            ZStack {
                ovalPreview
            }
            .frame(maxWidth: .infinity)
            .layoutPriority(1)
            statusBlock
            controls
            SegmentedPills([(ScanMode.truedepth, L10n.tr("scan.mode.truedepth")), (ScanMode.photos, L10n.tr("scan.mode.photos"))],
                           selection: $model.mode)
                .disabled(!model.canChangeMode)
                .accessibilityIdentifier("scan-mode")
        }
        .padding(.horizontal, 20)
        .padding(.bottom, 12)
        .nacreTheme(.theatre)
        .onChange(of: model.phase) { _, phase in
            if phase == .review { showReview = true }
        }
        .sheet(isPresented: $showReview) {
            ScanReviewView(model: model, onDone: {
                showReview = false
                onClose()
            }, openStudio: openStudio)
            .presentationDetents([.large])
            .interactiveDismissDisabled(model.phase == .exporting || model.phase == .uploading)
        }
        .onDisappear {
            if model.phase == .scanning || model.phase == .starting { model.cancel() }
        }
    }

    private var header: some View {
        HStack(alignment: .top) {
            CircleIconButton(.caretLeft, label: L10n.tr("common.back")) {
                model.cancel()
                onClose()
            }
            VStack(alignment: .leading, spacing: 2) {
                Text(L10n.tr("scan.session_subtitle", ["patient": model.context.session.patient.displayName, "number": String(model.context.session.number)]))
                    .nacreFont(.caption)
                    .foregroundStyle(Color(NacreTokens.Theatre.muted))
                Text(L10n.tr("scan.title")).nacreFont(.headline)
            }
            Spacer()
            Pill(model.mode == .truedepth ? L10n.tr("scan.badge.truedepth") : L10n.tr("scan.badge.photos"),
                 kind: model.mode == .truedepth ? .ok : .warn)
        }
    }

    private var ovalPreview: some View {
        GeometryReader { geo in
            let width = min(geo.size.width * 0.82, geo.size.height * 0.72)
            let height = width * 1.32
            ZStack {
                CameraPreview(source: model.phase == .scanning || model.phase == .starting ? previewSource : nil)
                    // Rebuilt when the camera source appears or changes.
                    .id(model.phase == .scanning || model.phase == .starting ? previewSource.map { ObjectIdentifier($0) } : nil)
                    .frame(width: width, height: height)
                    .clipShape(Ellipse())
                    .overlay(Ellipse().strokeBorder(Color.white.opacity(0.08), lineWidth: 6))
                    .overlay {
                        if model.phase == .scanning && !reduceMotion { ScanSweep().clipShape(Ellipse()) }
                    }
                    .overlay {
                        if case .unavailable(let reason) = model.phase {
                            VStack(spacing: 10) {
                                IconView(.userFocus, size: 34)
                                Text(reason).nacreFont(.callout).multilineTextAlignment(.center)
                            }
                            .padding(24)
                            .foregroundStyle(Color(NacreTokens.Theatre.muted))
                            .accessibilityIdentifier("scan-unavailable")
                        }
                    }
                Ellipse()
                    .trim(from: 0, to: model.progress)
                    .stroke(NacreGradient.strong, style: StrokeStyle(lineWidth: 4, lineCap: .round))
                    .rotationEffect(.degrees(-90))
                    .frame(width: width + 26, height: height + 26)
                    .animation(reduceMotion ? nil : .easeOut(duration: 0.3), value: model.progress)
                    .accessibilityHidden(true)
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(L10n.tr("scan.preview.a11y"))
        .accessibilityValue(model.guidanceText)
    }

    private var previewSource: (any FaceCaptureSource)? { model.previewSource }

    private var statusBlock: some View {
        VStack(spacing: 8) {
            Text("\(Int((model.progress * 100).rounded()))%")
                .nacreFont(.metric)
                .accessibilityLabel(L10n.tr("scan.progress"))
                .accessibilityValue("\(Int((model.progress * 100).rounded()))%")
            if !model.guidanceText.isEmpty {
                Text(model.guidanceText)
                    .nacreFont(.callout)
                    .foregroundStyle(Color(NacreTokens.Theatre.muted))
                    .multilineTextAlignment(.center)
                    .accessibilityIdentifier("scan-guidance")
                    .accessibilityAddTraits(.updatesFrequently)
            }
            if let g = model.guidance {
                HStack(spacing: 8) {
                    CheckChip(L10n.tr("scan.check.light"), passed: g.lightCheck != .attention)
                    CheckChip(g.distanceCentimetres.map { "\($0) cm" } ?? L10n.tr("scan.check.distance"), passed: g.distanceCheck == .passed)
                    CheckChip(g.expressionCheck == .unavailable ? L10n.tr("scan.check.expression_visual") : L10n.tr("scan.check.expression"),
                              passed: g.expressionCheck != .attention)
                }
            }
        }
        .frame(minHeight: 92)
    }

    private var controls: some View {
        HStack {
            Button {
                model.includeStandardPhotos.toggle()
            } label: {
                HStack(spacing: 6) {
                    IconView(model.includeStandardPhotos ? .checkCircle : .circle, size: 16)
                    Text(L10n.tr("scan.include_photos")).nacreFont(.caption).multilineTextAlignment(.leading)
                }
                .foregroundStyle(Color(NacreTokens.Theatre.muted))
                .frame(maxWidth: .infinity, alignment: .leading)
            }
            .buttonStyle(.plain)
            .disabled(model.mode != .truedepth || !model.canChangeMode)
            .opacity(model.mode == .truedepth ? 1 : 0)
            .accessibilityAddTraits(model.includeStandardPhotos ? .isSelected : [])

            RecordButton(isRecording: model.phase == .scanning || model.phase == .starting) {
                Task {
                    switch model.phase {
                    case .scanning, .starting: model.finishScanning()
                    default: await model.start()
                    }
                }
            }
            .disabled(!model.canCapture)

            Button(L10n.tr("common.cancel")) {
                model.cancel()
                onClose()
            }
            .nacreFont(.caption)
            .foregroundStyle(Color(NacreTokens.Theatre.muted))
            .frame(maxWidth: .infinity, alignment: .trailing)
        }
    }
}

/// The capture button: a white ring with a red disc (idle) or square (recording).
struct RecordButton: View {
    let isRecording: Bool
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            ZStack {
                Circle().strokeBorder(Color.white, lineWidth: 4).frame(width: 74, height: 74)
                RoundedRectangle(cornerRadius: isRecording ? 8 : 28, style: .continuous)
                    .fill(Color(NacreTokens.Semantic.danger))
                    .frame(width: isRecording ? 30 : 56, height: isRecording ? 30 : 56)
                    .animation(.snappy(duration: 0.2), value: isRecording)
            }
        }
        .buttonStyle(.plain)
        .accessibilityLabel(isRecording ? L10n.tr("scan.action.finish") : L10n.tr("scan.action.start"))
        .accessibilityIdentifier("scan-record")
    }
}

/// The vertical light sweep across the oval while scanning.
struct ScanSweep: View {
    var body: some View {
        TimelineView(.animation) { timeline in
            GeometryReader { geo in
                let t = timeline.date.timeIntervalSinceReferenceDate.truncatingRemainder(dividingBy: 2.4) / 2.4
                let x = geo.size.width * (0.15 + 0.7 * (t < 0.5 ? t * 2 : (1 - t) * 2))
                LinearGradient(colors: [.clear, .white.opacity(0.85), .clear], startPoint: .leading, endPoint: .trailing)
                    .frame(width: 10)
                    .blur(radius: 2)
                    .position(x: x, y: geo.size.height / 2)
                    .frame(height: geo.size.height)
            }
        }
        .allowsHitTesting(false)
        .accessibilityHidden(true)
    }
}
#endif
