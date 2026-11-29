#if os(iOS)
import Foundation
import Metal
import MetalKit
import ARKit
import UIKit
import Core

/// Draws the camera and the anatomy layers on the tracked ARKit face mesh with
/// Metal at 60 fps. Each installed layer is a texture in ARKit's face UV layout,
/// drawn with its own opacity. Without an installed pack it draws no anatomy at
/// all (the UI shows "Camada anatômica: em breve"); the developer-only UV
/// diagnostic texture can be drawn instead behind a debug flag.
@MainActor
public final class MirrorRenderer: NSObject {
    public static var isSupported: Bool { ARFaceTrackingConfiguration.isSupported && MTLCreateSystemDefaultDevice() != nil }

    public let session = ARSession()
    weak var model: MirrorModel?

    private let device: any MTLDevice
    private let commandQueue: any MTLCommandQueue
    private let cameraPipeline: any MTLRenderPipelineState
    private let facePipeline: any MTLRenderPipelineState
    private let cameraDepthState: any MTLDepthStencilState
    private let faceDepthState: any MTLDepthStencilState
    private var textureCache: CVMetalTextureCache?
    private let textureLoader: MTKTextureLoader
    private var layerTextures: [URL: any MTLTexture] = [:]
    private var diagnosticTexture: (any MTLTexture)?

    /// Frames in flight: vertex data and camera textures are triple-buffered so
    /// the CPU never overwrites what the GPU is still reading.
    private static let maxFramesInFlight = 3
    private let inFlight = DispatchSemaphore(value: MirrorRenderer.maxFramesInFlight)
    private var frameIndex = 0
    private var positionBuffers: [(any MTLBuffer)?] = Array(repeating: nil, count: MirrorRenderer.maxFramesInFlight)
    /// CVMetalTextures must stay alive until the GPU finished with them.
    private var cameraTextureRefs: [[CVMetalTexture]] = Array(repeating: [], count: MirrorRenderer.maxFramesInFlight)
    private var uvBuffer: (any MTLBuffer)?
    private var indexBuffer: (any MTLBuffer)?
    private var indexCount = 0
    private var muscleBindings: [String: SurfaceBinding] = [:]
    private var pointBindings: [String: SurfaceBinding] = [:]
    private var boundPointIds: Set<PlannedPointID> = []
    private var lastModelPush: TimeInterval = 0
    private var viewportSize: CGSize = .zero
    private var orientation: UIInterfaceOrientation = .portrait

    struct FaceUniforms {
        var mvp: simd_float4x4
        var opacity: Float
        var padding: SIMD3<Float> = .zero
    }

    struct CameraVertex {
        var position: SIMD2<Float>
        var uv: SIMD2<Float>
    }

    public init?(view: MTKView) {
        guard let device = MTLCreateSystemDefaultDevice(), let queue = device.makeCommandQueue() else { return nil }
        self.device = device
        self.commandQueue = queue
        view.device = device
        view.colorPixelFormat = .bgra8Unorm
        view.depthStencilPixelFormat = .depth32Float
        view.preferredFramesPerSecond = 60
        view.framebufferOnly = true
        do {
            let library = try device.makeLibrary(source: MirrorShaders.source, options: nil)
            let camera = MTLRenderPipelineDescriptor()
            camera.vertexFunction = library.makeFunction(name: "camera_vertex")
            camera.fragmentFunction = library.makeFunction(name: "camera_fragment")
            camera.colorAttachments[0].pixelFormat = view.colorPixelFormat
            camera.depthAttachmentPixelFormat = view.depthStencilPixelFormat
            cameraPipeline = try device.makeRenderPipelineState(descriptor: camera)

            let face = MTLRenderPipelineDescriptor()
            face.vertexFunction = library.makeFunction(name: "face_vertex")
            face.fragmentFunction = library.makeFunction(name: "face_fragment")
            face.colorAttachments[0].pixelFormat = view.colorPixelFormat
            face.colorAttachments[0].isBlendingEnabled = true
            face.colorAttachments[0].sourceRGBBlendFactor = .one
            face.colorAttachments[0].destinationRGBBlendFactor = .oneMinusSourceAlpha
            face.colorAttachments[0].sourceAlphaBlendFactor = .one
            face.colorAttachments[0].destinationAlphaBlendFactor = .oneMinusSourceAlpha
            face.depthAttachmentPixelFormat = view.depthStencilPixelFormat
            facePipeline = try device.makeRenderPipelineState(descriptor: face)
        } catch {
            return nil
        }
        let noDepth = MTLDepthStencilDescriptor()
        noDepth.depthCompareFunction = .always
        noDepth.isDepthWriteEnabled = false
        let lessEqual = MTLDepthStencilDescriptor()
        lessEqual.depthCompareFunction = .lessEqual
        lessEqual.isDepthWriteEnabled = true
        guard let a = device.makeDepthStencilState(descriptor: noDepth), let b = device.makeDepthStencilState(descriptor: lessEqual) else { return nil }
        cameraDepthState = a
        faceDepthState = b
        textureLoader = MTKTextureLoader(device: device)
        super.init()
        CVMetalTextureCacheCreate(nil, nil, device, nil, &textureCache)
        view.delegate = self
        // A mirror: the selfie image is shown flipped, like a real mirror.
        view.transform = CGAffineTransform(scaleX: -1, y: 1)
    }

