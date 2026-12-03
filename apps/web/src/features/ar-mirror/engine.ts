import { type LayerId, type PlannedPointView, PRODUCT_COLORS } from '@/features/face3d/model';
import { BLENDSHAPE_COUNT, blendshapeIndex, type FaceFrame } from '../camera/faceFrame';
import { eyeOpenness } from '../camera/geometry';
import { FaceTrackingSession, type SessionState } from '../camera/session';
import { MUSCLE_ANCHORS, DEFAULT_CALLOUT_GROUPS } from './anchors';
import {
  ANATOMY_LAYERS,
  packsToLoad,
  type MirrorLayer,
  type MirrorLayerInput,
  type PackState,
} from './layers';
import {
  expressionById,
  expressionScore,
  groupActivations,
  isExpressionPerformed,
  MUSCLES,
  MuscleActivationEstimator,
  muscleIndexForPackId,
  percent,
  type ExpressionId,
  type MuscleActivation,
  type MuscleGroupId,
  MUSCLE_GROUPS,
} from './muscles';
import { CalloutOverlay, drawEstimateLabel, type CalloutSpec } from './overlay';
import type { LoadedPack } from './pack';
import { ExplanationRecorder, type RecordedVideo, type RecorderStopReason } from './recorder';
import { MirrorRenderer, type LayerDraw } from './renderer';
import { SideConventionDetector, swapSides } from './sides';
import { coverCrop, type CoverCrop } from './viewMapping';

/** Texts the engine draws on the canvas (from the message catalog, in the viewer's language). */
export interface MirrorCanvasText {
  muscle(group: MuscleGroupId): string;
  contracted(percent: number): string;
  role(group: MuscleGroupId): string;
  pointDetail(point: PlannedPointView): string;
  /** "projeção estimada · educacional", burnt into recordings. */
  estimate: string;
}

export interface MirrorSnapshot {
  readonly session: SessionState;
  /** A face was tracked in the last half second. */
  readonly tracking: boolean;
  /** Grouped activations, strongest first. */
  readonly activations: readonly MuscleActivation[];
  readonly expressionPerformed: boolean;
  readonly expressionScore: number;
  readonly packs: Readonly<Partial<Record<LayerId, PackState>>>;
  readonly recording: {
    readonly active: boolean;
    readonly elapsedMs: number;
    readonly withAudio: boolean;
    readonly error: boolean;
  };
  readonly webgl: boolean;
  readonly reduced: boolean;
  /** MediaRecorder and canvas capture exist (false on the server and in browsers that cannot record). */
  readonly recordingSupported: boolean;
}

export interface MirrorEngineOptions {
  /** Every finished recording (user stop, 2-minute limit, page hidden). */
  readonly onRecorded: (video: RecordedVideo, reason: RecorderStopReason) => void;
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

const ACTIVE_THRESHOLD = 0.35;
const SNAPSHOT_INTERVAL_MS = 100;
const BLINK_LEFT = blendshapeIndex('eyeBlinkLeft');
const BLINK_RIGHT = blendshapeIndex('eyeBlinkRight');
const TRACKING_GRACE_MS = 500;
const MAX_RECORDING_SIDE = 1280;

const MUSCLE_HIGHLIGHT: readonly [number, number, number] = [0.98, 0.62, 0.66];
const NO_HIGHLIGHT: readonly [number, number, number] = [1, 1, 1];
const ACTIVE_ACCENT = '#DCCDF7';
const IDLE_ACCENT = '#E8B730';

type Listener = () => void;

/**
 * The Web AR Live Muscle Mirror's imperative core. React never re-renders per frame: the camera, detection,
 * WebGL rendering and callouts run on refs and animation frames, and the UI reads a snapshot published at ≤ 10 Hz
 * (useSyncExternalStore).
 */
export class ArMirrorEngine {
  private session: FaceTrackingSession | null = null;
  private renderer: MirrorRenderer | null = null;
  private overlay: CalloutOverlay | null = null;
  private video: HTMLVideoElement | null = null;
  private composite: HTMLCanvasElement | null = null;
  private compositeCtx: CanvasRenderingContext2D | null = null;
  private recorder: ExplanationRecorder | null = null;
  private readonly estimator = new MuscleActivationEstimator();
  private readonly sides = new SideConventionDetector();
  private readonly swapped = new Float32Array(BLENDSHAPE_COUNT);
  private readonly listeners = new Set<Listener>();
  private snapshot: MirrorSnapshot;
  private lastSnapshotAt = -Infinity;
  private lastFaceAt = -Infinity;
  private raf = 0;
  private cssW = 0;
  private cssH = 0;
  private dpr = 1;
  private crop: CoverCrop = { u0: 0, v0: 0, uSpan: 1, vSpan: 1 };
  private layer: MirrorLayer = 'muscles';
  private readonly opacity: Record<MirrorLayer, number> = {
    muscles: 0.85,
    vessels: 0.9,
    nerves: 0.9,
    points: 1,
    before_after: 1,
  };
  private expression: ExpressionId = 'neutral';
  private text: MirrorCanvasText | null = null;
  private points: readonly PlannedPointView[] = [];
  private selectedPointId: string | null = null;
  private readonly packState: Partial<Record<LayerId, PackState>> = {};
  private readonly packAborts = new Map<LayerId, { url: string; abort: AbortController }>();
  /** Pack structure index → catalog muscle index (muscles pack). */
  private structureMuscle = new Int16Array(256).fill(-1);
  private groups: MuscleActivation[] = groupActivations(new Float32Array(MUSCLES.length));
  private recordingError = false;
  private recordingAudio = false;
  private layerDraws: LayerDraw[] = [];
  private layerInputs: readonly MirrorLayerInput[] = [];
  private attached = false;

