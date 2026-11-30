#if DEBUG
import SwiftUI
import Core
import DesignSystem

/// Every Nacre text style on one screen, for the accessibility audit in the UI tests.
/// Debug builds only; opened with the `-ui-type-specimen` launch argument.
struct TypeSpecimenView: View {
    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 8) {
                ForEach(NacreTextStyle.allCases, id: \.self) { style in
                    sample(style).accessibilityIdentifier("specimen-\(style.rawValue)")
                }
            }
            .padding(20)
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .nacreTheme(.clinic)
    }

    @ViewBuilder private func sample(_ style: NacreTextStyle) -> some View {
        let text = "\(style.rawValue) Hoje 0123"
        if style == .overline {
            OverlineText(text)
        } else {
            Text(text).nacreFont(style)
        }
    }
}
#endif
