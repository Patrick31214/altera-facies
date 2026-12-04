#if os(iOS)
import SwiftUI
import Core

// MARK: - Toasts ("Alterações salvas")

@MainActor
@Observable
public final class ToastCenter {
    public struct Toast: Identifiable, Equatable {
        public enum Kind: Equatable { case success, info, error }
        public let id = UUID()
        public let message: String
        public let kind: Kind
    }

    public private(set) var current: Toast?
    private var dismissTask: Task<Void, Never>?

    public init() {}

    public func show(_ message: String, kind: Toast.Kind = .success) {
        current = Toast(message: message, kind: kind)
        UIAccessibility.post(notification: .announcement, argument: message)
        dismissTask?.cancel()
        dismissTask = Task { [weak self] in
            try? await Task.sleep(nanoseconds: 2_600_000_000)
            guard !Task.isCancelled else { return }
            self?.current = nil
        }
    }

    /// The confirmation every save shows (rule 12).
    public func showSaved() {
        show(L10n.tr("common.saved"))
    }

    public func dismiss() { current = nil }
}

struct ToastView: View {
    let toast: ToastCenter.Toast

    var body: some View {
        HStack(spacing: 10) {
            IconView(toast.kind == .error ? .warningCircle : (toast.kind == .success ? .checkCircle : .info), size: 18)
                .foregroundStyle(toast.kind == .error ? Color(NacreTokens.Semantic.danger) : Color(NacreTokens.Semantic.ok))
            Text(toast.message).nacreFont(.bodyEmphasis).foregroundStyle(Color(NacreTokens.Light.ink))
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 12)
        .background(Color.white, in: Capsule())
        .overlay(Capsule().strokeBorder(Color(NacreTokens.Light.line), lineWidth: 1))
        .nacreShadow()
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(.isStaticText)
    }
}

public extension View {
    /// Hosts the app's toasts at the top of this view.
    func toastHost(_ center: ToastCenter) -> some View {
        overlay(alignment: .top) {
            if let toast = center.current {
                ToastView(toast: toast)
                    .padding(.top, 8)
                    .transition(.move(edge: .top).combined(with: .opacity))
                    .onTapGesture { center.dismiss() }
                    .accessibilityIdentifier("toast")
            }
        }
        .animation(.spring(duration: 0.35), value: center.current)
    }
}

// MARK: - Empty, coming soon, skeleton, offline

/// An empty state that stays small (rule: empty widgets stay small).
public struct EmptyStateView: View {
    let icon: NacreIcon
    let title: String
    let message: String?
    @Environment(\.nacrePalette) private var palette

    public init(icon: NacreIcon, title: String, message: String? = nil) {
        self.icon = icon
        self.title = title
        self.message = message
    }

    public var body: some View {
        HStack(alignment: .top, spacing: 12) {
            IconView(icon, size: 20).foregroundStyle(palette.tertiaryTextColor)
            VStack(alignment: .leading, spacing: 4) {
                Text(title).nacreFont(.bodyEmphasis).foregroundStyle(palette.textColor)
                if let message { Text(message).nacreFont(.callout).foregroundStyle(palette.secondaryTextColor) }
            }
            Spacer(minLength: 0)
        }
        .padding(14)
        .accessibilityElement(children: .combine)
    }
}

/// "Em breve": only where the engine is not built yet (rule 14).
public struct ComingSoonView: View {
    let title: String
    let message: String?

    public init(_ title: String, message: String? = nil) {
        self.title = title
        self.message = message
    }

    public var body: some View {
        VStack(spacing: 10) {
            Pill(L10n.tr("common.coming_soon"), kind: .pearl, icon: .sparkle)
            Text(title).nacreFont(.titleSmall).multilineTextAlignment(.center)
            if let message {
                Text(message).nacreFont(.callout).multilineTextAlignment(.center).opacity(0.75)
            }
        }
        .padding(20)
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("coming-soon")
    }
}

/// A shimmering placeholder used only while something really takes time.
public struct SkeletonBlock: View {
    let height: CGFloat
    @State private var phase: CGFloat = -1
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.nacrePalette) private var palette

    public init(height: CGFloat = 14) {
        self.height = height
    }

    public var body: some View {
        RoundedRectangle(cornerRadius: 6, style: .continuous)
            .fill(palette.isDark ? Color.white.opacity(0.07) : Color(NacreTokens.Light.porcelain2))
            .frame(height: height)
            .overlay {
                if !reduceMotion {
                    GeometryReader { geo in
                        LinearGradient(colors: [.clear, Color.white.opacity(palette.isDark ? 0.08 : 0.6), .clear], startPoint: .leading, endPoint: .trailing)
                            .frame(width: geo.size.width * 0.5)
                            .offset(x: phase * geo.size.width)
                    }
                    .clipShape(RoundedRectangle(cornerRadius: 6, style: .continuous))
                }
            }
            .onAppear {
                guard !reduceMotion else { return }
                withAnimation(.linear(duration: 1.3).repeatForever(autoreverses: false)) { phase = 1.5 }
            }
            .accessibilityHidden(true)
    }
}

/// Shown while the device is offline: work continues and syncs later.
public struct OfflineBanner: View {
    let pendingCount: Int

    public init(pendingCount: Int = 0) {
        self.pendingCount = pendingCount
    }

    public var body: some View {
        HStack(spacing: 8) {
            IconView(.wifiSlash, size: 16)
            Text(pendingCount > 0 ? L10n.plural("offline.banner.pending", count: pendingCount) : L10n.tr("offline.banner"))
                .nacreFont(.captionEmphasis)
            Spacer(minLength: 0)
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 9)
        .foregroundStyle(Color(NacreTokens.Semantic.warning))
        .background(Color(NacreTokens.Semantic.warningBackground))
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("offline-banner")
    }
}

/// An inline error with a retry action.
public struct ErrorNotice: View {
    let message: String
    let retry: (() -> Void)?

    public init(_ message: String, retry: (() -> Void)? = nil) {
        self.message = message
        self.retry = retry
    }

    public var body: some View {
        HStack(alignment: .top, spacing: 10) {
            IconView(.warningCircle, size: 18).foregroundStyle(Color(NacreTokens.Semantic.danger))
            Text(message).nacreFont(.callout).frame(maxWidth: .infinity, alignment: .leading)
            if let retry {
                Button(L10n.tr("common.retry"), action: retry).buttonStyle(.nacre(.ghost, size: .small))
            }
        }
        .padding(12)
        .background(Color(NacreTokens.Semantic.danger).opacity(0.1), in: RoundedRectangle(cornerRadius: NacreTokens.Radius.control, style: .continuous))
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("error-notice")
    }
}
#endif
