import type { FaceFrame } from '../camera/faceFrame';
import { eyesOpen, isNeutral, maxExpressionCoefficient } from '../camera/expression';
import { distanceFromIrisCm, framing, type GuideOval } from '../camera/geometry';
import { SharpnessTracker } from '../camera/imageMetrics';
import { canonicalFaceMesh } from '../camera/mesh/canonicalFace';
import { poseFromMatrix, type HeadPose } from '../camera/pose';
import { FaceQualitySampler, type FaceQuality } from '../camera/quality';
import { FaceTrackingSession, type SessionState } from '../camera/session';
import {
  expressionById,
  groupActivations,
  isExpressionPerformed,
  rawActivationsInto,
  MUSCLE_COUNT,
} from '../ar-mirror/muscles';
import { coverCrop, toViewInto, type CoverCrop } from '../ar-mirror/viewMapping';
import { evaluate, type Evaluation, type Measurements } from './checks';
import { ARMED, DISARMED, HOLD_MS, manualShot, stepGate, type GatePhase, type GateState } from './gate';
import { stillFromVideo, type CapturedPhoto, type DeviceChecks } from './photo';
import type { ViewSpec } from './views';

/** The on-screen guide oval, relative to the preview box (the CSS draws the same ellipse). */
export const OVAL = { rx: 0.38, ry: 0.43 } as const;

export interface CaptureSnapshot {
  readonly session: SessionState;
  readonly tracking: boolean;
  readonly evaluation: Evaluation | null;
  readonly distanceCm: number | null;
  readonly gate: GatePhase;
  readonly capturing: boolean;
}

export interface CaptureEngineOptions {
  readonly onPhoto: (photo: CapturedPhoto) => void;
  readonly onCaptureError: () => void;
}

const IDLE_SESSION: SessionState = {
  phase: 'idle',
  trackerLoading: false,
  trackerFailed: false,
  error: null,
  delegate: null,
  level: 0,
  videoWidth: 0,
  videoHeight: 0,
};

const SNAPSHOT_INTERVAL_MS = 100;
const QUALITY_INTERVAL_MS = 100;

/** Device checks of a photo from the measurements of the frame it was taken on. */
export function deviceChecksFrom(input: {
  source: 'camera' | 'file';
  measurements: Measurements | null;
  evaluation: Evaluation | null;
  quality: FaceQuality | null;
  pose: HeadPose | null;
  maxExpression: number | null;
  manualOverride: boolean;
  delegate: DeviceChecks['delegate'];
}): DeviceChecks {
  const { measurements: m, evaluation: e } = input;
  const expression = e?.checks.find((c) => c.id === 'expression')?.ok ?? null;
  return {
    source: input.source,
    evaluated: m !== null && m.faceFound,
    outOfStandard: input.manualOverride || !(e?.allPass ?? false),
    manualOverride: input.manualOverride,
    yawDeg: input.pose ? round1(input.pose.yawDeg) : null,
    pitchDeg: input.pose ? round1(input.pose.pitchDeg) : null,
    rollDeg: input.pose ? round1(input.pose.rollDeg) : null,
    distanceCm: m && m.distanceCm !== null ? round1(m.distanceCm) : null,
    lightMean: input.quality ? round1(input.quality.light.mean) : null,
    lightOk: input.quality ? input.quality.lightVerdict === 'ok' : null,
    sharpness: input.quality ? round1(input.quality.sharpness) : null,
    maxExpressionCoefficient:
      input.maxExpression !== null ? Math.round(input.maxExpression * 1000) / 1000 : null,
    expressionOk: expression,
    checks: e?.checks.map((c) => ({ id: c.id, ok: c.ok })) ?? [],
    delegate: input.delegate,
  };
}

function round1(v: number): number {
  return Math.round(v * 10) / 10;
}