    public func start() {
        guard ARFaceTrackingConfiguration.isSupported else { return }
        let configuration = ARFaceTrackingConfiguration()
        configuration.isLightEstimationEnabled = true
        configuration.maximumNumberOfTrackedFaces = 1
        if let format = ARFaceTrackingConfiguration.supportedVideoFormats.filter({ $0.framesPerSecond >= 60 })
            .max(by: { $0.imageResolution.width < $1.imageResolution.width }) {
            configuration.videoFormat = format
        }
        muscleBindings = [:]
        pointBindings = [:]
        boundPointIds = []
        session.run(configuration, options: [.resetTracking, .removeExistingAnchors])
    }

    public func pause() {
        session.pause()
    }

    // MARK: Textures

    private func texture(for url: URL) -> (any MTLTexture)? {
        if let t = layerTextures[url] { return t }
        // Linear sampling into the non-sRGB drawable keeps authored colours.
        let options: [MTKTextureLoader.Option: Any] = [.SRGB: false, .generateMipmaps: true, .textureStorageMode: MTLStorageMode.private.rawValue]
        guard let t = try? textureLoader.newTexture(URL: url, options: options) else { return nil }
        layerTextures[url] = t
        return t
    }

    private func diagnostic() -> (any MTLTexture)? {
        if let diagnosticTexture { return diagnosticTexture }
        let size = 512
        let descriptor = MTLTextureDescriptor.texture2DDescriptor(pixelFormat: .rgba8Unorm, width: size, height: size, mipmapped: false)
        guard let texture = device.makeTexture(descriptor: descriptor) else { return nil }
        let pixels = UVDiagnosticPattern.rgba(size: size)
        pixels.withUnsafeBytes { raw in
            texture.replace(region: MTLRegionMake2D(0, 0, size, size), mipmapLevel: 0, withBytes: raw.baseAddress!, bytesPerRow: size * 4)
        }
        diagnosticTexture = texture
        return texture
    }

    private func cameraTexture(_ buffer: CVPixelBuffer, plane: Int, format: MTLPixelFormat) -> (any MTLTexture)? {
        guard let cache = textureCache else { return nil }
        let width = CVPixelBufferGetWidthOfPlane(buffer, plane), height = CVPixelBufferGetHeightOfPlane(buffer, plane)
        var out: CVMetalTexture?
        let status = CVMetalTextureCacheCreateTextureFromImage(nil, cache, buffer, nil, format, width, height, plane, &out)
        guard status == kCVReturnSuccess, let out, let texture = CVMetalTextureGetTexture(out) else { return nil }
        cameraTextureRefs[frameIndex].append(out)
        return texture
    }

    // MARK: Geometry

    private func updateGeometry(_ geometry: ARFaceGeometry) -> (any MTLBuffer)? {
        let vertices = geometry.vertices
        let positionsLength = vertices.count * MemoryLayout<SIMD3<Float>>.stride
        if positionBuffers[frameIndex] == nil || positionBuffers[frameIndex]!.length != positionsLength {
            positionBuffers[frameIndex] = device.makeBuffer(length: positionsLength, options: .storageModeShared)
        }
        guard let buffer = positionBuffers[frameIndex] else { return nil }
        vertices.withUnsafeBytes { raw in
            buffer.contents().copyMemory(from: raw.baseAddress!, byteCount: positionsLength)
        }
        if uvBuffer == nil {
            let uvs = geometry.textureCoordinates
            uvBuffer = uvs.withUnsafeBytes { device.makeBuffer(bytes: $0.baseAddress!, length: uvs.count * MemoryLayout<SIMD2<Float>>.stride) }
            let indices = geometry.triangleIndices
            indexCount = indices.count
            indexBuffer = indices.withUnsafeBytes { device.makeBuffer(bytes: $0.baseAddress!, length: indices.count * MemoryLayout<Int16>.stride) }
        }
        return buffer
    }

