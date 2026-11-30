#if os(iOS)
import XCTest
import SwiftUI
import Core
@testable import DesignSystem

/// Runs in the iOS Simulator: fonts and icons load from the bundle, and every
/// component renders at the smallest and largest Dynamic Type sizes.
@MainActor
final class ComponentRenderTests: XCTestCase {
    func testFontsRegisterAndCarryFeatures() {
        XCTAssertTrue(NacreFonts.registerAll())
        for face in NacreFontFace.allCases {
            XCTAssertNotNil(UIFont(name: face.postScriptName, size: 12), face.rawValue)
        }
        let body = NacreFonts.uiFont(.body, sizeCategory: .large)
        XCTAssertEqual(body.fontName, "Inter-Regular")
        let big = NacreFonts.uiFont(.body, sizeCategory: .accessibilityExtraExtraExtraLarge)
        XCTAssertGreaterThan(big.pointSize, body.pointSize * 1.8, "body must follow Dynamic Type")
    }

    func testEveryTextStyleFollowsDynamicTypeBothWays() {
        for style in NacreTextStyle.allCases {
            let small = NacreFonts.uiFont(style, sizeCategory: .extraSmall).pointSize
            let normal = NacreFonts.uiFont(style, sizeCategory: .large).pointSize
            let largest = NacreFonts.uiFont(style, sizeCategory: .accessibilityExtraExtraExtraLarge).pointSize
            XCTAssertLessThan(small, normal, "\(style.rawValue) must get smaller with smaller text")
            XCTAssertGreaterThan(largest, normal, "\(style.rawValue) must get larger with larger text")
        }
    }

    func testEveryIconLoads() {
        for icon in NacreIcon.allCases {
            XCTAssertNotNil(UIImage(named: icon.assetName, in: .module, with: nil), icon.rawValue)
        }
    }

    func render<V: View>(_ view: V, size: DynamicTypeSize, palette: NacrePalette = .clinic, width: CGFloat = 390) -> UIImage? {
        let renderer = ImageRenderer(content: view.frame(width: width).nacreTheme(palette).environment(\.dynamicTypeSize, size))
        renderer.scale = 1
        return renderer.uiImage
    }

    func testComponentsRenderAtExtremeTypeSizes() {
        let brand = BrandConfig(name: "Altera Facies", urlScheme: "altera")
        for size in [DynamicTypeSize.xSmall, .large, .accessibility5] {
            let views: [AnyView] = [
                AnyView(Button("Revisar e confirmar") {}.buttonStyle(.nacre(.primary, fullWidth: true))),
                AnyView(Button("Preparar pedido") {}.buttonStyle(.nacre(.nacre))),
                AnyView(HStack { Pill("tem 4", kind: .ok); Pill("tem 1", kind: .warn); Pill("glabela", kind: .toxin) }),
                AnyView(NacreCard { CheckRow("Regiões") { Text("glabela") } }),
                AnyView(MetricBar("Corrugador", fraction: 0.72, valueText: "72%")),
                AnyView(ProgressRing(progress: 0.68).frame(width: 120, height: 120)),
                AnyView(StepRow(number: 1, title: "Interromper a aplicação", subtitle: "14:29 · registrado", done: true) { EmptyView() }),
                AnyView(ComingSoonView("Camada anatômica")),
                AnyView(EmptyStateView(icon: .calendar, title: "Sem atendimentos hoje")),
                AnyView(OfflineBanner(pendingCount: 2)),
                AnyView(Wordmark(brand)),
                AnyView(EmphasisTitle("Bom dia, ", emphasis: "Dra. Marina")),
                AnyView(ChatBubble("Tenho estoque para amanhã?", role: .outgoing)),
                AnyView(EstimateWatermark(.anatomyProjection)),
                AnyView(LogoMark(size: 48)),
            ]
            for (i, v) in views.enumerated() {
                let image = render(v, size: size)
                XCTAssertNotNil(image, "component \(i) at \(size)")
                XCTAssertGreaterThan(image?.size.height ?? 0, 0, "component \(i) at \(size)")
            }
            XCTAssertNotNil(render(GlassPanel { MetricBar("Prócero", fraction: 0.64, valueText: "64%") }, size: size, palette: .theatre))
        }
    }
}
#endif
