#if os(iOS)
import SwiftUI
import MetalKit
import Core
import DesignSystem
import Networking

/// The Metal view hosting the renderer.
struct MirrorARView: UIViewRepresentable {
    let model: MirrorModel

    final class Coordinator {
        var renderer: MirrorRenderer?
    }

    func makeCoordinator() -> Coordinator { Coordinator() }

    func makeUIView(context: Context) -> MTKView {
        let view = MTKView(frame: .zero)
        view.isAccessibilityElement = false
        if let renderer = MirrorRenderer(view: view) {
            renderer.model = model
            renderer.start()
            context.coordinator.renderer = renderer
        }
        return view
    }

    func updateUIView(_ uiView: MTKView, context: Context) {}

    static func dismantleUIView(_ uiView: MTKView, coordinator: Coordinator) {
        coordinator.renderer?.pause()
        coordinator.renderer = nil
    }
}

/// Screen 7 · AR Live Muscle Mirror (iPad first, iPhone too).
public struct MirrorView: View {
    @Bindable var model: MirrorModel
    let onClose: () -> Void
    @Environment(\.horizontalSizeClass) private var sizeClass
    @State private var showPanels = false
    @State private var showLayerSettings = false
    @State private var confirmSend = false

    public init(model: MirrorModel, onClose: @escaping () -> Void) {
        self.model = model
        self.onClose = onClose
    }

    private var isRegular: Bool { sizeClass == .regular }

    public var body: some View {
        ZStack {
            Color.black.ignoresSafeArea()
            if MirrorRenderer.isSupported {
                MirrorARView(model: model).ignoresSafeArea()
                if model.selectedLayer == .beforeAfter, model.availability(.beforeAfter) == .available, let photo = model.beforePhotos?.first {
                    BeforeAfterOverlay(photo: photo)
                }
                calloutLayer
                pointsLayer
            } else {
                GlassPanel {
                    VStack(spacing: 10) {
                        IconView(.userFocus, size: 30)
                        Text(L10n.tr("mirror.unsupported")).nacreFont(.body).multilineTextAlignment(.center)
                    }
                    .frame(maxWidth: 360)
                }
                .accessibilityIdentifier("mirror-unsupported")
            }
            availabilityNotice
            VStack(spacing: 12) {
                topBar
                HStack(alignment: .top) {
                    if isRegular || showPanels { leftPanel.frame(maxWidth: 300) }
                    Spacer()
                    if (isRegular || showPanels) && model.context.session != nil { planPanel.frame(maxWidth: 320) }
                }
                Spacer()
                layerSwitcher
            }
            .padding(isRegular ? 20 : 12)
        }
        .nacreTheme(.theatre, fillBackground: false)
        .statusBarHidden(isRegular)
        .task { await model.load() }
        .sheet(isPresented: $showLayerSettings) { layerSettings.presentationDetents([.medium]) }
        .confirmationDialog(L10n.tr("mirror.send.confirm.title"), isPresented: $confirmSend, titleVisibility: .visible) {
            Button(L10n.tr("mirror.send.confirm.action")) { Task { await model.sendToPatient(note: nil) } }
            Button(L10n.tr("common.cancel"), role: .cancel) {}
        } message: {
            Text(L10n.tr("mirror.send.confirm.message", ["patient": model.context.session?.patient.displayName ?? ""]))
        }
    }

    // MARK: Top bar

    private var topBar: some View {
        GlassPanel(padding: 10) {
            HStack(spacing: 10) {
                CircleIconButton(.caretLeft, label: L10n.tr("common.back")) {
                    model.discardRecording()
                    onClose()
                }
                Circle().fill(Color(NacreTokens.Semantic.danger)).frame(width: 9, height: 9).accessibilityHidden(true)
                Text(L10n.tr("mirror.live")).nacreFont(.headline)
                if isRegular {
                    Text(L10n.tr("mirror.follows")).nacreFont(.caption).foregroundStyle(Color(NacreTokens.Theatre.muted))
                }
                EstimateWatermark(.anatomyProjection)
                Spacer(minLength: 4)
                if !isRegular {
                    CircleIconButton(.sliders, label: L10n.tr("mirror.panels")) { showPanels.toggle() }
                }
                recordButton
                if model.context.session != nil { sendButton }
            }
        }
    }