/** Measurements of one tracked frame for a view (shared by the live camera and chosen files). */
export function measureFrame(
  frame: FaceFrame,
  view: ViewSpec,
  oval: GuideOval | null,
  quality: { light: FaceQuality['lightVerdict']; sharp: boolean } | null,
  activations: Float32Array,
  withDistance: boolean,
): { measurements: Measurements; pose: HeadPose | null; maxExpression: number | null } {
  if (!frame.hasFace) {
    return {
      measurements: {
        faceFound: false,
        framing: null,
        distanceCm: null,
        pose: null,
        light: quality?.light ?? null,
        sharp: quality?.sharp ?? null,
        neutral: null,
        eyesOpen: null,
        expressionPerformed: null,
      },
      pose: null,
      maxExpression: null,
    };
  }
  const pose = frame.hasMatrix ? poseFromMatrix(frame.matrix) : null;
  const shapes = frame.blendshapes;
  let performed: boolean | null = null;
  if (frame.hasBlendshapes && view.expression !== 'neutral') {
    rawActivationsInto(shapes, activations);
    performed = isExpressionPerformed(expressionById(view.expression), groupActivations(activations));
  }
  return {
    measurements: {
      faceFound: true,
      // A chosen file has no guide oval: framing is not measurable there.
      framing: oval ? framing(frame, oval) : null,
      distanceCm: withDistance
        ? distanceFromIrisCm(frame.landmarks, frame.landmarkCount, frame.imageWidth, frame.imageHeight)
        : null,
      pose,
      light: quality?.light ?? null,
      sharp: quality?.sharp ?? null,
      neutral: frame.hasBlendshapes ? isNeutral(shapes) : null,
      eyesOpen: frame.hasBlendshapes ? eyesOpen(shapes) : null,
      expressionPerformed: performed,
    },
    pose,
    maxExpression: frame.hasBlendshapes ? maxExpressionCoefficient(shapes) : null,
  };
}

/**
 * The guided capture's imperative core: camera at its maximum resolution, live checks per frame, the 600 ms hold
 * auto-capture, the mesh hint and progress ring drawn on a canvas, and a ≤ 10 Hz snapshot for React.
 */
export class FaceCaptureEngine {
  private session: FaceTrackingSession | null = null;
  private video: HTMLVideoElement | null = null;
  private canvas: HTMLCanvasElement | null = null;
  private ctx: CanvasRenderingContext2D | null = null;
  private sampler: FaceQualitySampler | null = null;
  private readonly sharpness = new SharpnessTracker();
  private readonly activations = new Float32Array(MUSCLE_COUNT);
  private readonly scratch = new Float64Array(2);
  private readonly listeners = new Set<() => void>();
  private snapshot: CaptureSnapshot;
  private view: ViewSpec | null = null;
  private gate: GateState = DISARMED;
  private quality: FaceQuality | null = null;
  private sharp = false;
  private lastQualityAt = -Infinity;
  private lastSnapshotAt = -Infinity;
  private lastFaceAt = -Infinity;
  private measurements: Measurements | null = null;
  private evaluation: Evaluation | null = null;
  private pose: HeadPose | null = null;
  private maxExpression: number | null = null;
  private capturing = false;
  private cssW = 0;
  private cssH = 0;
  private dpr = 1;
  private crop: CoverCrop = { u0: 0, v0: 0, uSpan: 1, vSpan: 1 };
  private oval: GuideOval = { cx: 0.5, cy: 0.5, rx: OVAL.rx, ry: OVAL.ry };
  private progress = 0;
  private raf = 0;
  private attached = false;

  private handlers: CaptureEngineOptions = { onPhoto: () => undefined, onCaptureError: () => undefined };

  /** Side-effect free (safe during render and on the server); `attach` wires the camera. */
  constructor() {
    this.snapshot = this.build();
  }