  private handlers: MirrorEngineOptions = { onRecorded: () => undefined };

  /** Side-effect free, so it can be created during render (and on the server); `attach` starts the machinery. */
  constructor() {
    this.snapshot = this.buildSnapshot(0);
  }

  /** The integrator's callbacks (kept current by the component). */
  setHandlers(handlers: MirrorEngineOptions): void {
    this.handlers = handlers;
  }

  // Store (useSyncExternalStore).
  readonly subscribe = (listener: Listener): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  readonly getSnapshot = (): MirrorSnapshot => this.snapshot;

  get platform() {
    return this.session?.platformInfo ?? null;
  }

  attach(elements: { video: HTMLVideoElement; gl: HTMLCanvasElement; overlay: HTMLCanvasElement }): void {
    if (this.attached) this.detach();
    this.attached = true;
    this.video = elements.video;
    this.session = new FaceTrackingSession({
      purpose: 'ar',
      onFrame: this.onFrame,
      onState: this.onSessionState,
    });
    this.session.attach(elements.video);
    this.renderer = new MirrorRenderer(elements.gl);
    this.overlay = new CalloutOverlay(elements.overlay);
    this.rebuildLayerDraws();
    // Packs requested before attaching (or by a previous attachment) load into this renderer.
    const inputs = this.layerInputs;
    this.layerInputs = [];
    this.setLayers(inputs);
    this.publish(true);
  }

  /** Releases the camera, the landmarker, the GPU context, downloads and any recording in progress. */
  detach(): void {
    if (!this.attached) return;
    this.attached = false;
    this.recorder?.discard();
    this.recorder = null;
    cancelAnimationFrame(this.raf);
    this.raf = 0;
    this.session?.dispose();
    this.session = null;
    for (const { abort } of this.packAborts.values()) abort.abort();
    this.packAborts.clear();
    for (const key of Object.keys(this.packState)) delete this.packState[key as LayerId];
    this.renderer?.dispose();
    this.renderer = null;
    this.overlay = null;
    this.video = null;
    this.estimator.reset();
    this.lastFaceAt = -Infinity;
  }

  /** Opens the camera; nothing here costs money. */
  async start(): Promise<void> {
    if (!this.session) return;
    this.startLoop();
    await this.session.start();
  }

  retryTracker(): void {
    this.session?.retryTracker();
  }

  private readonly onSessionState = (state: SessionState) => {
    // The camera went away (page hidden, device lost): finish the recording with what was captured.
    if (state.phase !== 'running') this.stopRecordingIfActive('hidden');
    this.publish(true);
  };

  /** Stage size and the areas covered by controls (top/bottom bars, side panels), in CSS px. */
  resize(
    cssWidth: number,
    cssHeight: number,
    insets: { top: number; bottom: number; left: number; right: number },
  ): void {
    this.cssW = cssWidth;
    this.cssH = cssHeight;
    const reduced = (this.session?.governor.level ?? 0) > 0;
    this.dpr = Math.min(window.devicePixelRatio || 1, reduced ? 1.25 : 2);
    this.renderer?.resize(Math.round(cssWidth * this.dpr), Math.round(cssHeight * this.dpr));
    this.overlay?.resize(cssWidth, cssHeight, this.dpr);
    this.overlay?.setBand(insets.top, cssHeight - insets.bottom, insets.left, cssWidth - insets.right);
    this.updateCrop();
  }

