import XCTest
@testable import DesignSystem

/// Portable checks of the design tokens (run on Linux and in the simulator).
final class TokenTests: XCTestCase {
    func testDesignBriefValues() {
        XCTAssertEqual(NacreTokens.Light.porcelain, RGBA(hex: 0xF4F0EB))
        XCTAssertEqual(NacreTokens.Light.ink, RGBA(hex: 0x16171C))
        XCTAssertEqual(NacreTokens.Theatre.d0, RGBA(hex: 0x0A0B0F))
        XCTAssertEqual(NacreTokens.Semantic.danger, RGBA(hex: 0xD9444E))
        XCTAssertEqual(NacreTokens.Clinical.toxin, RGBA(hex: 0x7F6BE6))
        XCTAssertEqual(NacreTokens.Anatomy.vein, RGBA(hex: 0x3F6FF0))
        XCTAssertEqual(NacreTokens.Radius.window, 18)
        XCTAssertEqual(NacreTokens.Radius.card, 14)
        XCTAssertEqual(NacreTokens.Radius.control, 12)
        XCTAssertEqual(NacreTokens.Pearl.angleDegrees, 118)
    }

    func testTextContrastMeetsWCAGAA() {
        for palette in [NacrePalette.clinic, .theatre] {
            for bg in [palette.background, palette.backgroundSecondary, palette.surface] {
                XCTAssertGreaterThanOrEqual(RGBA.contrast(palette.text, bg), 7, "\(palette.appearance) text")
                XCTAssertGreaterThanOrEqual(RGBA.contrast(palette.textSecondary, bg), 4.5, "\(palette.appearance) secondary")
                XCTAssertGreaterThanOrEqual(RGBA.contrast(palette.textTertiary, bg), 4.5, "\(palette.appearance) tertiary")
            }
            XCTAssertGreaterThanOrEqual(RGBA.contrast(palette.primaryText, palette.primaryFill), 4.5)
        }
        let e = NacrePalette.emergency
        for bg in [e.background, e.backgroundSecondary, e.surface.over(e.background), e.surface.over(e.backgroundSecondary)] {
            XCTAssertGreaterThanOrEqual(RGBA.contrast(e.text, bg), 7)
            XCTAssertGreaterThanOrEqual(RGBA.contrast(e.textSecondary, bg), 4.5)
            XCTAssertGreaterThanOrEqual(RGBA.contrast(e.textTertiary, bg), 4.5)
        }
    }

    func testPillTextContrast() {
        let pairs: [(RGBA, RGBA)] = [
            (NacreTokens.AccessibleText.ok, NacreTokens.Semantic.okBackground),
            (NacreTokens.AccessibleText.warning, NacreTokens.Semantic.warningBackground),
            (NacreTokens.AccessibleText.danger, NacreTokens.Semantic.dangerBackground),
            (NacreTokens.AccessibleText.toxin, NacreTokens.Clinical.toxinBackground),
            (NacreTokens.AccessibleText.filler, NacreTokens.Clinical.fillerBackground),
        ]
        for (fg, bg) in pairs {
            XCTAssertGreaterThanOrEqual(RGBA.contrast(fg, bg), 4.5)
            XCTAssertGreaterThanOrEqual(RGBA.contrast(fg, NacreTokens.Light.card), 4.5)
        }
        // Ink on every stop of the pearl gradient (nacre buttons).
        for stop in NacreTokens.Pearl.soft + NacreTokens.Pearl.strong {
            XCTAssertGreaterThanOrEqual(RGBA.contrast(NacreTokens.Light.ink, stop), 7)
        }
    }

    func testContrastMath() {
        XCTAssertEqual(RGBA.contrast(RGBA(hex: 0x000000), RGBA(hex: 0xFFFFFF)), 21, accuracy: 0.01)
        XCTAssertEqual(RGBA.contrast(RGBA(hex: 0x777777), RGBA(hex: 0x777777)), 1, accuracy: 0.0001)
        XCTAssertEqual(RGBA(hex: 0xFFFFFF, alpha: 0.5).over(RGBA(hex: 0x000000)).r, 0.5, accuracy: 0.001)
    }

    func testTypographyScale() {
        XCTAssertEqual(NacreTextStyle.timer.face, .interDisplaySemiBold)
        XCTAssertEqual(NacreTextStyle.display.face, .cardoRegular)
        XCTAssertTrue(NacreFontFace.interRegular.openTypeFeatures.contains("cv11"))
        XCTAssertTrue(NacreFontFace.interRegular.openTypeFeatures.contains("ss01"))
        for style in NacreTextStyle.allCases { XCTAssertGreaterThanOrEqual(style.pointSize, 11) }
    }

    func testBundledAssetsExistWithLicences() throws {
        let resources = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .appendingPathComponent("Sources/DesignSystem/Resources")
        for face in NacreFontFace.allCases {
            XCTAssertTrue(FileManager.default.fileExists(atPath: resources.appendingPathComponent("Fonts/\(face.fileName)").path), face.fileName)
        }
        XCTAssertTrue(FileManager.default.fileExists(atPath: resources.appendingPathComponent("Fonts/OFL-Cardo.txt").path))
        XCTAssertTrue(FileManager.default.fileExists(atPath: resources.appendingPathComponent("Fonts/OFL-Inter.txt").path))
        XCTAssertTrue(FileManager.default.fileExists(atPath: resources.appendingPathComponent("Phosphor-LICENSE.txt").path))
        for icon in NacreIcon.allCases {
            let svg = resources.appendingPathComponent("Icons.xcassets/\(icon.assetName).imageset/\(icon.rawValue).svg")
            XCTAssertTrue(FileManager.default.fileExists(atPath: svg.path), icon.rawValue)
        }
    }
}
