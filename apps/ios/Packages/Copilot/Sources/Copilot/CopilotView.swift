#if os(iOS)
import SwiftUI
import Core
import DesignSystem
import Networking

/// Screen 13 · iPhone Copilot (dark theatre).
public struct CopilotView: View {
    @Bindable var model: CopilotModel
    let toasts: ToastCenter
    /// Opens a deep link from an answer ("session/<id>") at the exact place.
    let onOpenLink: (String) -> Void
    @FocusState private var inputFocused: Bool
    private let locale = Locale(identifier: "pt_BR")

    public init(model: CopilotModel, toasts: ToastCenter, onOpenLink: @escaping (String) -> Void) {
        self.model = model
        self.toasts = toasts
        self.onOpenLink = onOpenLink
    }

    public var body: some View {
        VStack(spacing: 0) {
            header
            ScrollViewReader { proxy in
                ScrollView {
                    VStack(alignment: .leading, spacing: 14) {
                        PearlOrb(active: model.isSending || model.isListening).frame(width: 140, height: 140).frame(maxWidth: .infinity)
                            .padding(.vertical, model.messages.isEmpty ? 24 : 4)
                        if model.messages.isEmpty {
                            Text(L10n.tr("copilot.empty")).nacreFont(.callout).foregroundStyle(Color(NacreTokens.Theatre.muted))
                            suggestions(CopilotModel.starterSuggestions.map { L10n.tr($0) })
                        }
                        ForEach(model.messages) { message in
                            messageView(message).id(message.id)
                        }
                        if model.isSending {
                            if let partial = model.streamingText, !partial.isEmpty {
                                Text(partial).nacreFont(.body).foregroundStyle(Color(NacreTokens.Theatre.text))
                                    .frame(maxWidth: .infinity, alignment: .leading)
                                    .accessibilityIdentifier("copilot-streaming")
                            } else {
                                SkeletonBlock(height: 60)
                            }
                        }
                        if let error = model.errorMessage { ErrorNotice(error) { Task { await model.send() } } }
                    }
                    .padding(.horizontal, 18)
                    .padding(.bottom, 12)
                }
                .onChange(of: model.messages.count) { _, _ in
                    if let last = model.messages.last { withAnimation { proxy.scrollTo(last.id, anchor: .bottom) } }
                }
            }
            inputBar
        }
        .nacreTheme(.theatre)
        .sheet(item: $model.pendingDecision) { proposal in
            ProposalDecisionSheet(model: model, proposal: proposal) { confirmed in
                if confirmed { toasts.showSaved() }
            }
            .presentationDetents([.medium])
        }
    }

    private var header: some View {
        HStack(spacing: 10) {
            LogoMark(size: 26)
            Text(L10n.tr("copilot.title")).nacreFont(.headline)
            Spacer()
            if model.canUseVoice {
                Pill(L10n.tr("copilot.voice"), kind: .line)
            }
        }
        .padding(.horizontal, 18)
        .padding(.vertical, 10)
    }

    @ViewBuilder private func messageView(_ message: CopilotMessage) -> some View {
        switch message.role {
        case .user:
            ChatBubble(message.text ?? "", role: .outgoing)
        case .assistant:
            VStack(alignment: .leading, spacing: 10) {
                if let text = message.text { ChatBubble(text, role: .incoming) }
                ForEach(Array(message.blocks.enumerated()), id: \.offset) { _, block in blockView(block, proposals: message.proposals) }
                if message.blocks.isEmpty {
                    ForEach(message.proposals) { proposalButton($0) }
                }
                if !message.suggestions.isEmpty, message.id == model.messages.last?.id {
                    suggestions(message.suggestions)
                }
            }
        }
    }

