import { createFaceFrame, type FaceFrame } from './faceFrame';
import { PerformanceGovernor, reducedSize, type PerformanceLevel } from './governor';
import { loadFaceTracker, type Delegate, type FaceTracker } from './landmarker';
import {
  classifyCameraError,
  currentPlatform,
  openFrontCamera,
  stopStream,
  type CameraErrorKind,
  type CameraPurpose,
  type PlatformInfo,
} from './stream';

/** Calls `cb` once per new camera frame (requestVideoFrameCallback, or rAF polling where it is missing). */
export function startVideoFrameLoop(video: HTMLVideoElement, cb: (nowMs: number) => void): () => void {
  let stopped = false;
  if (typeof video.requestVideoFrameCallback === 'function') {
    let handle = 0;
    const tick = (now: number) => {
      if (stopped) return;
      cb(now);
      handle = video.requestVideoFrameCallback(tick);
    };
    handle = video.requestVideoFrameCallback(tick);
    return () => {
      stopped = true;
      video.cancelVideoFrameCallback(handle);
    };
  }
  let handle = 0;
  let lastTime = -1;
  const poll = (now: number) => {
    if (stopped) return;
    if (video.readyState >= 2 && video.currentTime !== lastTime) {
      lastTime = video.currentTime;
      cb(now);
    }
    handle = requestAnimationFrame(poll);
  };
  handle = requestAnimationFrame(poll);
  return () => {
    stopped = true;
    cancelAnimationFrame(handle);
  };
}

export type SessionPhase = 'idle' | 'starting' | 'running' | 'paused' | 'error';

export interface SessionState {
  readonly phase: SessionPhase;
  /** The landmarker is still downloading or compiling (a real wait, shown with a spinner). */
  readonly trackerLoading: boolean;
  readonly trackerFailed: boolean;
  readonly error: CameraErrorKind | null;
  readonly delegate: Delegate | null;
  readonly level: PerformanceLevel;
  readonly videoWidth: number;
  readonly videoHeight: number;
}

export interface FaceTrackingSessionOptions {
  readonly purpose: CameraPurpose;
  /** Called on every camera frame, right after detection (`detected` is false when this frame was skipped). */
  readonly onFrame: (frame: FaceFrame, detected: boolean, nowMs: number) => void;
  /** Low-frequency state changes (phase, errors, levels). */
  readonly onState: (state: SessionState) => void;
}

const INITIAL: SessionState = {
  phase: 'idle',
  trackerLoading: false,
  trackerFailed: false,
  error: null,
  delegate: null,
  level: 0,
  videoWidth: 0,
  videoHeight: 0,
};

/**
 * The shared camera + landmark pipeline: front camera stream into a (hidden or visible) video element, face
 * detection at video rate, adaptive detection resolution, and strict lifecycle hygiene — the camera is released
 * when the page is hidden and when the session is disposed, and the landmarker is closed.
 */
export class FaceTrackingSession {
  readonly frame: FaceFrame = createFaceFrame();
  readonly governor = new PerformanceGovernor();
  private state: SessionState = INITIAL;
  private video: HTMLVideoElement | null = null;
  private stream: MediaStream | null = null;
  private tracker: FaceTracker | null = null;
  private trackerPromise: Promise<void> | null = null;
  private stopLoop: (() => void) | null = null;
  private wantRunning = false;
  private disposed = false;
  private abort = new AbortController();
  private reducedCanvas: HTMLCanvasElement | null = null;
  private reducedCtx: CanvasRenderingContext2D | null = null;
  private platform: PlatformInfo | null = null;
  private listening = false;
  private cpuRetried = false;
  private openSeq = 0;

  /** Side-effect free (safe during server rendering); `attach` wires the page. */
  constructor(private readonly options: FaceTrackingSessionOptions) {}

  get current(): SessionState {
    return this.state;
  }

  get platformInfo(): PlatformInfo {
    this.platform ??= currentPlatform();
    return this.platform;
  }

  get mediaStream(): MediaStream | null {
    return this.stream;
  }

  private set(patch: Partial<SessionState>): void {
    this.state = { ...this.state, ...patch };
    this.options.onState(this.state);
  }

  attach(video: HTMLVideoElement): void {
    this.video = video;
    if (!this.listening) {
      this.listening = true;
      document.addEventListener('visibilitychange', this.onVisibility);
      window.addEventListener('pagehide', this.onPageHide);
    }
    video.muted = true;
    video.playsInline = true;
    video.setAttribute('playsinline', '');
    video.disablePictureInPicture = true;
  }

  /** Opens the camera (asks permission the first time) and starts tracking. Starts nothing that costs money. */
  async start(): Promise<void> {
    if (this.disposed) return;
    this.wantRunning = true;
    this.ensureTracker();
    await this.openCamera();
  }

  /** Releases the camera; keeps the landmarker for a quick restart. */
  stop(): void {
    this.wantRunning = false;
    this.closeCamera('idle');
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.wantRunning = false;
    this.abort.abort();
    this.closeCamera('idle');
    this.tracker?.close();
    this.tracker = null;
    if (this.listening) {
      this.listening = false;
      document.removeEventListener('visibilitychange', this.onVisibility);
      window.removeEventListener('pagehide', this.onPageHide);
    }
  }