  private updateCrop(): void {
    if (!this.session) return;
    const s = this.session.current;
    this.crop = coverCrop(s.videoWidth, s.videoHeight, this.cssW, this.cssH);
    this.renderer?.setCrop(this.crop);
  }

  setText(text: MirrorCanvasText): void {
    this.text = text;
    this.lastSnapshotAt = -Infinity;
  }

  setLayer(layer: MirrorLayer): void {
    this.layer = layer;
    this.rebuildLayerDraws();
    this.lastSnapshotAt = -Infinity;
  }

  setOpacity(layer: MirrorLayer, value: number): void {
    this.opacity[layer] = Math.min(1, Math.max(0, value));
    this.rebuildLayerDraws();
  }

  setExpression(id: ExpressionId): void {
    this.expression = id;
    this.publish(true);
  }

  setPlannedPoints(points: readonly PlannedPointView[], selectedId: string | null): void {
    this.points = points;
    this.selectedPointId = selectedId;
    this.lastSnapshotAt = -Infinity;
  }

  /** Loads the installed packs (download, SHA-256 verification, decoding); layers without one stay empty. */
  setLayers(inputs: readonly MirrorLayerInput[]): void {
    this.layerInputs = inputs;
    if (!this.attached) return;
    const wanted = packsToLoad(inputs);
    const wantedIds = new Set(wanted.map((w) => w.id));
    for (const [id, entry] of this.packAborts) {
      if (!wantedIds.has(id) || wanted.find((w) => w.id === id)?.url !== entry.url) {
        entry.abort.abort();
        this.packAborts.delete(id);
        delete this.packState[id];
        this.renderer?.setPack(id, null);
      }
    }
    for (const { id, url } of wanted) {
      if (this.packAborts.has(id)) continue;
      const abort = new AbortController();
      this.packAborts.set(id, { url, abort });
      this.packState[id] = 'loading';
      // The pack reader (ZIP, PNG, verification) loads only when a licensed pack is installed.
      import('./pack')
        .then(({ loadArPack }) => loadArPack(url, id, abort.signal))
        .then((pack) => {
          if (abort.signal.aborted || !this.attached) {
            pack.texture.close();
            return;
          }
          this.installPack(id, pack);
          this.packState[id] = 'ready';
          this.publish(true);
        })
        .catch((error: unknown) => {
          if (abort.signal.aborted || !this.attached) return;
          console.error(`AR pack ${id} rejected`, error);
          this.packState[id] = 'failed';
          this.publish(true);
        });
    }
    this.publish(true);
  }

  private installPack(id: LayerId, pack: LoadedPack): void {
    if (id === 'muscles') {
      const map = new Int16Array(256).fill(-1);
      for (const s of pack.structures) map[s.index] = muscleIndexForPackId(s.id);
      this.structureMuscle = map;
    }
    this.renderer?.setPack(id, { texture: pack.texture, idMap: pack.idMap });
  }

  private rebuildLayerDraws(): void {
    const ids = ANATOMY_LAYERS[this.layer];
    const opacity = this.opacity[this.layer];
    this.layerDraws = ids.map((layerId) => ({
      layerId,
      opacity,
      highlight: layerId === 'muscles' ? MUSCLE_HIGHLIGHT : NO_HIGHLIGHT,
      activation: layerId === 'muscles',
    }));
  }

  // Recording.

  /** Starts recording the composed mirror (call only after the patient's consent). */
  async startRecording(): Promise<void> {
    if (this.recorder?.recording) return;
    this.recordingError = false;
    const canvas = this.ensureComposite();
    const recorder = new ExplanationRecorder(canvas, (video, reason) => {
      void video
        .then((v) => this.handlers.onRecorded(v, reason))
        .catch(() => {
          this.recordingError = true;
        })
        .finally(() => this.publish(true));
    });
    this.recorder = recorder;
    try {
      const { withAudio } = await recorder.start();
      this.recordingAudio = withAudio;
    } catch (error) {
      this.recorder = null;
      this.recordingError = true;
      this.publish(true);
      throw error;
    }
    this.publish(true);
  }

  async stopRecording(): Promise<void> {
    const recorder = this.recorder;
    if (!recorder?.recording) return;
    try {
      const video = await recorder.stop();
      this.handlers.onRecorded(video, 'user');
    } catch {
      this.recordingError = true;
    } finally {
      this.publish(true);
    }
  }

  private stopRecordingIfActive(reason: RecorderStopReason): void {
    if (this.recorder?.recording) this.recorder.autoStop(reason);
  }

