import Foundation

/// Phosphor icons (Light weight, MIT) bundled as template vectors.
public enum NacreIcon: String, CaseIterable, Sendable {
    case arrowCounterClockwise = "arrow-counter-clockwise"
    case arrowRight = "arrow-right"
    case arrowsClockwise = "arrows-clockwise"
    case bell
    case calendar = "calendar-blank"
    case camera
    case caretDown = "caret-down"
    case caretLeft = "caret-left"
    case caretRight = "caret-right"
    case chartLineUp = "chart-line-up"
    case chat = "chat-circle-text"
    case checkCircle = "check-circle"
    case check
    case circleHalf = "circle-half"
    case circle
    case clock
    case cloudUpload = "cloud-arrow-up"
    case cloudCheck = "cloud-check"
    case copy
    case cube
    case deviceMobile = "device-mobile"
    case drop
    case eyeSlash = "eye-slash"
    case eye
    case faceMask = "face-mask"
    case fingerprint
    case firstAidKit = "first-aid-kit"
    case firstAid = "first-aid"
    case gear
    case handTap = "hand-tap"
    case heartbeat
    case house
    case identificationCard = "identification-card"
    case image
    case info
    case key
    case keyboard
    case listChecks = "list-checks"
    case lock = "lock-simple"
    case mapPin = "map-pin"
    case microphoneSlash = "microphone-slash"
    case microphone
    case minus
    case notePencil = "note-pencil"
    case package
    case send = "paper-plane-tilt"
    case password
    case pause
    case pencil = "pencil-simple"
    case phoneCall = "phone-call"
    case phone
    case play
    case plus
    case qrCode = "qr-code"
    case record
    case ruler
    case scan
    case shieldCheck = "shield-check"
    case sidebar
    case signOut = "sign-out"
    case siren
    case sliders = "sliders-horizontal"
    case smiley
    case sparkle
    case stack
    case stop
    case sun
    case syringe
    case target
    case timer
    case trendUp = "trend-up"
    case userFocus = "user-focus"
    case user
    case users
    case videoCamera = "video-camera"
    case warningCircle = "warning-circle"
    case warning
    case waveform
    case wifiSlash = "wifi-slash"
    case xCircle = "x-circle"
    case xmark = "x"

    /// Asset name in Icons.xcassets.
    public var assetName: String { "ph.\(rawValue)" }
}

#if os(iOS)
import SwiftUI

public extension Image {
    init(nacre icon: NacreIcon) {
        self.init(icon.assetName, bundle: .module)
    }
}

/// An icon sized to the text style around it.
public struct IconView: View {
    let icon: NacreIcon
    let size: CGFloat
    @ScaledMetric private var scale: CGFloat = 1

    public init(_ icon: NacreIcon, size: CGFloat = 18) {
        self.icon = icon
        self.size = size
    }

    public var body: some View {
        Image(nacre: icon)
            .renderingMode(.template)
            .resizable()
            .scaledToFit()
            .frame(width: size * scale, height: size * scale)
            .accessibilityHidden(true)
    }
}
#endif