    @ViewBuilder private var recordButton: some View {
        if model.canRecord {
            Button {
                Task { await model.toggleRecording() }
            } label: {
                switch model.recording {
                case .recording(let start):
                    TimelineView(.periodic(from: start, by: 1)) { ctx in
                        IconLabel(Formatting.elapsed(ctx.date.timeIntervalSince(start)), icon: .stop)
                    }
                default:
                    IconLabel(isRegular ? L10n.tr("mirror.record") : "", icon: .videoCamera)
                }
            }
            .buttonStyle(.nacre(.glass, size: .small))
            .accessibilityLabel(L10n.tr("mirror.record"))
            .accessibilityIdentifier("mirror-record")
        }
    }

    @ViewBuilder private var sendButton: some View {
        switch model.recording {
        case .recorded:
            Button { confirmSend = true } label: { IconLabel(L10n.tr("mirror.send"), icon: .send) }
                .buttonStyle(.nacre(.nacre, size: .small))
                .disabled(!model.canSend)
                .accessibilityHint(model.canSend ? "" : L10n.tr("mirror.send.needs_consent"))
        case .uploading(let p):
            Pill(L10n.tr("mirror.sending", ["percent": String(Int(p * 100))]), kind: .pearl)
        case .sent:
            Pill(L10n.tr("mirror.sent"), kind: .ok, icon: .check)
        case .failed(let message):
            Pill(message, kind: .err)
        default:
            Button { } label: { IconLabel(L10n.tr("mirror.send"), icon: .send) }
                .buttonStyle(.nacre(.nacre, size: .small))
                .disabled(true)
                .accessibilityHint(L10n.tr("mirror.send.record_first"))
        }
    }

    // MARK: Left panel: expressions + active muscles

    private var leftPanel: some View {
        GlassPanel {
            VStack(alignment: .leading, spacing: 10) {
                SectionLabel(L10n.tr("mirror.expression"))
                ForEach(GuidedExpression.all) { expr in
                    Button {
                        model.selectedExpression = expr
                    } label: {
                        HStack(spacing: 10) {
                            IconView(expr.id == model.selectedExpression.id && model.expressionPerformed ? .checkCircle : .smiley, size: 16)
                            Text(L10n.tr(expr.labelKey)).nacreFont(expr.id == model.selectedExpression.id ? .bodyEmphasis : .body)
                            Spacer()
                        }
                        .padding(.horizontal, 10)
                        .padding(.vertical, 7)
                        .background(expr.id == model.selectedExpression.id ? Color.white.opacity(0.1) : .clear, in: RoundedRectangle(cornerRadius: 10))
                    }
                    .buttonStyle(.plain)
                    .accessibilityAddTraits(expr.id == model.selectedExpression.id ? .isSelected : [])
                }
                Text(L10n.tr(model.selectedExpression.explanationKey)).nacreFont(.caption).foregroundStyle(Color(NacreTokens.Theatre.muted))
                SectionLabel(L10n.tr("mirror.active_muscles")).padding(.top, 6)
                if model.isTracking {
                    ForEach(model.topActivations) { a in
                        MetricBar(L10n.tr("muscle.\(a.groupId)") + (a.confidence == .indirect ? " *" : ""), fraction: Double(a.value), valueText: "\(a.percent)%")
                    }
                    if model.topActivations.contains(where: { $0.confidence == .indirect }) {
                        Text(L10n.tr("mirror.indirect_note")).nacreFont(.caption).foregroundStyle(Color(NacreTokens.Theatre.muted))
                    }
                } else {
                    Text(L10n.tr("mirror.no_face")).nacreFont(.caption).foregroundStyle(Color(NacreTokens.Theatre.muted))
                }
            }
        }
        .accessibilityElement(children: .contain)
    }

    // MARK: Right panel: the plan

