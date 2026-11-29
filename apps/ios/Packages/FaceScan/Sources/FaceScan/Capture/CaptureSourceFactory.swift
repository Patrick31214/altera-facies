#if os(iOS)
import Foundation

/// Picks the right camera for a mode on this device: ARKit TrueDepth when
/// available (both modes), otherwise AVFoundation + Vision for photos. Returns
/// nil when the device cannot do the mode (the screen says so; never faked).
public enum CaptureSourceFactory {
    @MainActor
    public static func make(mode: ScanMode) -> (any FaceCaptureSource)? {
        if ARKitFaceCaptureSource.isSupported { return ARKitFaceCaptureSource() }
        if mode == .photos, VisionFaceCaptureSource.isAvailable { return VisionFaceCaptureSource() }
        return nil
    }
}
#endif