  private ensureComposite(): HTMLCanvasElement {
    const srcW = this.renderer?.ok ? this.renderer.canvas.width : Math.round(this.cssW * this.dpr);
    const srcH = this.renderer?.ok ? this.renderer.canvas.height : Math.round(this.cssH * this.dpr);
    const scale = Math.min(1, MAX_RECORDING_SIDE / Math.max(srcW, srcH, 1));
    // H.264 needs even dimensions.
    const w = Math.max(2, Math.round((srcW * scale) / 2) * 2);
    const h = Math.max(2, Math.round((srcH * scale) / 2) * 2);
    if (!this.composite) {
      this.composite = document.createElement('canvas');
      this.compositeCtx = this.composite.getContext('2d', { alpha: false });
    }
    this.composite.width = w;
    this.composite.height = h;
    return this.composite;
  }

  private compose(): void {
    const ctx = this.compositeCtx;
    const canvas = this.composite;
    if (!ctx || !canvas || !this.text) return;
    const w = canvas.width;
    const h = canvas.height;
    if (this.renderer?.ok) {
      ctx.drawImage(this.renderer.canvas, 0, 0, w, h);
    } else if (this.video && this.video.videoWidth > 0) {
      // No WebGL2: the camera frame, cover-fitted and mirrored like the screen.
      const { u0, v0, uSpan, vSpan } = this.crop;
      ctx.save();
      ctx.translate(w, 0);
      ctx.scale(-1, 1);
      ctx.drawImage(
        this.video,
        u0 * this.video.videoWidth,
        v0 * this.video.videoHeight,
        uSpan * this.video.videoWidth,
        vSpan * this.video.videoHeight,
        0,
        0,
        w,
        h,
      );
      ctx.restore();
    }
    if (this.overlay) ctx.drawImage(this.overlay.canvas, 0, 0, w, h);
    drawEstimateLabel(ctx, this.text.estimate, w, h);
  }

  // Per-frame path.

  private startLoop(): void {
    if (this.raf || !this.attached) return;
    const tick = (now: number) => {
      this.raf = requestAnimationFrame(tick);
      this.renderFrame(now);
    };
    this.raf = requestAnimationFrame(tick);
  }

  private renderFrame(now: number): void {
    if (!this.session) return;
    const frame = this.session.frame;
    const showFace = frame.hasFace && this.layer !== 'before_after';
    this.renderer?.render(showFace ? this.layerDraws : []);
    if (this.overlay) {
      if (showFace) this.overlay.draw(frame, this.crop, now);
      else this.overlay.clear();
    }
    if (this.recorder?.recording) this.compose();
  }

  private readonly onFrame = (frame: FaceFrame, detected: boolean, nowMs: number) => {
    const video = this.video;
    if (video) {
      this.renderer?.uploadVideo(video);
      const s = this.session?.current;
      if (!s) return;
      const crop = coverCrop(s.videoWidth, s.videoHeight, this.cssW, this.cssH);
      if (crop.u0 !== this.crop.u0 || crop.v0 !== this.crop.v0 || crop.uSpan !== this.crop.uSpan)
        this.updateCrop();
    }
    if (detected) {
      this.renderer?.setLandmarks(frame.hasFace ? frame.landmarks : null);
      if (frame.hasFace) {
        this.lastFaceAt = nowMs;
        if (frame.hasBlendshapes) this.ingest(frame, nowMs);
      } else if (nowMs - this.lastFaceAt > TRACKING_GRACE_MS) {
        this.estimator.reset();
      }
    }
    if (nowMs - this.lastSnapshotAt >= SNAPSHOT_INTERVAL_MS) this.publish(false, nowMs);
  };

  private ingest(frame: FaceFrame, nowMs: number): void {
    const shapes = frame.blendshapes;
    const open = eyeOpenness(frame.landmarks, frame.imageWidth, frame.imageHeight);
    this.sides.observe(shapes[BLINK_LEFT] ?? 0, shapes[BLINK_RIGHT] ?? 0, open.left, open.right);
    const input = this.sides.swapped ? swapSides(shapes, this.swapped) : shapes;
    const smoothed = this.estimator.update(input, nowMs / 1000);
    if (this.renderer) {
      for (let i = 1; i < 256; i++) {
        const m = this.structureMuscle[i] ?? -1;
        if (m >= 0) this.renderer.setStructureActivation(i, smoothed[m] ?? 0);
      }
    }
  }

  // Snapshots (≤ 10 Hz).

