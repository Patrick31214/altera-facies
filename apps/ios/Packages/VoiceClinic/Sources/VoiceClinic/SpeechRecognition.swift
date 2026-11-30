import Foundation

/// Events from the speech recogniser.
public enum SpeechEvent: Sendable, Equatable {
    /// The best transcription so far (replaces the previous one).
    case transcript(String, isFinal: Bool)
    /// Input level 0…1, for the waveform.
    case level(Float)
    case failed(SpeechFailure)
}

public enum SpeechFailure: Error, Sendable, Equatable {
    case notAuthorized
    case microphoneDenied
    /// pt-BR on-device recognition is not available on this device. Clinical
    /// dictation never falls back to server recognition.
    case onDeviceUnavailable
    case audioUnavailable
    case interrupted
}

/// On-device speech recognition. `SFSpeechRecognizer` implements it on iOS;
/// tests use a scripted double.
@MainActor
public protocol SpeechRecognizing: AnyObject {
    var isAvailable: Bool { get }
    func start(locale: String) async throws -> AsyncStream<SpeechEvent>
    func stop()
}

#if os(iOS)
import Speech
import AVFoundation
import Core

/// pt-BR dictation with `SFSpeechRecognizer`, forced on-device
/// (`requiresOnDeviceRecognition`): audio and text never leave the iPhone for
/// recognition.
@MainActor
public final class OnDeviceSpeechRecognizer: SpeechRecognizing {
    private let engine = AVAudioEngine()
    private var recognizer: SFSpeechRecognizer?
    private var tapInstalled = false
    private var request: SFSpeechAudioBufferRecognitionRequest?
    private var task: SFSpeechRecognitionTask?
    private var continuation: AsyncStream<SpeechEvent>.Continuation?

    public init() {}

    public var isAvailable: Bool {
        guard let r = SFSpeechRecognizer(locale: Locale(identifier: "pt-BR")) else { return false }
        return r.supportsOnDeviceRecognition
    }

    public func start(locale: String) async throws -> AsyncStream<SpeechEvent> {
        stop()
        let speechStatus = await withCheckedContinuation { (c: CheckedContinuation<SFSpeechRecognizerAuthorizationStatus, Never>) in
            SFSpeechRecognizer.requestAuthorization(Self.authorizationHandler(c))
        }
        guard speechStatus == .authorized else { throw SpeechFailure.notAuthorized }
        guard await AVAudioApplication.requestRecordPermission() else { throw SpeechFailure.microphoneDenied }
        guard let recognizer = SFSpeechRecognizer(locale: Locale(identifier: locale == "pt-BR" ? "pt-BR" : locale)),
              recognizer.supportsOnDeviceRecognition, recognizer.isAvailable else {
            throw SpeechFailure.onDeviceUnavailable
        }
        // Kept alive for the whole recognition.
        self.recognizer = recognizer

        let session = AVAudioSession.sharedInstance()
        do {
            try session.setCategory(.playAndRecord, mode: .measurement, options: [.duckOthers, .defaultToSpeaker])
            try session.setActive(true, options: .notifyOthersOnDeactivation)
        } catch {
            throw SpeechFailure.audioUnavailable
        }

        let request = SFSpeechAudioBufferRecognitionRequest()
        request.requiresOnDeviceRecognition = true
        request.shouldReportPartialResults = true
        request.addsPunctuation = true
        request.taskHint = .dictation
        self.request = request

        let (stream, continuation) = AsyncStream<SpeechEvent>.makeStream(bufferingPolicy: .bufferingNewest(32))
        self.continuation = continuation

        let input = engine.inputNode
        let format = input.outputFormat(forBus: 0)
        guard format.sampleRate > 0 else { throw SpeechFailure.audioUnavailable }
        input.installTap(onBus: 0, bufferSize: 1024, format: format, block: Self.tapBlock(request: request, continuation: continuation))
        tapInstalled = true
        engine.prepare()
        do {
            try engine.start()
        } catch {
            input.removeTap(onBus: 0)
            tapInstalled = false
            throw SpeechFailure.audioUnavailable
        }
        task = recognizer.recognitionTask(with: request, resultHandler: Self.resultHandler(continuation: continuation))
        return stream
    }

    public func stop() {
        // iOS may already have stopped the engine (interruption, route change);
        // the tap must still be removed or the next start raises an exception.
        engine.stop()
        if tapInstalled {
            engine.inputNode.removeTap(onBus: 0)
            tapInstalled = false
        }
        request?.endAudio()
        // Let the recogniser deliver the final (punctuated) result, then close.
        let finishingTask = task
        let finishingContinuation = continuation
        task = nil
        request = nil
        continuation = nil
        recognizer = nil
        if finishingTask != nil || finishingContinuation != nil {
            Task { @MainActor in
                try? await Task.sleep(nanoseconds: 1_500_000_000)
                finishingTask?.cancel()
                finishingContinuation?.finish()
            }
        }
        try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
    }

    // Callbacks are built outside the main actor: Speech and AVAudioEngine call
    // them on their own threads.

    private nonisolated static func authorizationHandler(_ c: CheckedContinuation<SFSpeechRecognizerAuthorizationStatus, Never>)
        -> @Sendable (SFSpeechRecognizerAuthorizationStatus) -> Void {
        { status in c.resume(returning: status) }
    }

    private nonisolated static func tapBlock(request: SFSpeechAudioBufferRecognitionRequest,
                                             continuation: AsyncStream<SpeechEvent>.Continuation) -> AVAudioNodeTapBlock {
        nonisolated(unsafe) let request = request
        return { buffer, _ in
            request.append(buffer)
            guard let data = buffer.floatChannelData?[0] else { return }
            let n = Int(buffer.frameLength)
            guard n > 0 else { return }
            var sum: Float = 0
            for i in 0..<n { sum += data[i] * data[i] }
            let rms = (sum / Float(n)).squareRoot()
            // −50 dB … 0 dB mapped to 0…1.
            let db = 20 * log10(max(rms, 1e-6))
            continuation.yield(.level(max(0, min(1, (db + 50) / 50))))
        }
    }

    private nonisolated static func resultHandler(continuation: AsyncStream<SpeechEvent>.Continuation)
        -> @Sendable (SFSpeechRecognitionResult?, (any Error)?) -> Void {
        { result, error in
            if let result {
                continuation.yield(.transcript(result.bestTranscription.formattedString, isFinal: result.isFinal))
                if result.isFinal { continuation.finish() }
            } else if error != nil {
                continuation.yield(.failed(.interrupted))
                continuation.finish()
            }
        }
    }
}
#endif