    private var planPanel: some View {
        GlassPanel {
            VStack(alignment: .leading, spacing: 8) {
                SectionLabel(model.context.plannerName.map { L10n.tr("mirror.planned_by", ["name": $0]) } ?? L10n.tr("mirror.plan"))
                switch model.availability(.points) {
                case .loading:
                    SkeletonBlock(height: 14); SkeletonBlock(height: 14)
                case .noData:
                    Text(L10n.tr("mirror.points.none")).nacreFont(.caption)
                default:
                    ForEach(model.plannedPoints ?? []) { p in
                        Button {
                            model.selectedPointId = model.selectedPointId == p.id ? nil : p.id
                        } label: {
                            HStack(spacing: 8) {
                                Text(p.label).nacreFont(.captionEmphasis).padding(.horizontal, 6).padding(.vertical, 2)
                                    .background(Color(NacreTokens.Clinical.toxinBackground), in: Capsule())
                                    .foregroundStyle(Color(NacreTokens.AccessibleText.toxin))
                                Text("\(L10n.tr("region.\(p.regionId)")) · \(Formatting.quantity(p.quantity, locale: Locale(identifier: "pt_BR")))").nacreFont(.callout)
                                Spacer()
                            }
                        }
                        .buttonStyle(.plain)
                    }
                    Divider().overlay(Color.white.opacity(0.1))
                    if let point = model.selectedPoint, let muscle = point.targetMuscleId {
                        Text(L10n.tr("mirror.why_here.answer", ["muscle": L10n.tr("muscle.\(muscle)"), "action": L10n.tr("muscle.\(muscle).action")]))
                            .nacreFont(.caption)
                    } else {
                        Text(L10n.tr("mirror.why_here")).nacreFont(.caption).foregroundStyle(Color(NacreTokens.Theatre.muted))
                    }
                }
            }
        }
    }

    // MARK: Overlays

    /// Callouts with leader lines for the most active muscles.
    private var calloutLayer: some View {
        GeometryReader { geo in
            let active = model.topActivations.filter { $0.value > 0.2 }.prefix(3)
            ForEach(Array(active)) { a in
                let side = (a.left ?? 0) >= (a.right ?? 0) ? "left" : "right"
                let key = MuscleCatalog.muscle("\(a.groupId).\(side)") != nil ? "muscle.\(a.groupId).\(side)" : "muscle.\(a.groupId)"
                if let p = model.projections[key], model.selectedLayer == .muscles {
                    let labelX = p.x < geo.size.width / 2 ? max(90, p.x - 150) : min(geo.size.width - 90, p.x + 150)
                    Path { path in
                        path.move(to: CGPoint(x: p.x, y: p.y))
                        path.addLine(to: CGPoint(x: labelX, y: p.y))
                    }
                    .stroke(Color(NacreTokens.Anatomy.nerve).opacity(0.8), lineWidth: 1)
                    Circle().fill(Color(NacreTokens.Anatomy.nerve)).frame(width: 6, height: 6).position(x: p.x, y: p.y)
                    CalloutLabel(title: L10n.tr("muscle.\(a.groupId)"),
                                 subtitle: L10n.tr("mirror.callout.contracted", ["percent": String(a.percent)]))
                        .position(x: labelX, y: p.y)
                }
            }
        }
        .allowsHitTesting(false)
    }

    private var pointsLayer: some View {
        GeometryReader { _ in
            if model.selectedLayer == .points || model.selectedPointId != nil {
                ForEach(model.plannedPoints ?? []) { point in
                    ForEach(Array(point.sites.indices), id: \.self) { i in
                        if let p = model.projections["point.\(point.id.rawValue).\(i)"] {
                            Text(point.label)
                                .nacreFont(.captionEmphasis)
                                .padding(.horizontal, 5)
                                .padding(.vertical, 2)
                                .background(point.id == model.selectedPointId ? Color(NacreTokens.Clinical.toxin) : Color(NacreTokens.Clinical.toxinBackground), in: Capsule())
                                .foregroundStyle(point.id == model.selectedPointId ? Color.white : Color(NacreTokens.AccessibleText.toxin))
                                .position(x: p.x, y: p.y)
                                .accessibilityLabel("\(point.label), \(L10n.tr("region.\(point.regionId)"))")
                        }
                    }
                }
            }
        }
    }

