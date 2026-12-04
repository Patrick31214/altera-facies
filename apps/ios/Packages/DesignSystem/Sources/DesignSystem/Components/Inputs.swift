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
    let accessibilityID: String?
    let onSubmit: (() -> Void)?
    @Environment(\.nacrePalette) private var palette
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    @FocusState private var focused: Bool
    @State private var secureFocused = false

    /// `onSubmit` runs on the keyboard's return key; `accessibilityID` names the field itself (UI tests).
    public init(_ label: String, text: Binding<String>, prompt: String? = nil, isSecure: Bool = false,
                contentType: UITextContentType? = nil, keyboard: UIKeyboardType = .default,
                accessibilityID: String? = nil, onSubmit: (() -> Void)? = nil) {
        self.label = label
        _text = text
        self.prompt = prompt
        self.isSecure = isSecure
        self.contentType = contentType
        self.keyboard = keyboard
        self.accessibilityID = accessibilityID
        self.onSubmit = onSubmit
    }

    public var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(label).nacreFont(.captionEmphasis).foregroundStyle(palette.secondaryTextColor)
            Group {
                if isSecure {
                    // SwiftUI's SecureField keeps its text height (about 19 pt) inside a taller frame, so its
                    // touch area would be too small; this UIKit field fills the whole 44 pt row.
                    SecureInputField(text: $text, placeholder: prompt ?? label, label: label, contentType: contentType,
                                     font: NacreFonts.uiFont(.body, sizeCategory: UIContentSizeCategory(dynamicTypeSize)),
                                     textColor: UIColor(palette.textColor), accessibilityID: accessibilityID,
                                     isFocused: $secureFocused, onSubmit: onSubmit)
                        .frame(maxWidth: .infinity, minHeight: NacreTokens.minTouchTarget)
                } else {
                    TextField(label, text: $text, prompt: prompt.map { Text($0) })
                        .nacreFont(.body)
                        .textContentType(contentType)
                        .keyboardType(keyboard)
                        .autocorrectionDisabled()
                        .textInputAutocapitalization(.never)
                        .focused($focused)
                        .onSubmit { onSubmit?() }
                        .modifier(OptionalAccessibilityID(id: accessibilityID))
                }
            }
            .padding(.horizontal, 14)
            .frame(minHeight: NacreTokens.minTouchTarget)
            .background(palette.surfaceColor, in: RoundedRectangle(cornerRadius: NacreTokens.Radius.control, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: NacreTokens.Radius.control, style: .continuous)
                .strokeBorder(focused || secureFocused ? palette.textColor.opacity(0.6) : palette.lineColor, lineWidth: 1))
        }
    }
}

private struct OptionalAccessibilityID: ViewModifier {
    let id: String?
    func body(content: Content) -> some View {
        if let id { content.accessibilityIdentifier(id) } else { content }
    }
}

/// A secure UIKit text field that fills the height it is given (password AutoFill, the return key
/// and VoiceOver work as with SwiftUI's SecureField).
struct SecureInputField: UIViewRepresentable {
    @Binding var text: String
    let placeholder: String
    let label: String
    let contentType: UITextContentType?
    let font: UIFont
    let textColor: UIColor
    let accessibilityID: String?
    @Binding var isFocused: Bool
    let onSubmit: (() -> Void)?

    func makeCoordinator() -> Coordinator { Coordinator(self) }

    func makeUIView(context: Context) -> UITextField {
        let field = UITextField()
        field.isSecureTextEntry = true
        field.autocorrectionType = .no
        field.autocapitalizationType = .none
        field.spellCheckingType = .no
        field.returnKeyType = .go
        field.adjustsFontForContentSizeCategory = true
        field.delegate = context.coordinator
        field.addTarget(context.coordinator, action: #selector(Coordinator.changed(_:)), for: .editingChanged)
        // Fill the row: low hugging so SwiftUI may stretch it to the frame (the whole row takes touches).
        field.setContentHuggingPriority(.defaultLow, for: .vertical)
        field.setContentHuggingPriority(.defaultLow, for: .horizontal)
        field.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
        return field
    }

    func updateUIView(_ field: UITextField, context: Context) {
        context.coordinator.parent = self
        if field.text != text { field.text = text }
        field.font = font
        field.textColor = textColor
        field.placeholder = placeholder
        field.textContentType = contentType
        field.accessibilityLabel = label
        field.accessibilityIdentifier = accessibilityID
    }

    @MainActor
    final class Coordinator: NSObject, UITextFieldDelegate {
        var parent: SecureInputField
        init(_ parent: SecureInputField) { self.parent = parent }

        @objc func changed(_ field: UITextField) { parent.text = field.text ?? "" }
        func textFieldDidBeginEditing(_ textField: UITextField) { parent.isFocused = true }
        func textFieldDidEndEditing(_ textField: UITextField) { parent.isFocused = false }
        func textFieldShouldReturn(_ textField: UITextField) -> Bool {
            parent.onSubmit?()
            return true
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
