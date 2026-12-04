#if os(iOS)
import SwiftUI
import CoreImage.CIFilterBuiltins
import Core
import Networking
import DesignSystem

/// The whole sign-in flow, on the clinic (light) theme.
public struct AuthFlowView: View {
    @Bindable var model: AuthFlowModel
    let brand: BrandConfig

    public init(model: AuthFlowModel, brand: BrandConfig) {
        self.model = model
        self.brand = brand
    }

    public var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 24) {
                HStack(spacing: 10) {
                    LogoMark(size: 34)
                    Wordmark(brand, style: .titleSmall)
                }
                .padding(.top, 24)
                content
                if let error = model.errorMessage {
                    ErrorNotice(error)
                        .accessibilityIdentifier("auth-error")
                }
            }
            .padding(.horizontal, 24)
            .padding(.bottom, 32)
            .frame(maxWidth: 460)
            .frame(maxWidth: .infinity)
        }
        .scrollDismissesKeyboard(.interactively)
        .nacreTheme(.clinic)
        .animation(.snappy, value: model.step)
    }

    @ViewBuilder private var content: some View {
        switch model.step {
        case .credentials: CredentialsStep(model: model)
        case .secondFactor(let challenge, let method): SecondFactorStep(model: model, challenge: challenge, method: method)
        case .enrollment(_, let enrollment): EnrollmentStep(model: model, enrollment: enrollment)
        case .recoveryCodes(let codes): RecoveryCodesStep(model: model, codes: codes)
        case .clinicChoice(let memberships): ClinicChoiceStep(model: model, memberships: memberships)
        case .done: ProgressView().frame(maxWidth: .infinity)
        }
    }
}

struct CredentialsStep: View {
    @Bindable var model: AuthFlowModel

    var body: some View {
        VStack(alignment: .leading, spacing: 18) {
            EmphasisTitle(L10n.tr("auth.signin.title"), emphasis: nil)
            Text(L10n.tr("auth.signin.subtitle")).nacreFont(.callout).foregroundStyle(Color(NacrePalette.clinic.textSecondary))
            NacreTextField(L10n.tr("auth.field.email"), text: $model.email, prompt: L10n.tr("auth.field.email.prompt"),
                           contentType: .username, keyboard: .emailAddress, accessibilityID: "auth-email")
            NacreTextField(L10n.tr("auth.field.password"), text: $model.password, isSecure: true, contentType: .password,
                           accessibilityID: "auth-password") { Task { await model.submitCredentials() } }
            Button {
                Task { await model.submitCredentials() }
            } label: {
                if model.isWorking { ProgressView().tint(.white) } else { Text(L10n.tr("auth.signin.submit")) }
            }
            .buttonStyle(.nacre(.primary, fullWidth: true))
            .disabled(!model.canSubmitCredentials)
            .accessibilityIdentifier("auth-submit")
            Label {
                Text(L10n.tr("auth.signin.2fa_note")).nacreFont(.caption)
            } icon: {
                IconView(.shieldCheck, size: 14)
            }
            .foregroundStyle(Color(NacrePalette.clinic.textTertiary))
        }
    }
}

struct SecondFactorStep: View {
    @Bindable var model: AuthFlowModel
    let challenge: SignInChallenge
    let method: SecondFactorMethod

    var body: some View {
        VStack(alignment: .leading, spacing: 18) {
            EmphasisTitle(L10n.tr("auth.2fa.title"), emphasis: nil)
            switch method {
            case .totp:
                Text(L10n.tr("auth.2fa.totp.instructions")).nacreFont(.callout)
                OneTimeCodeField(code: $model.code, label: L10n.tr("auth.2fa.code"))
                    .onChange(of: model.code) { _, new in
                        if new.count == 6 { Task { await model.submitCode() } }
                    }
                submit
            case .recoveryCode:
                Text(L10n.tr("auth.2fa.recovery.instructions")).nacreFont(.callout)
                NacreTextField(L10n.tr("auth.2fa.recovery.field"), text: $model.code, prompt: "XXXX-XXXX-XXXX")
                    .accessibilityIdentifier("auth-recovery")
                submit
            case .passkey:
                Text(L10n.tr("auth.2fa.passkey.instructions")).nacreFont(.callout)
                Button {
                    Task { await model.usePasskey() }
                } label: {
                    IconLabel(L10n.tr("auth.2fa.passkey.button"), icon: .fingerprint)
                }
                .buttonStyle(.nacre(.primary, fullWidth: true))
            }

            VStack(alignment: .leading, spacing: 8) {
                ForEach(challenge.methods.filter { $0 != method && ($0 != .passkey || model.passkeyAvailable) }, id: \.self) { other in
                    Button(L10n.tr("auth.2fa.use.\(other.rawValue)")) { model.switchMethod(other) }
                        .buttonStyle(.nacre(.ghost, size: .small))
                }
                Button(L10n.tr("auth.2fa.back")) { model.restart() }
                    .buttonStyle(.nacre(.ghost, size: .small))
            }
        }
    }

    private var submit: some View {
        Button {
            Task { await model.submitCode() }
        } label: {
            if model.isWorking { ProgressView().tint(.white) } else { Text(L10n.tr("auth.2fa.verify")) }
        }
        .buttonStyle(.nacre(.primary, fullWidth: true))
        .disabled(!model.canSubmitCode)
        .accessibilityIdentifier("auth-verify")
    }
}