    /// Binds callout anchors once per session, and planned points whenever the
    /// loaded plan changes (it can arrive after tracking starts).
    private func ensureBindings(_ geometry: ARFaceGeometry) {
        let points = model?.plannedPoints ?? []
        let ids = Set(points.map(\.id))
        guard muscleBindings.isEmpty || ids != boundPointIds else { return }
        let vertices = geometry.vertices.map { [$0.x, $0.y, $0.z] }
        if muscleBindings.isEmpty {
            for muscle in MuscleCatalog.all {
                if let b = SurfaceBinding.bind(muscle.anchor, to: vertices) { muscleBindings["muscle.\(muscle.id)"] = b }
            }
        }
        if ids != boundPointIds {
            pointBindings = [:]
            for point in points {
                for (i, site) in point.sites.enumerated() {
                    if let b = SurfaceBinding.bind(site, to: vertices) { pointBindings["point.\(point.id.rawValue).\(i)"] = b }
                }
            }
            boundPointIds = ids
        }
    }

    private func project(frame: ARFrame, face: ARFaceAnchor, size: CGSize) -> [String: ScreenPoint] {
        let vertices = face.geometry.vertices.map { [$0.x, $0.y, $0.z] }
        var out: [String: ScreenPoint] = [:]
        for (key, binding) in muscleBindings.merging(pointBindings, uniquingKeysWith: { a, _ in a }) {
            guard let local = binding.position(on: vertices) else { continue }
            let world = face.transform * SIMD4<Float>(local[0], local[1], local[2], 1)
            let p = frame.camera.projectPoint(SIMD3<Float>(world.x, world.y, world.z), orientation: orientation, viewportSize: size)
            // The view is mirrored; overlays are not.
            out[key] = ScreenPoint(x: Double(size.width - p.x), y: Double(p.y))
        }
        return out
    }
}

extension MirrorRenderer: @preconcurrency MTKViewDelegate {
    public func mtkView(_ view: MTKView, drawableSizeWillChange size: CGSize) {
        viewportSize = view.bounds.size
        orientation = view.window?.windowScene?.interfaceOrientation ?? .portrait
    }

    public func draw(in view: MTKView) {
        guard let frame = session.currentFrame else { return }
        inFlight.wait()
        frameIndex = (frameIndex + 1) % Self.maxFramesInFlight
        cameraTextureRefs[frameIndex].removeAll()
        guard let pass = view.currentRenderPassDescriptor,
              let drawable = view.currentDrawable,
              let commands = commandQueue.makeCommandBuffer(),
              let encoder = commands.makeRenderCommandEncoder(descriptor: pass) else {
            inFlight.signal()
            return
        }
        commands.addCompletedHandler(Self.completion(signal: inFlight))
        if viewportSize == .zero {
            viewportSize = view.bounds.size
            orientation = view.window?.windowScene?.interfaceOrientation ?? .portrait
        }

        // Camera background.
        let buffer = frame.capturedImage
        if CVPixelBufferGetPlaneCount(buffer) >= 2,
           let y = cameraTexture(buffer, plane: 0, format: .r8Unorm),
           let cbcr = cameraTexture(buffer, plane: 1, format: .rg8Unorm) {
            let transform = frame.displayTransform(for: orientation, viewportSize: viewportSize).inverted()
            let corners: [(Float, Float, CGPoint)] = [(-1, -1, CGPoint(x: 0, y: 1)), (1, -1, CGPoint(x: 1, y: 1)),
                                                     (-1, 1, CGPoint(x: 0, y: 0)), (1, 1, CGPoint(x: 1, y: 0))]
            var quad = corners.map { x, y, viewUV -> CameraVertex in
                let uv = viewUV.applying(transform)
                return CameraVertex(position: SIMD2(x, y), uv: SIMD2(Float(uv.x), Float(uv.y)))
            }
            encoder.setRenderPipelineState(cameraPipeline)
            encoder.setDepthStencilState(cameraDepthState)
            encoder.setVertexBytes(&quad, length: MemoryLayout<CameraVertex>.stride * 4, index: 0)
            encoder.setFragmentTexture(y, index: 0)
            encoder.setFragmentTexture(cbcr, index: 1)
            encoder.drawPrimitives(type: .triangleStrip, vertexStart: 0, vertexCount: 4)
        }

        // Anatomy layers on the face mesh.
        let face = frame.anchors.compactMap { $0 as? ARFaceAnchor }.first
        if let face, face.isTracked, let model {
            let positionBuffer = updateGeometry(face.geometry)
            ensureBindings(face.geometry)
            var textures: [(any MTLTexture, Float)] = model.texturesForSelectedLayer.compactMap { url in
                texture(for: url).map { ($0, Float(model.opacity[model.selectedLayer] ?? 1)) }
            }
            if model.showUVDiagnostics, let diag = diagnostic() {
                textures.append((diag, 0.8))
            }
            if !textures.isEmpty, let positions = positionBuffer, let uvs = uvBuffer, let indices = indexBuffer {
                let projection = frame.camera.projectionMatrix(for: orientation, viewportSize: viewportSize, zNear: 0.001, zFar: 10)
                let viewMatrix = frame.camera.viewMatrix(for: orientation)
                var uniforms = FaceUniforms(mvp: projection * viewMatrix * face.transform, opacity: 1)
                encoder.setRenderPipelineState(facePipeline)
                encoder.setDepthStencilState(faceDepthState)
                encoder.setVertexBuffer(positions, offset: 0, index: 0)
                encoder.setVertexBuffer(uvs, offset: 0, index: 1)
                for (texture, opacity) in textures {
                    uniforms.opacity = opacity
                    encoder.setVertexBytes(&uniforms, length: MemoryLayout<FaceUniforms>.stride, index: 2)
                    encoder.setFragmentBytes(&uniforms, length: MemoryLayout<FaceUniforms>.stride, index: 0)
                    encoder.setFragmentTexture(texture, index: 0)
                    encoder.drawIndexedPrimitives(type: .triangle, indexCount: indexCount, indexType: .uint16, indexBuffer: indices, indexBufferOffset: 0)
                }
            }
        }
        encoder.endEncoding()
        commands.present(drawable)
        commands.commit()

        // Meters, expression check and overlay positions at 30 Hz.
        if frame.timestamp - lastModelPush >= 1.0 / 30, let model {
            lastModelPush = frame.timestamp
            if let face, face.isTracked {
                var shapes: [String: Float] = [:]
                for (k, v) in face.blendShapes { shapes[k.rawValue] = v.floatValue }
                model.ingest(blendShapes: shapes, timestamp: frame.timestamp)
                model.updateProjections(project(frame: frame, face: face, size: viewportSize))
            } else if model.isTracking {
                model.trackingLost()
            }
        }
    }
}

