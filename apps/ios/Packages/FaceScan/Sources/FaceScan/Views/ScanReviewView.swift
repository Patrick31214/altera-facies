#if os(iOS)
import SwiftUI
import Core
import DesignSystem
import Networking

/// After the scan: on-device quality report, export, consent, upload with
/// progress, and the explicit (paid) 3D processing.
struct ScanReviewView: View {
    @Bindable var model: ScanSessionModel
    let onDone: () -> Void
    var openStudio: ((String) -> Void)? = nil
    @State private var confirmProcessing = false

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 16) {
                    if let report = model.report { reportCard(report) }
                    if model.mode == .photos || !model.photoFrames.isEmpty {
                        EstimateWatermark(.estimatedScan)
                    }
                    actionArea
                    if let error = model.lastError {
                        ErrorNotice(error)
                    }
                    privacyNote
                }
                .padding(20)
            }
            .navigationTitle(L10n.tr("scan.review.title"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    if model.phase != .uploading && model.phase != .exporting {
                        Button(model.phase == .uploaded ? L10n.tr("common.done") : L10n.tr("scan.review.discard")) {
                            if model.phase != .uploaded { model.cancel() }
                            onDone()
                        }
                    }
                }
            }
            .confirmationDialog(L10n.tr("scan.process.confirm.title"), isPresented: $confirmProcessing, titleVisibility: .visible) {
                Button(L10n.tr("scan.process.confirm.action")) { Task { await model.startProcessing() } }
                    .accessibilityIdentifier("scan-process-confirm")
                Button(L10n.tr("common.cancel"), role: .cancel) {}
            } message: {
                Text(L10n.tr("scan.process.confirm.message"))
            }
        }
        .nacreTheme(.theatre)
    }

    private func reportCard(_ report: ScanQualityReport) -> some View {
        NacreCard {
            VStack(alignment: .leading, spacing: 4) {
                SectionLabel(L10n.tr("scan.review.quality"), icon: .shieldCheck)
                CheckRow(L10n.tr("scan.review.frames"), checked: !report.issues.contains { if case .tooFewFrames = $0 { return true } else { return false } }) {
                    Text("\(report.frameCount)").nacreFont(.bodyEmphasis)
                }
                CheckRow(L10n.tr("scan.review.coverage"), checked: !report.issues.contains { if case .insufficientCoverage = $0 { return true } else { return false } }) {
                    Text("\(Int(report.minYaw))° … \(Int(report.maxYaw))°").nacreFont(.bodyEmphasis)
                }
                if let max = report.maxBlendShape {
                    CheckRow(L10n.tr("scan.check.expression"), checked: max < ExpressionCheck.neutralThreshold) {
                        Text(String(format: "%.2f", max)).nacreFont(.bodyEmphasis)
                    }
                }
                if !model.photoFrames.isEmpty {
                    CheckRow(L10n.tr("scan.review.photos"), checked: model.photoFrames.count == 3) {
                        Text("\(model.photoFrames.count)/3").nacreFont(.bodyEmphasis)
                    }
                }
                ForEach(Array(report.issues.enumerated()), id: \.offset) { _, issue in
                    Text(Self.text(for: issue))
                        .nacreFont(.caption)
                        .foregroundStyle(issue.isBlocking ? Color(NacreTokens.Semantic.danger) : Color(NacreTokens.Semantic.warning))
                }
            }
        }
    }

    @ViewBuilder private var actionArea: some View {
        switch model.phase {
        case .review:
            if model.report?.canExport == true {
                Button(L10n.tr("scan.review.export")) { Task { await model.export() } }
                    .buttonStyle(.nacre(.nacre, fullWidth: true))
                    .accessibilityIdentifier("scan-export")
            } else {
                Button(L10n.tr("scan.review.rescan")) { model.rescan(); onDone() }
                    .buttonStyle(.nacre(.primary, fullWidth: true))
            }
        case .exporting:
            HStack { ProgressView(); Text(L10n.tr("scan.review.exporting")).nacreFont(.callout) }
        case .exported:
            exportedArea
        case .uploading:
            VStack(alignment: .leading, spacing: 8) {
                ProgressView(value: model.uploadProgress)
                Text(L10n.tr("scan.upload.progress", ["percent": String(Int(model.uploadProgress * 100))])).nacreFont(.caption)
                Text(L10n.tr("scan.upload.background")).nacreFont(.caption).foregroundStyle(Color(NacreTokens.Theatre.muted))
            }
            .accessibilityElement(children: .combine)
        case .uploaded:
            VStack(alignment: .leading, spacing: 10) {
                Label { Text(L10n.tr("scan.upload.done")).nacreFont(.bodyEmphasis) } icon: { IconView(.cloudCheck, size: 18) }
                if let tracker = model.reconstruction {
                    ReconstructionStatusCard(tracker: tracker, openStudio: openStudio)
                        .task(id: tracker.reconstructionId) { await model.followReconstruction() }
                } else if let job = model.processingJob {
                    Pill(L10n.tr("scan.process.state.\(job.state.rawValue)"), kind: .ok)
                } else if model.mode == .truedepth {
                    Button(L10n.tr("scan.process.button")) { confirmProcessing = true }
                        .buttonStyle(.nacre(.nacre, fullWidth: true))
                        .accessibilityIdentifier("scan-process")
                }
            }
        default:
            EmptyView()
        }
    }

    @ViewBuilder private var exportedArea: some View {
        VStack(alignment: .leading, spacing: 12) {
            ForEach(model.packages, id: \.url) { p in
                HStack {
                    IconView(.package, size: 18)
                    Text(L10n.tr("scan.package.\(p.mode.rawValue)")).nacreFont(.body)
                    Spacer()
                    Text(ByteCountFormatter.string(fromByteCount: p.byteSize, countStyle: .file)).nacreFont(.caption)
                }
            }
            if !model.hasConsent {
                NacreCard {
                    VStack(alignment: .leading, spacing: 8) {
                        SectionLabel(L10n.tr("consent.face.title"), icon: .identificationCard)
                        Text(L10n.tr("consent.face.text")).nacreFont(.callout)
                        if model.canRecordConsent {
                            Button(L10n.tr("consent.face.attest")) { Task { await model.recordConsent() } }
                                .buttonStyle(.nacre(.ghost, fullWidth: true))
                                .accessibilityIdentifier("scan-consent")
                        } else {
                            Text(L10n.tr("consent.face.no_permission")).nacreFont(.caption)
                        }
                    }
                }
            }
            Button {
                Task { await model.upload() }
            } label: {
                IconLabel(L10n.tr("scan.upload.button"), icon: .cloudUpload)
            }
            .buttonStyle(.nacre(.primary, fullWidth: true))
            .disabled(!model.hasConsent || !model.canUpload)
            .accessibilityIdentifier("scan-upload")
        }
    }

    private var privacyNote: some View {
        Label {
            Text(L10n.tr("scan.privacy_note")).nacreFont(.caption)
        } icon: {
            IconView(.lock, size: 14)
        }
        .foregroundStyle(Color(NacreTokens.Theatre.muted))
    }

    static func text(for issue: ScanQualityReport.Issue) -> String {
        switch issue {
        case .tooFewFrames(let n, let required): return L10n.tr("scan.issue.too_few", ["count": String(n), "required": String(required)])
        case .insufficientCoverage: return L10n.tr("scan.issue.coverage")
        case .expressionNotNeutral: return L10n.tr("scan.issue.expression")
        case .blurryFrames(let n): return L10n.plural("scan.issue.blurry", count: n)
        case .poorExposure(let n): return L10n.plural("scan.issue.exposure", count: n)
        case .lowDepthCoverage(let n): return L10n.plural("scan.issue.depth", count: n)
        }
    }
}
#endif