struct EnrollmentStep: View {
    @Bindable var model: AuthFlowModel
    let enrollment: TOTPEnrollment
    @State private var copied = false

    var body: some View {
        VStack(alignment: .leading, spacing: 18) {
            EmphasisTitle(L10n.tr("auth.enroll.title"), emphasis: nil)
            Text(L10n.tr("auth.enroll.instructions")).nacreFont(.callout)
            NacreCard {
                VStack(spacing: 14) {
                    if let qr = QRCode.image(for: enrollment.otpauthURI) {
                        Image(uiImage: qr)
                            .interpolation(.none)
                            .resizable()
                            .scaledToFit()
                            .frame(width: 180, height: 180)
                            .accessibilityLabel(L10n.tr("auth.enroll.qr"))
                    }
                    Link(L10n.tr("auth.enroll.open_app"), destination: URL(string: enrollment.otpauthURI)!)
                        .nacreFont(.captionEmphasis)
                    VStack(spacing: 4) {
                        OverlineText(L10n.tr("auth.enroll.secret"))
                        Text(enrollment.secret.chunked(4)).nacreFont(.bodyEmphasis).monospaced().textSelection(.enabled)
                    }
                    Button {
                        UIPasteboard.general.setItems([[UIPasteboard.typeAutomatic: enrollment.secret]],
                                                      options: [.expirationDate: Date().addingTimeInterval(120), .localOnly: true])
                        copied = true
                    } label: {
                        IconLabel(copied ? L10n.tr("common.copied") : L10n.tr("common.copy"), icon: .copy)
                    }
                    .buttonStyle(.nacre(.ghost, size: .small))
                }
                .frame(maxWidth: .infinity)
            }
            Text(L10n.tr("auth.enroll.enter_code")).nacreFont(.callout)
            OneTimeCodeField(code: $model.code, label: L10n.tr("auth.2fa.code"))
            Button {
                Task { await model.submitCode() }
            } label: {
                if model.isWorking { ProgressView().tint(.white) } else { Text(L10n.tr("auth.enroll.confirm")) }
            }
            .buttonStyle(.nacre(.primary, fullWidth: true))
            .disabled(!model.canSubmitCode)
        }
    }
}

struct RecoveryCodesStep: View {
    @Bindable var model: AuthFlowModel
    let codes: [String]
    @State private var stored = false

    var body: some View {
        VStack(alignment: .leading, spacing: 18) {
            EmphasisTitle(L10n.tr("auth.recovery.title"), emphasis: nil)
            Text(L10n.tr("auth.recovery.instructions")).nacreFont(.callout)
            NacreCard {
                LazyVGrid(columns: [GridItem(.flexible()), GridItem(.flexible())], spacing: 10) {
                    ForEach(codes, id: \.self) { code in
                        Text(code).nacreFont(.bodyEmphasis).monospaced().textSelection(.enabled)
                    }
                }
            }
            Button {
                UIPasteboard.general.setItems([[UIPasteboard.typeAutomatic: codes.joined(separator: "\n")]],
                                              options: [.expirationDate: Date().addingTimeInterval(120), .localOnly: true])
            } label: {
                IconLabel(L10n.tr("common.copy"), icon: .copy)
            }
            .buttonStyle(.nacre(.ghost, size: .small))
            Toggle(L10n.tr("auth.recovery.stored"), isOn: $stored).nacreFont(.body)
            Button(L10n.tr("common.continue")) {
                Task { await model.acknowledgeRecoveryCodes() }
            }
            .buttonStyle(.nacre(.primary, fullWidth: true))
            .disabled(!stored || model.isWorking)
        }
    }
}

struct ClinicChoiceStep: View {
    @Bindable var model: AuthFlowModel
    let memberships: [ClinicMembership]

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            EmphasisTitle(L10n.tr("auth.clinic.title"), emphasis: nil)
            ForEach(memberships) { m in
                Button {
                    Task { await model.chooseClinic(m.clinicId) }
                } label: {
                    NacreCard {
                        HStack {
                            VStack(alignment: .leading, spacing: 2) {
                                Text(m.clinicName).nacreFont(.bodyEmphasis)
                                Text(m.organizationName).nacreFont(.caption)
                            }
                            Spacer()
                            IconView(.caretRight, size: 14)
                        }
                    }
                }
                .buttonStyle(.plain)
                .accessibilityIdentifier("clinic-\(m.clinicName)")
            }
        }
    }
}

enum QRCode {
    static func image(for string: String) -> UIImage? {
        let filter = CIFilter.qrCodeGenerator()
        filter.message = Data(string.utf8)
        filter.correctionLevel = "M"
        guard let output = filter.outputImage?.transformed(by: CGAffineTransform(scaleX: 8, y: 8)),
              let cg = CIContext().createCGImage(output, from: output.extent) else { return nil }
        return UIImage(cgImage: cg)
    }
}

extension String {
    func chunked(_ size: Int) -> String {
        stride(from: 0, to: count, by: size).map { i -> String in
            let start = index(startIndex, offsetBy: i)
            let end = index(start, offsetBy: size, limitedBy: endIndex) ?? endIndex
            return String(self[start..<end])
        }.joined(separator: " ")
    }
}
#endif
