import XCTest
@testable import FaceScan
import Core

final class GeometryTests: XCTestCase {
    /// Rotating the image, intrinsics and camera transform together must keep
    /// projections consistent: the engine can reproject any vertex.
    func testUprightRotationKeepsProjectionsConsistent() {
        let (w, h) = (1920, 1440)
        let k = Intrinsics(fx: 1500, fy: 1510, cx: 955, cy: 725)
        var camera = Matrix4.identity
        camera[0, 3] = 0.01; camera[1, 3] = -0.02; camera[2, 3] = 0.05
        let points: [[Float]] = [[0.02, 0.03, -0.3], [-0.05, 0.01, -0.33], [0.0, -0.04, -0.31]]
        for rotation in UprightRotation.allCases {
            let k2 = rotation.rotate(k, width: w, height: h)
            let cam2 = rotation.rotate(cameraTransform: camera)
            for p in points {
                guard let (u, v) = k.project(camera.rigidInverse.transform(p)),
                      let (u2, v2) = k2.project(cam2.rigidInverse.transform(p)) else { return XCTFail("behind camera") }
                let (eu, ev) = rotation.map(u: u, v: v, width: w, height: h)
                XCTAssertEqual(u2, eu, accuracy: 0.01, "\(rotation)")
                XCTAssertEqual(v2, ev, accuracy: 0.01, "\(rotation)")
            }
            let (rw, rh) = rotation.rotatedSize(width: w, height: h)
            XCTAssertEqual(rw * rh, w * h)
        }
    }

    func testRasterRotationMatchesPixelMapping() {
        // 3×2 raster: values are their own indices.
        let values = Array(0..<6)
        XCTAssertEqual(UprightRotation.clockwise.rotate(values, width: 3, height: 2), [3, 0, 4, 1, 5, 2])
        XCTAssertEqual(UprightRotation.counterClockwise.rotate(values, width: 3, height: 2), [2, 5, 1, 4, 0, 3])
        XCTAssertEqual(UprightRotation.halfTurn.rotate(values, width: 3, height: 2), [5, 4, 3, 2, 1, 0])
    }

    func testFacePoseFromTransforms() {
        // Face 32 cm in front of the camera, turned 30° so its nose points to camera +X.
        let a: Float = 30 * .pi / 180
        var face = Matrix4(columnMajor: [cos(a), 0, -sin(a), 0, 0, 1, 0, 0, sin(a), 0, cos(a), 0, 0, 0, -0.32, 1])
        let pose = FacePose.from(faceTransform: face, cameraTransform: .identity)
        XCTAssertEqual(pose.yawDeg, 30, accuracy: 0.01)
        XCTAssertEqual(pose.pitchDeg, 0, accuracy: 0.01)
        XCTAssertEqual(pose.distance, 0.32, accuracy: 0.0001)
        face[2, 3] = -0.5
        XCTAssertEqual(FacePose.from(faceTransform: face, cameraTransform: .identity).distance, 0.5, accuracy: 0.0001)
    }

    func testIntrinsicsScalingAndEXIF() {
        let k = Intrinsics(fx: 1590, fy: 1590, cx: 720, cy: 960).scaled(from: (1440, 1920), to: (480, 640))
        XCTAssertEqual(k.fx, 530, accuracy: 0.001)
        XCTAssertEqual(k.cy, 320, accuracy: 0.001)
        let exif = Intrinsics.fromEXIF(focalLength35mm: 26, width: 3024, height: 4032)!
        XCTAssertEqual(exif.fx, 26 * 5040 / 43.2666, accuracy: 1)
        XCTAssertNil(Intrinsics.fromEXIF(focalLength35mm: 0, width: 1, height: 1))
    }
}

final class GuidanceTests: XCTestCase {
    func sample(_ t: Double, yaw: Float, pitch: Float = 0, distance: Float = 0.32, light: Float? = 1000, blend: Float = 0.02, blink: Float = 0, tracked: Bool = true) -> FaceTrackingSample {
        var shapes = Dictionary(uniqueKeysWithValues: ScanPackageFormat.blendShapeNames.map { ($0, blend) })
        shapes["eyeBlinkLeft"] = blink
        shapes["eyeBlinkRight"] = blink
        return FaceTrackingSample(timestamp: t, isTracked: tracked, pose: FacePose(yawDeg: yaw, pitchDeg: pitch, rollDeg: 0, distance: distance),
                                  ambientIntensity: light, blendShapes: shapes)
    }