    @ViewBuilder private func blockView(_ block: CopilotBlock, proposals: [AIProposal]) -> some View {
        switch block {
        case .stockCheck(let title, let lines):
            NacreCard {
                VStack(alignment: .leading, spacing: 8) {
                    SectionLabel(title, icon: .package)
                    ForEach(Array(lines.enumerated()), id: \.offset) { i, line in
                        HStack {
                            Text("\(line.label) · \(line.needed)").nacreFont(.body)
                            Spacer()
                            Pill(L10n.tr("copilot.stock.have", ["count": String(line.available)]), kind: line.sufficient ? .ok : .warn)
                        }
                        if i < lines.count - 1 { Divider().overlay(Color.white.opacity(0.08)) }
                    }
                    ForEach(proposals) { proposalButton($0) }
                }
            }
        case .metrics(let title, let primary, let secondary):
            NacreCard {
                VStack(alignment: .leading, spacing: 8) {
                    SectionLabel(title, icon: .chartLineUp)
                    HStack(alignment: .firstTextBaseline) {
                        VStack(alignment: .leading) {
                            Text(Formatting.moneyCompact(primary.value, locale: locale)).nacreFont(.kpi)
                            Text(primary.label).nacreFont(.caption).foregroundStyle(Color(NacreTokens.Theatre.muted))
                        }
                        Spacer()
                        if let secondary {
                            VStack(alignment: .trailing) {
                                Text(Formatting.moneyCompact(secondary.value, locale: locale)).nacreFont(.kpi).foregroundStyle(Color(NacreTokens.Pearl.strong[2]))
                                Text([secondary.label, secondary.caption].compactMap { $0 }.joined(separator: " · ")).nacreFont(.caption)
                                    .foregroundStyle(Color(NacreTokens.Theatre.muted))
                            }
                        }
                    }
                    .accessibilityElement(children: .combine)
                }
            }
        case .list(let title, let items):
            NacreCard {
                VStack(alignment: .leading, spacing: 6) {
                    SectionLabel(title, icon: .listChecks)
                    ForEach(Array(items.enumerated()), id: \.offset) { _, item in
                        Button {
                            if let link = item.link { onOpenLink(link) }
                        } label: {
                            HStack {
                                VStack(alignment: .leading, spacing: 2) {
                                    Text(item.title).nacreFont(.bodyEmphasis)
                                    if let s = item.subtitle { Text(s).nacreFont(.caption).foregroundStyle(Color(NacreTokens.Theatre.muted)) }
                                }
                                Spacer()
                                if item.link != nil { IconView(.caretRight, size: 14) }
                            }
                            .padding(.vertical, 4)
                        }
                        .buttonStyle(.plain)
                        .disabled(item.link == nil)
                    }
                }
            }
        }
    }

    @ViewBuilder private func proposalButton(_ proposal: AIProposal) -> some View {
        VStack(spacing: 6) {
            switch proposal.status {
            case .pending:
                Button {
                    model.requestDecision(proposal)
                } label: {
                    Text(proposalTitle(proposal)).frame(maxWidth: .infinity)
                }
                .buttonStyle(.nacre(.nacre, size: .small, fullWidth: true))
                .disabled(!model.canDecide)
                .accessibilityIdentifier("copilot-proposal")
                Text(L10n.tr("copilot.nothing_without_confirmation")).nacreFont(.caption).foregroundStyle(Color(NacreTokens.Theatre.muted))
            case .executed, .confirmed:
                Pill(L10n.tr("copilot.proposal.done", ["summary": proposal.summary]), kind: .ok, icon: .check)
                    .accessibilityIdentifier("copilot-proposal-done")
            case .rejected:
                Pill(L10n.tr("copilot.proposal.rejected"), kind: .line)
                    .accessibilityIdentifier("copilot-proposal-rejected")
            case .failed, .expired:
                Pill(L10n.tr("copilot.proposal.failed"), kind: .err)
                    .accessibilityIdentifier("copilot-proposal-failed")
            }
        }
        .frame(maxWidth: .infinity)
    }

    private func proposalTitle(_ p: AIProposal) -> String {
        if let cost = p.cost { return "\(p.summary) · \(Formatting.moneyCompact(cost, locale: locale))" }
        return p.summary
    }

    private func suggestions(_ items: [String]) -> some View {
        FlowLayout(spacing: 8) {
            ForEach(items, id: \.self) { s in
                ChipButton(s) { Task { await model.send(s) } }
            }
        }
    }

