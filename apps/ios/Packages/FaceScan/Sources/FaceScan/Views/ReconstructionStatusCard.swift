#if os(iOS)
import SwiftUI
import Core
import DesignSystem
import Networking

/// The live state of a 3D reconstruction: stage, progress, then the result's quality or why it failed.
public struct ReconstructionStatusCard: View {
    let tracker: ReconstructionTracker
    let openStudio: ((String) -> Void)?

    public init(tracker: ReconstructionTracker, openStudio: ((String) -> Void)? = nil) {
        self.tracker = tracker
        self.openStudio = openStudio
    }

    public var body: some View {
        NacreCard {
            VStack(alignment: .leading, spacing: 10) {
                HStack {
                    SectionLabel(L10n.tr("scan.reconstruction.title"), icon: .cube)
                    Spacer()
                    if tracker.isLive && !tracker.isFinished {
                        Pill(L10n.tr("scan.reconstruction.live"), kind: .ok, icon: .heartbeat)
                            .accessibilityIdentifier("reconstruction-live")
                    }
                }
                content
                if let error = tracker.errorMessage {
                    Text(error).nacreFont(.caption).foregroundStyle(Color(NacreTokens.AccessibleText.danger))
                }
            }
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("reconstruction-status")
    }

    @ViewBuilder private var content: some View {
        switch tracker.state {
        case nil:
            SkeletonBlock(height: 44)
        case .queued?, .processing?:
            VStack(alignment: .leading, spacing: 6) {
                Text(tracker.stageText ?? L10n.tr("scan.process.state.\(tracker.state!.rawValue)")).nacreFont(.bodyEmphasis)
                    .accessibilityIdentifier("reconstruction-stage")
                ProgressView(value: tracker.progress)
                    .accessibilityValue(L10n.tr("scan.reconstruction.progress", ["percent": String(Int(tracker.progress * 100))]))
                Text(L10n.tr("scan.reconstruction.progress", ["percent": String(Int(tracker.progress * 100))]))
                    .nacreFont(.caption).monospacedDigit()
            }
        case .done?:
            VStack(alignment: .leading, spacing: 6) {
                Label { Text(L10n.tr("scan.reconstruction.ready")).nacreFont(.bodyEmphasis) } icon: { IconView(.checkCircle, size: 18) }
                    .accessibilityIdentifier("reconstruction-ready")
                if let mm = tracker.status?.head?.accuracyMm ?? tracker.status?.accuracyMm {
                    Text(L10n.tr("scan.reconstruction.accuracy", ["mm": String(format: "%.1f", mm)])).nacreFont(.callout)
                }
                if let fidelity = tracker.status?.head?.fidelity ?? tracker.status?.fidelity {
                    Text(L10n.tr("scan.reconstruction.fidelity", ["fidelity": fidelity])).nacreFont(.caption)
                }
                if let openStudio {
                    Button { openStudio(tracker.reconstructionId) } label: {
                        IconLabel(L10n.tr("scan.reconstruction.open_studio"), icon: .arrowRight)
                    }
                    .buttonStyle(.nacre(.ghost, fullWidth: true))
                    .accessibilityIdentifier("reconstruction-open-studio")
                }
            }
        case .failed?:
            Label { Text(tracker.failureText ?? L10n.tr("scan.reconstruction.failed")).nacreFont(.bodyEmphasis) } icon: { IconView(.warningCircle, size: 18) }
                .accessibilityIdentifier("reconstruction-failed")
        }
    }
}
#endif