  /** The component's callbacks (kept current by an effect). */
  setHandlers(handlers: CaptureEngineOptions): void {
    this.handlers = handlers;
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  readonly getSnapshot = (): CaptureSnapshot => this.snapshot;

  get platform() {
    return this.session?.platformInfo ?? null;
  }

  attach(video: HTMLVideoElement, canvas: HTMLCanvasElement): void {
    if (this.attached) this.detach();
    this.attached = true;
    this.video = video;
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.sampler = new FaceQualitySampler();
    this.session = new FaceTrackingSession({
      purpose: 'still',
      onFrame: this.onFrame,
      onState: this.onState,
    });
    this.session.attach(video);
    this.publish(true);
  }

  detach(): void {
    if (!this.attached) return;
    this.attached = false;
    cancelAnimationFrame(this.raf);
    this.raf = 0;
    this.session?.dispose();
    this.session = null;
    this.video = null;
    this.canvas = null;
    this.ctx = null;
    this.sampler = null;
  }

  async start(): Promise<void> {
    if (!this.session) return;
    this.startLoop();
    await this.session.start();
  }

  /** Releases the camera (review step); the landmarker stays loaded for retakes. */
  stop(): void {
    this.session?.stop();
    cancelAnimationFrame(this.raf);
    this.raf = 0;
    this.ctx?.clearRect(0, 0, this.canvas?.width ?? 0, this.canvas?.height ?? 0);
  }

  retryTracker(): void {
    this.session?.retryTracker();
  }

  resize(cssWidth: number, cssHeight: number): void {
    this.cssW = cssWidth;
    this.cssH = cssHeight;
    this.dpr = Math.min(window.devicePixelRatio || 1, 2);
    if (this.canvas) {
      this.canvas.width = Math.round(cssWidth * this.dpr);
      this.canvas.height = Math.round(cssHeight * this.dpr);
    }
    this.updateGeometry();
  }

  private updateGeometry(): void {
    const s = this.session?.current;
    if (!s) return;
    this.crop = coverCrop(s.videoWidth, s.videoHeight, this.cssW, this.cssH);
    this.oval = { cx: 0.5, cy: 0.5, rx: OVAL.rx * this.crop.uSpan, ry: OVAL.ry * this.crop.vSpan };
  }

  /** Arms the gate for a view (null disarms it, e.g. between photos). */
  arm(view: ViewSpec | null): void {
    this.view = view;
    this.gate = view ? ARMED : DISARMED;
    this.sharpness.reset();
    this.publish(true);
  }

  /** Overall progress shown by the ring (0–1). */
  setProgress(fraction: number): void {
    this.progress = Math.min(1, Math.max(0, fraction));
  }

  /** The shutter: a standard photo when checks pass, otherwise the accessibility override ("fora do padrão"). */
  shutter(): void {
    const allPass = this.evaluation?.allPass ?? false;
    const shot = manualShot(this.gate, allPass);
    if (!shot.allowed) return;
    this.gate = shot.state;
    void this.capture(!allPass);
  }

  private async capture(manualOverride: boolean): Promise<void> {
    const video = this.video;
    if (!video || this.capturing) return;
    this.capturing = true;
    const view = this.view;
    const deviceChecks = deviceChecksFrom({
      source: 'camera',
      measurements: this.measurements,
      evaluation: this.evaluation,
      quality: this.quality,
      pose: this.pose,
      maxExpression: this.maxExpression,
      manualOverride,
      delegate: this.session?.current.delegate ?? null,
    });
    this.publish(true);
    try {
      const still = await stillFromVideo(video);
      if (view)
        this.handlers.onPhoto({ view: view.id, ...still, takenAt: new Date().toISOString(), deviceChecks });
    } catch {
      this.gate = view ? ARMED : DISARMED;
      this.handlers.onCaptureError();
    } finally {
      this.capturing = false;
      this.publish(true);
    }
  }

  private readonly onState = () => {
    this.updateGeometry();
    this.publish(true);
  };

  private readonly onFrame = (frame: FaceFrame, detected: boolean, nowMs: number) => {
    if (!detected) return;
    const video = this.video;
    const view = this.view;
    if (frame.hasFace) this.lastFaceAt = nowMs;
    if (video && frame.hasFace && this.sampler && nowMs - this.lastQualityAt >= QUALITY_INTERVAL_MS) {
      this.lastQualityAt = nowMs;
      this.quality = this.sampler.sample(video, frame);
      if (this.quality) this.sharp = this.sharpness.push(this.quality.sharpness, nowMs);
    }
    if (view) {
      const q = this.quality ? { light: this.quality.lightVerdict, sharp: this.sharp } : null;
      const r = measureFrame(frame, view, this.oval, q, this.activations, true);
      this.measurements = r.measurements;
      this.pose = r.pose;
      this.maxExpression = r.maxExpression;
      this.evaluation = evaluate(view, r.measurements);
      const step = stepGate(this.gate, this.evaluation.allPass && !this.capturing, nowMs);
      this.gate = step.state;
      if (step.fire) void this.capture(false);
    }
    if (nowMs - this.lastSnapshotAt >= SNAPSHOT_INTERVAL_MS) this.publish(false, nowMs);
  };

  private startLoop(): void {
    if (this.raf || !this.attached) return;
    const tick = () => {
      this.raf = requestAnimationFrame(tick);
      this.draw();
    };
    this.raf = requestAnimationFrame(tick);
  }

  /** Mesh hint inside the oval, the overall progress ring and the hold ring. */
  private draw(): void {
    const ctx = this.ctx;
    const canvas = this.canvas;
    const frame = this.session?.frame;
    if (!ctx || !canvas || !frame) return;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    const cx = this.cssW / 2;
    const cy = this.cssH / 2;
    const rx = this.cssW * OVAL.rx;
    const ry = this.cssH * OVAL.ry;
    if (frame.hasFace) {
      const mesh = canonicalFaceMesh();
      ctx.save();
      ctx.beginPath();
      ctx.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2);
      ctx.clip();
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.32)';
      ctx.lineWidth = 0.6;
      ctx.beginPath();
      const lm = frame.landmarks;
      for (let i = 0; i < mesh.edges.length; i += 2) {
        const a = mesh.edges[i] ?? 0;
        const b = mesh.edges[i + 1] ?? 0;
        toViewInto(lm[a * 3] ?? 0, lm[a * 3 + 1] ?? 0, this.crop, this.cssW, this.cssH, true, this.scratch);
        ctx.moveTo(this.scratch[0] ?? 0, this.scratch[1] ?? 0);
        toViewInto(lm[b * 3] ?? 0, lm[b * 3 + 1] ?? 0, this.crop, this.cssW, this.cssH, true, this.scratch);
        ctx.lineTo(this.scratch[0] ?? 0, this.scratch[1] ?? 0);
      }
      ctx.stroke();
      ctx.restore();
    }
    // Rings around the oval: overall progress (pearl) and the 600 ms hold (white).
    const ring = (fraction: number, inset: number, style: string | CanvasGradient, width: number) => {
      if (fraction <= 0) return;
      ctx.beginPath();
      ctx.ellipse(cx, cy, rx + inset, ry + inset, 0, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * fraction);
      ctx.strokeStyle = style;
      ctx.lineWidth = width;
      ctx.lineCap = 'round';
      ctx.stroke();
    };
    ring(1, 8, 'rgba(255, 255, 255, 0.1)', 4);
    const gradient = ctx.createLinearGradient(cx - rx, cy - ry, cx + rx, cy + ry);
    gradient.addColorStop(0, '#F2B9CA');
    gradient.addColorStop(0.5, '#C9B8F5');
    gradient.addColorStop(1, '#A7E0D3');
    ring(this.progress, 8, gradient, 4);
    const holding = this.gate.phase === 'holding' && this.gate.holdStartMs !== null;
    if (holding)
      ring(
        Math.min(1, (performance.now() - (this.gate.holdStartMs ?? 0)) / HOLD_MS),
        2,
        'rgba(255, 255, 255, 0.9)',
        3,
      );
  }

  private publish(force: boolean, nowMs = performance.now()): void {
    if (!force && nowMs - this.lastSnapshotAt < SNAPSHOT_INTERVAL_MS) return;
    this.lastSnapshotAt = nowMs;
    this.snapshot = this.build(nowMs);
    for (const l of this.listeners) l();
  }

  private build(nowMs = 0): CaptureSnapshot {
    return {
      session: this.session?.current ?? IDLE_SESSION,
      tracking: nowMs - this.lastFaceAt <= 500,
      evaluation: this.evaluation,
      distanceCm: this.measurements?.distanceCm ?? null,
      gate: this.gate.phase,
      capturing: this.capturing,
    };
  }
}