  private publish(force: boolean, nowMs = performance.now()): void {
    if (!force && nowMs - this.lastSnapshotAt < SNAPSHOT_INTERVAL_MS) return;
    this.lastSnapshotAt = nowMs;
    this.groups = groupActivations(this.estimator.smoothed);
    this.overlay?.setCallouts(this.callouts());
    this.snapshot = this.buildSnapshot(nowMs);
    for (const l of this.listeners) l();
  }

  private buildSnapshot(nowMs: number): MirrorSnapshot {
    const tracking = nowMs - this.lastFaceAt <= TRACKING_GRACE_MS;
    const expression = expressionById(this.expression);
    const groups = tracking ? this.groups : groupActivations(new Float32Array(MUSCLES.length));
    return {
      session: this.session?.current ?? IDLE_SESSION,
      tracking,
      activations: groups,
      expressionPerformed: tracking && isExpressionPerformed(expression, groups),
      expressionScore: tracking ? expressionScore(expression, groups) : 0,
      packs: { ...this.packState },
      recording: {
        active: this.recorder?.recording ?? false,
        elapsedMs: this.recorder?.elapsedMs ?? 0,
        withAudio: this.recordingAudio,
        error: this.recordingError,
      },
      webgl: this.renderer?.ok ?? false,
      reduced: (this.session?.governor.level ?? 0) > 0,
      recordingSupported: this.attached && ExplanationRecorder.supported(),
    };
  }

  /** Callout specs for the current layer (muscles: the mockup's six plus any clearly active muscle; points: targets). */
  private callouts(): CalloutSpec[] {
    const text = this.text;
    if (!text) return [];
    const byGroup = new Map(this.groups.map((g) => [g.groupId, g]));
    const sideOf = (group: MuscleGroupId): string => {
      const g = byGroup.get(group);
      if (!g || (g.left === null && g.right === null)) return group;
      return (g.left ?? 0) >= (g.right ?? 0) ? `${group}.left` : `${group}.right`;
    };
    if (this.layer === 'points') {
      return this.points.flatMap((p): CalloutSpec[] => {
        const target = resolveMuscle(p.targetMuscleId);
        if (!target) return [];
        const id = target.side ? `${target.group}.${target.side}` : sideOf(target.group);
        const landmark = MUSCLE_ANCHORS[id];
        if (landmark === undefined) return [];
        return [
          {
            id: `point.${p.id}`,
            landmark,
            title: `${p.label} · ${text.muscle(target.group)}`,
            detail: text.pointDetail(p),
            accent: PRODUCT_COLORS[p.productKind],
            priority: p.id === this.selectedPointId ? 2 : 1,
          },
        ];
      });
    }
    if (this.layer !== 'muscles') return [];
    const selected = this.points.find((p) => p.id === this.selectedPointId);
    const focus = resolveMuscle(selected?.targetMuscleId ?? null)?.group;
    const groups = MUSCLE_GROUPS.filter(
      (g) =>
        DEFAULT_CALLOUT_GROUPS.includes(g) || (byGroup.get(g)?.value ?? 0) >= ACTIVE_THRESHOLD || g === focus,
    );
    return groups.flatMap((group): CalloutSpec[] => {
      const g = byGroup.get(group);
      const id = sideOf(group);
      const landmark = MUSCLE_ANCHORS[id];
      if (landmark === undefined || !g) return [];
      const active = g.value >= ACTIVE_THRESHOLD;
      return [
        {
          id: `muscle.${group}`,
          landmark,
          title: text.muscle(group) + (g.confidence === 'indirect' ? ' *' : ''),
          detail: active ? text.contracted(percent(g.value)) : text.role(group),
          accent: active || group === focus ? ACTIVE_ACCENT : IDLE_ACCENT,
          priority: (group === focus ? 2 : 0) + g.value,
        },
      ];
    });
  }
}

/** Accepts `corrugator`, `corrugator_left`, `corrugator.left` (planned point target ids). */
export function resolveMuscle(
  id: string | null,
): { group: MuscleGroupId; side: 'left' | 'right' | null } | null {
  if (!id) return null;
  const m = /^([a-z_]+?)(?:[._](left|right))?$/.exec(id.trim().toLowerCase());
  if (!m) return null;
  const group = m[1] as MuscleGroupId;
  if (!(MUSCLE_GROUPS as readonly string[]).includes(group)) return null;
  const side = (m[2] as 'left' | 'right' | undefined) ?? null;
  const paired = MUSCLES.some((x) => x.groupId === group && x.side !== 'central');
  return { group, side: paired ? side : null };
}
