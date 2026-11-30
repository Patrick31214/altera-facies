#if os(iOS)
import SwiftUI

/// A text field framed the Nacre way, with a visible label above it.
public struct NacreTextField: View {
    let label: String
    @Binding var text: String
    let prompt: String?
    let isSecure: Bool
    let contentType: UITextContentType?
    let keyboard: UIKeyboardType
    @Environment(\.nacrePalette) private var palette
    @FocusState private var focused: Bool

    public init(_ label: String, text: Binding<String>, prompt: String? = nil, isSecure: Bool = false,
                contentType: UITextContentType? = nil, keyboard: UIKeyboardType = .default) {
        self.label = label
        _text = text
        self.prompt = prompt
        self.isSecure = isSecure
        self.contentType = contentType
        self.keyboard = keyboard
    }

    public var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(label).nacreFont(.captionEmphasis).foregroundStyle(palette.secondaryTextColor)
            Group {
                if isSecure {
                    SecureField(label, text: $text, prompt: prompt.map { Text($0) })
                } else {
                    TextField(label, text: $text, prompt: prompt.map { Text($0) })
                }
            }
            .nacreFont(.body)
            .textContentType(contentType)
            .keyboardType(keyboard)
            .autocorrectionDisabled()
            .textInputAutocapitalization(.never)
            .focused($focused)
            .padding(.horizontal, 14)
            .frame(minHeight: NacreTokens.minTouchTarget)
            .background(palette.surfaceColor, in: RoundedRectangle(cornerRadius: NacreTokens.Radius.control, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: NacreTokens.Radius.control, style: .continuous)
                .strokeBorder(focused ? palette.textColor.opacity(0.6) : palette.lineColor, lineWidth: 1))
        }
    }
}

/// A one-time-code field: six large digit boxes over a hidden text field so
/// AutoFill ("From Messages" / password managers) and VoiceOver work.
public struct OneTimeCodeField: View {
    @Binding var code: String
    let length: Int
    let label: String
    @FocusState private var focused: Bool
    @Environment(\.nacrePalette) private var palette

    public init(code: Binding<String>, length: Int = 6, label: String) {
        _code = code
        self.length = length
        self.label = label
    }

    public var body: some View {
        ZStack {
            TextField(label, text: $code)
                .keyboardType(.numberPad)
                .textContentType(.oneTimeCode)
                .focused($focused)
                .opacity(0.02)
                .onChange(of: code) { _, new in
                    let digits = String(new.filter(\.isNumber).prefix(length))
                    if digits != new { code = digits }
                }
                .accessibilityLabel(label)
                .accessibilityIdentifier("otp-field")
            HStack(spacing: 8) {
                ForEach(0..<length, id: \.self) { i in
                    let chars = Array(code)
                    Text(i < chars.count ? String(chars[i]) : "")
                        .nacreFont(.metric)
                        .frame(maxWidth: .infinity, minHeight: 54)
                        .background(palette.surfaceColor, in: RoundedRectangle(cornerRadius: NacreTokens.Radius.control, style: .continuous))
                        .overlay(RoundedRectangle(cornerRadius: NacreTokens.Radius.control, style: .continuous)
                            .strokeBorder(focused && i == min(chars.count, length - 1) ? palette.textColor : palette.lineColor, lineWidth: 1))
                }
            }
            .allowsHitTesting(false)
            .accessibilityHidden(true)
        }
        .contentShape(Rectangle())
        .onTapGesture { focused = true }
        .onAppear { focused = true }
    }
}
#endif