  private ensureTracker(): void {
    if (this.tracker || this.trackerPromise) return;
    this.set({ trackerLoading: true, trackerFailed: false });
    this.trackerPromise = loadFaceTracker('VIDEO', { signal: this.abort.signal, preferGpu: !this.cpuRetried })
      .then((tracker) => {
        if (this.disposed) {
          tracker.close();
          return;
        }
        this.tracker = tracker;
        this.set({ trackerLoading: false, delegate: tracker.delegate });
      })
      .catch((error: unknown) => {
        if (this.disposed) return;
        console.error('face tracker failed to load', error);
        this.set({ trackerLoading: false, trackerFailed: true });
      })
      .finally(() => {
        this.trackerPromise = null;
      });
  }

  /** Retries loading the landmarker after a failure (network, integrity). */
  retryTracker(): void {
    if (this.state.trackerFailed) this.ensureTracker();
  }

  private async openCamera(): Promise<void> {
    const video = this.video;
    if (!video || this.stream) return;
    const seq = ++this.openSeq;
    this.set({ phase: 'starting', error: null });
    let stream: MediaStream;
    try {
      stream = await openFrontCamera(this.options.purpose, this.platformInfo);
    } catch (error) {
      if (seq !== this.openSeq || this.disposed) return;
      this.set({ phase: 'error', error: classifyCameraError(error) });
      return;
    }
    if (seq !== this.openSeq || this.disposed || !this.wantRunning || document.visibilityState === 'hidden') {
      stopStream(stream);
      return;
    }
    this.stream = stream;
    // A camera unplugged or taken by another app ends the track.
    stream.getVideoTracks()[0]?.addEventListener('ended', this.onTrackEnded);
    video.srcObject = stream;
    try {
      await video.play();
    } catch (error) {
      if (seq !== this.openSeq || this.disposed) return;
      this.closeCamera('error');
      this.set({ error: classifyCameraError(error) });
      return;
    }
    if (seq !== this.openSeq || this.disposed) return;
    this.set({ phase: 'running', videoWidth: video.videoWidth, videoHeight: video.videoHeight });
    this.stopLoop = startVideoFrameLoop(video, this.onVideoFrame);
  }

  private closeCamera(phase: SessionPhase): void {
    this.openSeq++;
    this.stopLoop?.();
    this.stopLoop = null;
    if (this.stream) {
      this.stream.getVideoTracks()[0]?.removeEventListener('ended', this.onTrackEnded);
      stopStream(this.stream);
      this.stream = null;
    }
    if (this.video) this.video.srcObject = null;
    this.frame.hasFace = false;
    if (this.state.phase !== 'error' || phase !== 'idle') this.set({ phase });
  }

  private readonly onTrackEnded = () => {
    this.closeCamera('error');
    this.set({ error: 'interrupted' });
  };

  private readonly onVisibility = () => {
    if (document.visibilityState === 'hidden') {
      if (this.stream) this.closeCamera('paused');
    } else if (this.wantRunning && !this.stream && this.state.phase === 'paused') {
      void this.openCamera();
    }
  };

  private readonly onPageHide = () => {
    if (this.stream) this.closeCamera('paused');
  };

  private detectionSource(video: HTMLVideoElement): TexImageSource {
    if (!this.governor.downscale) return video;
    const [w, h] = reducedSize(video.videoWidth, video.videoHeight);
    if (!this.reducedCanvas) {
      this.reducedCanvas = document.createElement('canvas');
      this.reducedCtx = this.reducedCanvas.getContext('2d', { alpha: false, desynchronized: true });
    }
    const canvas = this.reducedCanvas;
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
    this.reducedCtx?.drawImage(video, 0, 0, w, h);
    return canvas;
  }

  private readonly onVideoFrame = (nowMs: number) => {
    const video = this.video;
    if (!video) return;
    const w = video.videoWidth;
    const h = video.videoHeight;
    if (w !== this.state.videoWidth || h !== this.state.videoHeight)
      this.set({ videoWidth: w, videoHeight: h });
    const tracker = this.tracker;
    let detected = false;
    if (tracker && w > 0 && h > 0 && this.governor.shouldDetect()) {
      const t0 = performance.now();
      try {
        tracker.detect(this.detectionSource(video), nowMs, this.frame, w, h);
        detected = true;
      } catch (error) {
        console.error('face detection failed', error);
        this.frame.hasFace = false;
        this.recoverTracker(tracker);
      }
      if (detected && this.governor.record(performance.now() - t0, nowMs))
        this.set({ level: this.governor.level });
    }
    this.options.onFrame(this.frame, detected, nowMs);
  };

  /** A failing GPU delegate (e.g. a lost WebGL context) falls back to a fresh landmarker, once. */
  private recoverTracker(failed: FaceTracker): void {
    if (this.tracker !== failed) return;
    failed.close();
    this.tracker = null;
    if (this.cpuRetried) {
      this.set({ trackerFailed: true });
      return;
    }
    this.cpuRetried = true;
    this.ensureTracker();
  }
}
