#if os(iOS)
import Foundation
import ReplayKit
import AVFoundation
import Core

/// Records the mirror screen (camera, anatomy overlay, labels and the
/// "projeção estimada · educacional" badge) with the professional's voice.
/// The file stays on the device until the professional sends it.
@MainActor
public final class ReplayKitExplanationRecorder: ExplanationRecording {
    public enum Failure: Error { case unavailable, writerFailed }

    struct State {
        var writer: AVAssetWriter?
        var videoInput: AVAssetWriterInput?
        var audioInput: AVAssetWriterInput?
        var sessionStarted = false
        var url: URL?
    }

    private nonisolated let state = LockIsolated(State())
    private let directory: URL

    public init(directory: URL) {
        self.directory = directory
    }

    public func start() async throws {
        let recorder = RPScreenRecorder.shared()
        guard recorder.isAvailable else { throw Failure.unavailable }
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        let url = directory.appendingPathComponent("explanation-\(UUID().uuidString.lowercased()).mp4")
        let writer = try AVAssetWriter(outputURL: url, fileType: .mp4)
        let audio = AVAssetWriterInput(mediaType: .audio, outputSettings: [
            AVFormatIDKey: kAudioFormatMPEG4AAC, AVNumberOfChannelsKey: 1, AVSampleRateKey: 44_100, AVEncoderBitRateKey: 96_000,
        ])
        audio.expectsMediaDataInRealTime = true
        if writer.canAdd(audio) { writer.add(audio) }
        state.set(State(writer: writer, videoInput: nil, audioInput: audio, sessionStarted: false, url: url))
        recorder.isMicrophoneEnabled = true
        try await recorder.startCapture(handler: Self.makeHandler(state: state))
    }

    /// Built outside the main actor: ReplayKit calls it on its own queue.
    private nonisolated static func makeHandler(state: LockIsolated<State>) -> @Sendable (CMSampleBuffer, RPSampleBufferType, (any Error)?) -> Void {
        { buffer, type, error in
            guard error == nil else { return }
            append(buffer, type: type, state: state)
        }
    }

    private nonisolated static func append(_ buffer: CMSampleBuffer, type: RPSampleBufferType, state: LockIsolated<State>) {
        state.withLock { s in
            guard let writer = s.writer, CMSampleBufferDataIsReady(buffer) else { return }
            if type == .video, s.videoInput == nil, let image = CMSampleBufferGetImageBuffer(buffer) {
                // The video input is created from the first frame's real size.
                let input = AVAssetWriterInput(mediaType: .video, outputSettings: [
                    AVVideoCodecKey: AVVideoCodecType.h264,
                    AVVideoWidthKey: CVPixelBufferGetWidth(image),
                    AVVideoHeightKey: CVPixelBufferGetHeight(image),
                    AVVideoCompressionPropertiesKey: [AVVideoAverageBitRateKey: 6_000_000, AVVideoExpectedSourceFrameRateKey: 60],
                ])
                input.expectsMediaDataInRealTime = true
                guard writer.canAdd(input) else { return }
                writer.add(input)
                s.videoInput = input
                writer.startWriting()
                writer.startSession(atSourceTime: CMSampleBufferGetPresentationTimeStamp(buffer))
                s.sessionStarted = true
            }
            guard s.sessionStarted, writer.status == .writing else { return }
            switch type {
            case .video:
                if let input = s.videoInput, input.isReadyForMoreMediaData { input.append(buffer) }
            case .audioMic:
                if let input = s.audioInput, input.isReadyForMoreMediaData { input.append(buffer) }
            default:
                break
            }
        }
    }

    public func stop() async throws -> URL {
        try await RPScreenRecorder.shared().stopCapture()
        // Inputs are finished under the lock so a late ReplayKit buffer can
        // never be appended to a finished input.
        let (writer, url) = state.withLock { s -> (AVAssetWriter?, URL?) in
            let result = (s.writer, s.url)
            if s.writer?.status == .writing {
                s.videoInput?.markAsFinished()
                s.audioInput?.markAsFinished()
            }
            s.sessionStarted = false
            s.videoInput = nil
            s.audioInput = nil
            return result
        }
        guard let writer, let url, writer.status == .writing else {
            discard()
            throw Failure.writerFailed
        }
        await writer.finishWriting()
        state.set(State())
        guard writer.status == .completed else {
            try? FileManager.default.removeItem(at: url)
            throw Failure.writerFailed
        }
        return url
    }

    public func discard() {
        Task { try? await RPScreenRecorder.shared().stopCapture() }
        let url = state.withLock { s -> URL? in
            s.writer?.cancelWriting()
            defer { s = State() }
            return s.url
        }
        if let url { try? FileManager.default.removeItem(at: url) }
    }
}
#endif