    private var inputBar: some View {
        HStack(spacing: 8) {
            // A text editor that fills its box (at least 44 pt, growing to four lines with the text), so
            // the whole box takes touches; a vertical TextField is only as tall as its text.
            ZStack(alignment: .topLeading) {
                Text(model.input.isEmpty ? " " : model.input)
                    .nacreFont(.body)
                    .lineLimit(4)
                    .padding(.horizontal, 5)
                    .padding(.vertical, 8)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .opacity(0)
                    .accessibilityHidden(true)
                if model.input.isEmpty {
                    Text(L10n.tr("copilot.placeholder"))
                        .nacreFont(.body)
                        .foregroundStyle(Color(NacreTokens.Theatre.muted))
                        .padding(.horizontal, 5)
                        .padding(.vertical, 8)
                        .allowsHitTesting(false)
                        .accessibilityHidden(true)
                }
                TextEditor(text: $model.input)
                    .nacreFont(.body)
                    .foregroundStyle(Color(NacreTokens.Theatre.text))
                    .scrollContentBackground(.hidden)
                    .focused($inputFocused)
                    .accessibilityLabel(L10n.tr("copilot.placeholder"))
                    .accessibilityIdentifier("copilot-input")
            }
            .frame(minHeight: NacreTokens.minTouchTarget)
            .padding(.horizontal, 9)
            .padding(.vertical, 2)
            .background(Color.white.opacity(0.06), in: RoundedRectangle(cornerRadius: 18, style: .continuous))
            // The return key sends, as in the rest of the chat.
            .onChange(of: model.input) { _, new in
                if new.hasSuffix("\n") {
                    model.input.removeLast()
                    Task { await model.send() }
                }
            }
            if model.canUseVoice {
                CircleIconButton(model.isListening ? .stop : .microphone, label: model.isListening ? L10n.tr("voice.stop") : L10n.tr("copilot.voice_input")) {
                    Task { await model.toggleListening() }
                }
            }
            Button {
                Task { await model.send() }
            } label: {
                IconView(.send, size: 18).frame(width: 44, height: 44)
                    .background(NacreGradient.pearl(), in: Circle())
                    .foregroundStyle(Color(NacreTokens.Light.ink))
            }
            .buttonStyle(.plain)
            .disabled(model.input.trimmingCharacters(in: .whitespaces).isEmpty || model.isSending || !model.canUse)
            .accessibilityLabel(L10n.tr("copilot.send"))
            .accessibilityIdentifier("copilot-send")
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 10)
        .background(Color(NacreTokens.Theatre.d1))
    }
}

/// Confirm or reject an AI proposal, with its consequences and cost.
struct ProposalDecisionSheet: View {
    @Bindable var model: CopilotModel
    let proposal: AIProposal
    let onDecided: (Bool) -> Void

    var body: some View {
        NavigationStack {
            VStack(alignment: .leading, spacing: 12) {
                Text(proposal.summary).nacreFont(.titleSmall)
                Text(proposal.rationale).nacreFont(.callout).foregroundStyle(Color(NacreTokens.Theatre.muted))
                ForEach(proposal.effects, id: \.self) { e in
                    Label { Text(e).nacreFont(.body) } icon: { IconView(.info, size: 16) }
                }
                if let cost = proposal.cost {
                    Text(L10n.tr("copilot.proposal.cost", ["amount": Formatting.money(cost, locale: Locale(identifier: "pt_BR"))])).nacreFont(.bodyEmphasis)
                }
                Text(L10n.tr("ai.never_decides")).nacreFont(.caption).foregroundStyle(Color(NacreTokens.Theatre.muted))
                if let error = model.errorMessage { ErrorNotice(error) }
                Spacer()
                HStack {
                    Button(L10n.tr("copilot.proposal.reject")) {
                        Task { await model.reject(); onDecided(false) }
                    }
                    .buttonStyle(.nacre(.ghost, fullWidth: true))
                    Button(L10n.tr("copilot.proposal.confirm")) {
                        Task {
                            await model.confirm()
                            onDecided(model.pendingDecision == nil)
                        }
                    }
                    .buttonStyle(.nacre(.nacre, fullWidth: true))
                    .accessibilityIdentifier("copilot-confirm")
                }
                .disabled(model.decidingProposal)
            }
            .padding(20)
            .navigationTitle(L10n.tr("copilot.proposal.title"))
            .navigationBarTitleDisplayMode(.inline)
        }
        .nacreTheme(.theatre)
    }
}

/// The pearl sphere of the Copilot header.
struct PearlOrb: View {
    let active: Bool
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        ZStack {
            Circle().fill(RadialGradient(colors: [Color(NacreTokens.Pearl.strong[1]).opacity(0.35), .clear], center: .center, startRadius: 40, endRadius: 90))
                .scaleEffect(1.4)
            Circle().fill(AngularGradient(colors: (NacreTokens.Pearl.strong + [NacreTokens.Pearl.strong[0]]).map(Color.init), center: .center))
                .overlay(Circle().fill(RadialGradient(colors: [.white.opacity(0.8), .clear], center: UnitPoint(x: 0.35, y: 0.3), startRadius: 2, endRadius: 50)))
                .rotationEffect(.degrees(active && !reduceMotion ? 360 : 0))
                .animation(active && !reduceMotion ? .linear(duration: 6).repeatForever(autoreverses: false) : .default, value: active)
        }
        .accessibilityHidden(true)
    }
}
#endif
