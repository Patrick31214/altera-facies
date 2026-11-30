/**
 * Recording the explanation video ("Gravar explicação"): the composed mirror canvas (camera, anatomy, callouts and
 * the burnt-in "projeção estimada · educacional" label) plus the professional's voice when the microphone is
 * allowed. MP4/H.264 on Safari (what iOS plays and shares natively), WebM/VP9 elsewhere, each with fallbacks.
 */
export const MAX_RECORDING_MS = 2 * 60 * 1000;

const MP4 = ['video/mp4;codecs=avc1.42E01E,mp4a.40.2', 'video/mp4;codecs=avc1', 'video/mp4'];
const MP4_VIDEO_ONLY = ['video/mp4;codecs=avc1.42E01E', 'video/mp4;codecs=avc1', 'video/mp4'];
const WEBM = ['video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm'];
const WEBM_VIDEO_ONLY = ['video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm'];

/** WebKit (Safari, every iOS browser) records MP4 best. */
export function prefersMp4(userAgent: string): boolean {
  if (/iPhone|iPad|iPod/.test(userAgent)) return true;
  return /Safari\//.test(userAgent) && !/Chrome\/|Chromium\/|Edg\/|OPR\/|Android/.test(userAgent);
}

/** The first supported container/codec for this browser, or null when MediaRecorder cannot record at all. */
export function pickRecorderMimeType(
  isTypeSupported: (type: string) => boolean,
  options: { preferMp4: boolean; withAudio: boolean },
): string | null {
  const mp4 = options.withAudio ? MP4 : MP4_VIDEO_ONLY;
  const webm = options.withAudio ? WEBM : WEBM_VIDEO_ONLY;
  const candidates = options.preferMp4 ? [...mp4, ...webm] : [...webm, ...mp4];
  return candidates.find((t) => isTypeSupported(t)) ?? null;
}

export interface RecordedVideo {
  readonly blob: Blob;
  readonly meta: {
    readonly durationMs: number;
    readonly mimeType: string;
    readonly width: number;
    readonly height: number;
  };
}

export type RecorderStopReason = 'user' | 'limit' | 'hidden';

/**
 * One recording session. Starts on an explicit action only (it never starts by itself), stops by the user, at the
 * two-minute limit, or when the page is hidden; the microphone track is released when it ends.
 */
export class ExplanationRecorder {
  private recorder: MediaRecorder | null = null;
  private chunks: Blob[] = [];
  private startedAt = 0;
  private limitTimer: ReturnType<typeof setTimeout> | null = null;
  private audio: MediaStream | null = null;
  private captured: MediaStream | null = null;
  private finished: Promise<RecordedVideo> | null = null;
  private resolveFinished: ((v: RecordedVideo) => void) | null = null;
  private rejectFinished: ((e: unknown) => void) | null = null;
  stopReason: RecorderStopReason = 'user';

  constructor(
    private readonly canvas: HTMLCanvasElement,
    private readonly onAutoStop: (video: Promise<RecordedVideo>, reason: RecorderStopReason) => void,
  ) {}

  get recording(): boolean {
    return this.recorder?.state === 'recording';
  }

  get elapsedMs(): number {
    return this.recording ? performance.now() - this.startedAt : 0;
  }

  /** Whether this browser can record at all (MediaRecorder and canvas capture). */
  static supported(): boolean {
    return (
      typeof MediaRecorder !== 'undefined' && typeof HTMLCanvasElement.prototype.captureStream === 'function'
    );
  }

  /** @returns whether the voice is being recorded (false when the microphone is unavailable or refused). */
  async start(): Promise<{ withAudio: boolean }> {
    if (this.recorder) throw new Error('already recording');
    try {
      this.audio = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
        video: false,
      });
    } catch {
      this.audio = null;
    }
    const withAudio = this.audio !== null;
    const mimeType = pickRecorderMimeType((t) => MediaRecorder.isTypeSupported(t), {
      preferMp4: prefersMp4(navigator.userAgent),
      withAudio,
    });
    if (!mimeType) {
      this.releaseAudio();
      throw new Error('no supported recording format');
    }
    const video = this.canvas.captureStream(30);
    this.captured = video;
    const stream = new MediaStream([...video.getVideoTracks(), ...(this.audio?.getAudioTracks() ?? [])]);
    const recorder = new MediaRecorder(stream, {
      mimeType,
      videoBitsPerSecond: 4_000_000,
      audioBitsPerSecond: withAudio ? 96_000 : undefined,
    });
    this.chunks = [];
    this.finished = new Promise<RecordedVideo>((resolve, reject) => {
      this.resolveFinished = resolve;
      this.rejectFinished = reject;
    });
    recorder.ondataavailable = (e) => {
      if (e.data.size > 0) this.chunks.push(e.data);
    };
    recorder.onerror = () => {
      this.cleanup();
      this.rejectFinished?.(new Error('recording failed'));
    };
    recorder.onstop = () => {
      const durationMs = Math.min(MAX_RECORDING_MS, Math.round(performance.now() - this.startedAt));
      const type = recorder.mimeType || mimeType;
      const blob = new Blob(this.chunks, { type: type.split(';')[0] });
      this.cleanup();
      this.resolveFinished?.({
        blob,
        meta: { durationMs, mimeType: type, width: this.canvas.width, height: this.canvas.height },
      });
    };
    this.recorder = recorder;
    this.stopReason = 'user';
    recorder.start(1000);
    this.startedAt = performance.now();
    this.limitTimer = setTimeout(() => this.autoStop('limit'), MAX_RECORDING_MS);
    return { withAudio };
  }

  /** Ends the recording; resolves with the finished video. */
  stop(): Promise<RecordedVideo> {
    const finished = this.finished;
    if (!this.recorder || !finished) return Promise.reject(new Error('not recording'));
    if (this.recorder.state !== 'inactive') this.recorder.stop();
    return finished;
  }

  autoStop(reason: RecorderStopReason): void {
    if (!this.recorder || this.recorder.state === 'inactive') return;
    this.stopReason = reason;
    this.onAutoStop(this.stop(), reason);
  }

  /** Abandons the recording (no video is produced). */
  discard(): void {
    if (this.recorder && this.recorder.state !== 'inactive') {
      this.recorder.onstop = null;
      this.recorder.stop();
    }
    this.cleanup();
  }

  private releaseAudio(): void {
    this.audio?.getTracks().forEach((t) => t.stop());
    this.audio = null;
  }

  private cleanup(): void {
    if (this.limitTimer) clearTimeout(this.limitTimer);
    this.limitTimer = null;
    this.captured?.getTracks().forEach((t) => t.stop());
    this.captured = null;
    this.releaseAudio();
    this.recorder = null;
    this.chunks = [];
  }
}