    @ViewBuilder private var availabilityNotice: some View {
        switch model.availability(model.selectedLayer) {
        case .comingSoon:
            GlassPanel {
                ComingSoonView(L10n.tr("mirror.layer.coming_soon"), message: L10n.tr("mirror.layer.coming_soon.detail"))
                    .frame(maxWidth: 360)
            }
        case .noData:
            GlassPanel {
                Text(L10n.tr(model.selectedLayer == .points ? "mirror.points.none" : "mirror.before_after.none"))
                    .nacreFont(.callout)
                    .frame(maxWidth: 320)
            }
        default:
            EmptyView()
        }
    }

    // MARK: Layer switcher

    private var layerSwitcher: some View {
        HStack(spacing: 4) {
            ForEach(MirrorLayer.allCases) { layer in
                Button {
                    model.selectedLayer = layer
                } label: {
                    Text(L10n.tr(layer.labelKey))
                        .nacreFont(model.selectedLayer == layer ? .captionEmphasis : .caption)
                        .padding(.horizontal, 12)
                        .frame(minHeight: 36)
                        .background(model.selectedLayer == layer ? Color.white.opacity(0.16) : .clear, in: Capsule())
                }
                .buttonStyle(.plain)
                .accessibilityAddTraits(model.selectedLayer == layer ? [.isButton, .isSelected] : .isButton)
                .accessibilityIdentifier("mirror-layer-\(layer.rawValue)")
            }
            CircleIconButton(.stack, label: L10n.tr("mirror.layer.settings")) { showLayerSettings = true }
        }
        .padding(4)
        .background(.ultraThinMaterial, in: Capsule())
        .environment(\.colorScheme, .dark)
    }

    private var layerSettings: some View {
        NavigationStack {
            Form {
                ForEach([MirrorLayer.muscles, .vessels, .nerves]) { layer in
                    LayerRow(L10n.tr(layer.labelKey), swatch: swatch(layer), isAvailable: model.availability(layer) == .available,
                             isOn: Binding(get: { model.selectedLayer == layer }, set: { if $0 { model.selectedLayer = layer } }),
                             opacity: Binding(get: { model.opacity[layer] ?? 1 }, set: { model.setOpacity($0, for: layer) }))
                }
                if model.context.diagnosticsAllowed {
                    Section(L10n.tr("mirror.developer")) {
                        Toggle(L10n.tr("mirror.uv_diagnostic"), isOn: $model.showUVDiagnostics)
                    }
                }
            }
            .navigationTitle(L10n.tr("mirror.layer.settings"))
            .navigationBarTitleDisplayMode(.inline)
        }
        .nacreTheme(.theatre)
    }

    private func swatch(_ layer: MirrorLayer) -> RGBA? {
        switch layer {
        case .muscles: return NacreTokens.Anatomy.muscle
        case .vessels: return NacreTokens.Anatomy.artery
        case .nerves: return NacreTokens.Anatomy.nerve
        default: return nil
        }
    }
}

/// "Antes / depois": the previous standardised photo beside the live mirror,
/// split by a draggable divider.
struct BeforeAfterOverlay: View {
    let photo: PatientPhoto
    @State private var split: CGFloat = 0.5

    var body: some View {
        GeometryReader { geo in
            AsyncImage(url: photo.url) { phase in
                switch phase {
                case .success(let image): image.resizable().scaledToFill()
                default: Color.black.opacity(0.6)
                }
            }
            .frame(width: geo.size.width, height: geo.size.height)
            .clipped()
            .mask(alignment: .leading) { Rectangle().frame(width: geo.size.width * split) }
            Rectangle().fill(Color.white).frame(width: 2).position(x: geo.size.width * split, y: geo.size.height / 2)
                .gesture(DragGesture().onChanged { split = min(0.95, max(0.05, $0.location.x / geo.size.width)) })
            Text(L10n.tr("mirror.before")).nacreFont(.captionEmphasis).padding(8).position(x: 40, y: geo.size.height - 120)
        }
        .ignoresSafeArea()
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(L10n.tr("mirror.before_after.a11y"))
        .accessibilityAdjustableAction { direction in
            split = direction == .increment ? min(0.95, split + 0.1) : max(0.05, split - 0.1)
        }
    }
}
#endif
