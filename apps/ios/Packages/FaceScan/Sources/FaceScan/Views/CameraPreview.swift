#if os(iOS)
import SwiftUI
import ARKit
import SceneKit
import AVFoundation

/// The live camera with the face mesh drawn as a white wireframe (screen 6).
struct CameraPreview: UIViewRepresentable {
    let source: (any FaceCaptureSource)?

    func makeCoordinator() -> FaceMeshCoordinator { FaceMeshCoordinator() }

    func makeUIView(context: Context) -> UIView {
        if let ar = source as? ARKitFaceCaptureSource {
            let view = ARSCNView(frame: .zero)
            view.session = ar.session
            view.delegate = context.coordinator
            view.automaticallyUpdatesLighting = true
            view.preferredFramesPerSecond = 60
            view.isAccessibilityElement = false
            return view
        }
        if let vision = source as? VisionFaceCaptureSource {
            let view = PreviewLayerView()
            view.previewLayer.session = vision.captureSession
            view.previewLayer.videoGravity = .resizeAspectFill
            return view
        }
        let placeholder = UIView()
        placeholder.backgroundColor = .black
        return placeholder
    }

    func updateUIView(_ uiView: UIView, context: Context) {}
}

final class PreviewLayerView: UIView {
    override class var layerClass: AnyClass { AVCaptureVideoPreviewLayer.self }
    var previewLayer: AVCaptureVideoPreviewLayer { layer as! AVCaptureVideoPreviewLayer }
}

/// Renders the ARKit face geometry as a wireframe that follows the face.
final class FaceMeshCoordinator: NSObject, ARSCNViewDelegate, @unchecked Sendable {
    func renderer(_ renderer: any SCNSceneRenderer, nodeFor anchor: ARAnchor) -> SCNNode? {
        guard anchor is ARFaceAnchor, let device = renderer.device, let geometry = ARSCNFaceGeometry(device: device) else { return nil }
        let material = geometry.firstMaterial
        material?.fillMode = .lines
        material?.diffuse.contents = UIColor.white.withAlphaComponent(0.55)
        material?.lightingModel = .constant
        return SCNNode(geometry: geometry)
    }

    func renderer(_ renderer: any SCNSceneRenderer, didUpdate node: SCNNode, for anchor: ARAnchor) {
        guard let face = anchor as? ARFaceAnchor, let geometry = node.geometry as? ARSCNFaceGeometry else { return }
        geometry.update(from: face.geometry)
    }
}
#endif