extension MirrorRenderer {
    /// Built outside the main actor: Metal calls it on its own thread.
    nonisolated static func completion(signal semaphore: DispatchSemaphore) -> @Sendable (any MTLCommandBuffer) -> Void {
        { _ in semaphore.signal() }
    }
}

enum MirrorShaders {
    static let source = """
    #include <metal_stdlib>
    using namespace metal;

    struct CameraVertex { float2 position; float2 uv; };
    struct CameraOut { float4 position [[position]]; float2 uv; };

    vertex CameraOut camera_vertex(uint vid [[vertex_id]], const device CameraVertex *vertices [[buffer(0)]]) {
        CameraOut out;
        out.position = float4(vertices[vid].position, 0.0, 1.0);
        out.uv = vertices[vid].uv;
        return out;
    }

    fragment float4 camera_fragment(CameraOut in [[stage_in]],
                                    texture2d<float, access::sample> textureY [[texture(0)]],
                                    texture2d<float, access::sample> textureCbCr [[texture(1)]]) {
        constexpr sampler s(mip_filter::linear, mag_filter::linear, min_filter::linear);
        const float4x4 ycbcrToRGB = float4x4(float4(+1.0000f, +1.0000f, +1.0000f, +0.0000f),
                                             float4(+0.0000f, -0.3441f, +1.7720f, +0.0000f),
                                             float4(+1.4020f, -0.7141f, +0.0000f, +0.0000f),
                                             float4(-0.7010f, +0.5291f, -0.8860f, +1.0000f));
        float4 ycbcr = float4(textureY.sample(s, in.uv).r, textureCbCr.sample(s, in.uv).rg, 1.0);
        return ycbcrToRGB * ycbcr;
    }

    struct FaceUniforms { float4x4 mvp; float opacity; float3 padding; };
    struct FaceOut { float4 position [[position]]; float2 uv; };

    vertex FaceOut face_vertex(uint vid [[vertex_id]],
                               const device float3 *positions [[buffer(0)]],
                               const device float2 *uvs [[buffer(1)]],
                               constant FaceUniforms &u [[buffer(2)]]) {
        FaceOut out;
        out.position = u.mvp * float4(positions[vid], 1.0);
        out.uv = uvs[vid];
        return out;
    }

    fragment float4 face_fragment(FaceOut in [[stage_in]],
                                  texture2d<float, access::sample> layer [[texture(0)]],
                                  constant FaceUniforms &u [[buffer(0)]]) {
        constexpr sampler s(mip_filter::linear, mag_filter::linear, min_filter::linear, address::clamp_to_edge);
        float4 c = layer.sample(s, in.uv);
        float a = c.a * u.opacity;
        return float4(c.rgb * a, a);
    }
    """
}
#endif