    func testChecksAndMessages() {
        var e = ScanGuidanceEngine(plan: .trueDepth)
        XCTAssertEqual(e.update(sample(0, yaw: 0, tracked: false)).message, .findFace)
        XCTAssertEqual(e.update(sample(1, yaw: 0, distance: 0.22)).message, .moveBack)
        XCTAssertEqual(e.update(sample(2, yaw: 0, distance: 0.45)).message, .moveCloser)
        let dim = e.update(sample(3, yaw: 0, light: 300))
        XCTAssertEqual(dim.message, .moreLight)
        XCTAssertEqual(dim.lightCheck, .attention)
        XCTAssertEqual(e.update(sample(4, yaw: 0, blend: 0.5)).message, .neutralExpression)
        XCTAssertEqual(e.update(sample(5, yaw: 0, blink: 0.9)).message, .openEyes)
        let ok = e.update(sample(6, yaw: 0))
        XCTAssertEqual(ok.distanceCentimetres, 32)
        XCTAssertEqual(ok.distanceCheck, .passed)
        XCTAssertEqual(ok.expressionCheck, .passed)
        XCTAssertEqual(ok.message, .hold)
        XCTAssertEqual(ok.captureTarget?.yawDeg, 0)
    }

    func testDistanceOutsideIdealButAcceptableStillCaptures() {
        var e = ScanGuidanceEngine(plan: .trueDepth)
        let g = e.update(sample(0, yaw: 0, distance: 0.37))
        XCTAssertEqual(g.distanceCheck, .attention)
        XCTAssertNotNil(g.captureTarget)
    }

    func testFastTurningIsRejected() {
        var e = ScanGuidanceEngine(plan: .trueDepth)
        _ = e.update(sample(0, yaw: -20))
        _ = e.update(sample(0.05, yaw: -15))
        let g = e.update(sample(0.1, yaw: -7.6))
        XCTAssertEqual(g.message, .slowDown)
        XCTAssertNil(g.captureTarget)
    }

    func testFullSweepCompletesThePlan() {
        var e = ScanGuidanceEngine(plan: .trueDepth)
        var t = 0.0
        var captured: [String] = []
        func step(yaw: Float, pitch: Float) {
            t += 0.1
            let g = e.update(sample(t, yaw: yaw, pitch: pitch))
            if let target = g.captureTarget {
                e.markCaptured(target)
                captured.append(target.id)
            }
        }
        // Slow sweep left → right, then chin up/down at three yaws.
        for yaw in stride(from: Float(-46), through: 46, by: 1) { step(yaw: yaw, pitch: 0) }
        for yaw: Float in [20, 0, -20] {
            for pitch in stride(from: Float(0), through: 16, by: 1) { step(yaw: yaw, pitch: pitch) }
            for pitch in stride(from: Float(16), through: -16, by: -1) { step(yaw: yaw, pitch: pitch) }
            for pitch in stride(from: Float(-16), through: 0, by: 1) { step(yaw: yaw, pitch: pitch) }
        }
        XCTAssertTrue(e.isComplete, "captured \(captured.count)/\(e.plan.targets.count)")
        XCTAssertEqual(Set(captured).count, captured.count, "each target once")
        XCTAssertEqual(e.update(sample(t + 1, yaw: 0)).message, .done)
        XCTAssertEqual(e.progress, 1)
    }

    func testSteeringDirections() {
        var e = ScanGuidanceEngine(plan: .standardPhotos)
        let g0 = e.update(sample(0, yaw: 0))
        e.markCaptured(g0.captureTarget!)
        // Next nearest target from 10°: right45 (+45) → the subject turns to their own left.
        XCTAssertEqual(e.update(sample(1, yaw: 10)).message, .turnLeft)
        XCTAssertEqual(e.update(sample(2, yaw: -10)).message, .turnRight)
    }

    func testWithoutBlendShapesExpressionIsUnavailable() {
        var e = ScanGuidanceEngine(plan: .standardPhotos)
        let s = FaceTrackingSample(timestamp: 0, isTracked: true, pose: FacePose(yawDeg: 0, pitchDeg: 0, rollDeg: 0, distance: 0.33), ambientIntensity: nil, blendShapes: nil)
        let g = e.update(s)
        XCTAssertEqual(g.expressionCheck, .unavailable)
        XCTAssertEqual(g.lightCheck, .unavailable)
        XCTAssertEqual(g.captureTarget?.photo, .front)
    }

    func testExpressionCheckIgnoresGaze() {
        var shapes = Dictionary(uniqueKeysWithValues: ScanPackageFormat.blendShapeNames.map { ($0, Float(0)) })
        shapes["eyeLookOutLeft"] = 0.9
        XCTAssertTrue(ExpressionCheck.isNeutral(shapes))
        shapes["browDownLeft"] = 0.4
        XCTAssertFalse(ExpressionCheck.isNeutral(shapes))
        XCTAssertEqual(ExpressionCheck.maxCoefficient(shapes), 0.4)
    }
}

final class QualityTests: XCTestCase {
    func testSharpnessAndExposure() {
        let (w, h) = (64, 64)
        let flat = [UInt8](repeating: 128, count: w * h)
        let checker = (0..<(w * h)).map { i -> UInt8 in ((i % w) / 4 + (i / w) / 4) % 2 == 0 ? 30 : 220 }
        let q1 = FrameQuality.measure(luma: flat, width: w, height: h, depthCoverage: 0.9)
        let q2 = FrameQuality.measure(luma: checker, width: w, height: h, depthCoverage: 0.9)
        XCTAssertEqual(q1.sharpness, 0, accuracy: 0.001)
        XCTAssertGreaterThan(q2.sharpness, 1000)
        XCTAssertEqual(q1.exposure, 128.0 / 255, accuracy: 0.001)
        XCTAssertFalse(q1.passes())
        XCTAssertTrue(q2.passes())
    }

    func testDepthCoverage() {
        let d = DepthMap(width: 4, height: 2, values: [0.3, .nan, 0.31, 0, 0.3, 0.3, .infinity, 0.32])
        XCTAssertEqual(d.coverage(), 5.0 / 8, accuracy: 0.0001)
        XCTAssertEqual(d.coverage(in: NormalizedRect(x: 0, y: 0, width: 0.5, height: 1)), 3.0 / 4, accuracy: 0.0001)
    }

    func testReport() {
        let good = (0..<19).map { Fixtures.trueDepthFrame($0, yaw: -45 + Float($0) * 5) }
        let report = ScanQualityReport.evaluate(frames: good, mode: .truedepth)
        XCTAssertTrue(report.canExport, "\(report.issues)")
        XCTAssertEqual(report.expressionCheck?.neutral, true)

        let narrow = (0..<15).map { Fixtures.trueDepthFrame($0, yaw: Float($0)) }
        XCTAssertFalse(ScanQualityReport.evaluate(frames: narrow, mode: .truedepth).canExport)

        let smiling = (0..<19).map { Fixtures.trueDepthFrame($0, yaw: -45 + Float($0) * 5, blend: 0.6) }
        let r = ScanQualityReport.evaluate(frames: smiling, mode: .truedepth)
        XCTAssertFalse(r.canExport)
        XCTAssertEqual(r.expressionCheck?.neutral, false)

        var blurry = good
        blurry[3].quality = FrameQuality(sharpness: 5, exposure: 0.5, depthCoverage: 0.9)
        let rb = ScanQualityReport.evaluate(frames: blurry, mode: .truedepth)
        XCTAssertTrue(rb.canExport, "blur is a warning")
        XCTAssertTrue(rb.issues.contains(.blurryFrames(1)))
    }
}

final class ScanCatalogTests: XCTestCase {
    func testEveryGuidanceMessageAndPackageHasText() throws {
        let pt = try MessageCatalog.messages(for: "pt-BR")
        let messages: [ScanGuidance.Message] = [.findFace, .moveCloser, .moveBack, .moreLight, .neutralExpression, .openEyes, .slowDown,
                                                .turnLeft, .turnRight, .chinUp, .chinDown, .lookAhead, .hold, .done]
        for m in messages { XCTAssertNotNil(pt[m.rawValue], m.rawValue) }
        for mode in ScanMode.allCases { XCTAssertNotNil(pt["scan.package.\(mode.rawValue)"]) }
    }
}
