'use client';

import {
  Button,
  ComingSoon,
  EstimatedBadge,
  GlassPanel,
  Icon,
  IconButton,
  SegmentedControl,
  Slider,
  Spinner,
  Theme,
  cx,
} from '@af/ui';
import {
  CheckCircle,
  PaperPlaneTilt,
  Record,
  SlidersHorizontal,
  Smiley,
  Stop,
  VideoCamera,
  X,
} from '@phosphor-icons/react';
import { useCallback, useEffect, useId, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import {
  FACE_REGIONS,
  type FaceRegionId,
  type PlannedPointView,
  PRODUCT_COLORS,
} from '@/features/face3d/model';
import { type MessageKey } from '@/i18n';
import { useApp } from '@/lib/app-context';
import { CameraProblem } from '../camera/CameraProblem';
import { BeforeAfter } from './BeforeAfter';
import { ArMirrorEngine, resolveMuscle, type MirrorCanvasText } from './engine';
import {
  availability,
  DEFAULT_OPACITY,
  MIRROR_LAYERS,
  type LayerAvailability,
  type MirrorLayer,
  type MirrorLayerInput,
} from './layers';
import {
  expressionById,
  GUIDED_EXPRESSIONS,
  percent,
  PRIMARY_EXPRESSIONS,
  type ExpressionId,
  type MuscleGroupId,
} from './muscles';
import { MAX_RECORDING_MS, type RecordedVideo } from './recorder';
import '../camera/camera.css';
import './arMirror.css';

export interface ArMirrorPlan {
  /** e.g. "Planejado pela Dra. Marina". */
  readonly title: string;
  readonly points: readonly PlannedPointView[];
  /** The "Por que aqui?" note shown when no point is selected. */
  readonly whyNote?: string;
  /** Label of a point's region that is not one of the head's surface regions (clinical treatment regions). */
  readonly regionLabel?: (regionId: string) => string | null;
}

export interface ArMirrorConsent {
  readonly granted: boolean;
  /** Asks the patient (the integrator's consent flow); resolves true when consent is recorded. */
  readonly request: () => Promise<boolean>;
}

export type ArMirrorRecordingMeta = RecordedVideo['meta'];

export interface ArMirrorProps {
  /** Anatomy layer status and, when installed, the AR pack ZIP (layers without one show "Em breve"). */
  readonly layers: readonly MirrorLayerInput[];
  readonly plannedPoints?: ArMirrorPlan | null;
  /** Permission to record explanation videos (the server enforces it again on upload). */
  readonly canRecord: boolean;
  /** Recording starts only after this consent. */
  readonly consent: ArMirrorConsent;
  /** A finished recording (the integrator uploads it). */
  readonly onRecorded: (blob: Blob, meta: ArMirrorRecordingMeta) => void;
  /** "Enviar ao paciente" (enabled once a recording exists). */
  readonly sendHref?: string;
  readonly beforeAfter?: { readonly beforeUrl: string; readonly afterUrl: string } | null;
}

const LAYER_KEY: Record<MirrorLayer, MessageKey> = {
  muscles: 'arMirror.layer.muscles',
  vessels: 'arMirror.layer.vessels',
  nerves: 'arMirror.layer.nerves',
  points: 'arMirror.layer.points',
  before_after: 'arMirror.layer.beforeAfter',
};

const muscleKey = (g: MuscleGroupId) => `arMirror.muscle.${g}` as const;
const actionKey = (g: MuscleGroupId) => `arMirror.muscle.${g}.action` as const;
const roleKey = (g: MuscleGroupId) => `arMirror.role.${g}` as const;
const regionKey = (r: FaceRegionId) => `arMirror.region.${r}` as const;
const isRegion = (r: string): r is FaceRegionId => (FACE_REGIONS as readonly string[]).includes(r);
const expressionKey = (e: ExpressionId) => `arMirror.expression.${e}` as const;
const explanationKey = (e: ExpressionId) => `arMirror.expression.${e}.explanation` as const;

function formatElapsed(ms: number): string {
  const s = Math.floor(ms / 1000);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/**
 * Web AR Live Muscle Mirror (screen 7 on the web): the live camera as a mirror, the patient's muscles estimated
 * from blend shapes (meters and callouts), the licensed anatomy layers drawn on the tracked face when installed,
 * the plan, before/after, and a consented explanation recording. Props-driven: it makes no API calls.
 */
export function ArMirror({
  layers,
  plannedPoints = null,
  canRecord,
  consent,
  onRecorded,
  sendHref,
  beforeAfter = null,
}: ArMirrorProps) {
  const { t, locale } = useApp();
  const baseId = useId();
  const [recordedOnce, setRecordedOnce] = useState(false);
  const [engine] = useState(() => new ArMirrorEngine());
  const snapshot = useSyncExternalStore(engine.subscribe, engine.getSnapshot, engine.getSnapshot);
  const videoRef = useRef<HTMLVideoElement>(null);
  const glRef = useRef<HTMLCanvasElement>(null);
  const overlayRef = useRef<HTMLCanvasElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const topRef = useRef<HTMLDivElement>(null);
  const bottomRef = useRef<HTMLDivElement>(null);
  const leftRef = useRef<HTMLDivElement>(null);
  const rightRef = useRef<HTMLDivElement>(null);
  const [layer, setLayer] = useState<MirrorLayer>('muscles');
  const [opacity, setOpacity] = useState<Record<MirrorLayer, number>>(DEFAULT_OPACITY);
  const [expression, setExpression] = useState<ExpressionId>('neutral');
  const [moreExpressions, setMoreExpressions] = useState(false);
  const [selectedPoint, setSelectedPoint] = useState<string | null>(null);
  const [panelsOpen, setPanelsOpen] = useState(false);
  const [notice, setNotice] = useState<MessageKey | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    engine.setHandlers({
      onRecorded: (video) => {
        onRecorded(video.blob, video.meta);
        setRecordedOnce(true);
      },
    });
  }, [engine, onRecorded]);

  // Attach the engine to the DOM; release everything on unmount.
  useEffect(() => {
    const video = videoRef.current;
    const gl = glRef.current;
    const overlay = overlayRef.current;
    const stage = stageRef.current;
    if (!video || !gl || !overlay || !stage) return;
    engine.attach({ video, gl, overlay });
    const measure = () => {
      const rect = stage.getBoundingClientRect();
      const top = topRef.current ? topRef.current.getBoundingClientRect().bottom - rect.top + 8 : 72;
      const bottom = bottomRef.current ? rect.bottom - bottomRef.current.getBoundingClientRect().top + 8 : 88;
      // Side panels sit beside the face only on wide screens (on phones they are a drawer over the stage).
      const side = (el: HTMLElement | null, edge: 'left' | 'right') => {
        if (!el || el.offsetParent === null || !window.matchMedia('(min-width: 900px)').matches) return 0;
        const r = el.getBoundingClientRect();
        return edge === 'left' ? r.right - rect.left + 8 : rect.right - r.left + 8;
      };
      engine.resize(rect.width, rect.height, {
        top,
        bottom,
        left: side(leftRef.current, 'left'),
        right: side(rightRef.current, 'right'),
      });
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(stage);
    for (const el of [topRef.current, bottomRef.current, leftRef.current, rightRef.current])
      if (el) ro.observe(el);
    // Start right away when the camera is already allowed; otherwise wait for "Abrir a câmera".
    let cancelled = false;
    void navigator.permissions
      ?.query({ name: 'camera' })
      .then((status) => {
        if (!cancelled && status.state === 'granted') void engine.start();
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
      ro.disconnect();
      engine.detach();
    };
  }, [engine]);

  const canvasText = useMemo<MirrorCanvasText>(() => {
    const nf = new Intl.NumberFormat(locale, { maximumFractionDigits: 2 });
    return {
      muscle: (g) => t(muscleKey(g)),
      contracted: (p) => t('arMirror.callout.contracted', { percent: p }),
      role: (g) => t(roleKey(g)),
      pointDetail: (p) =>
        `${nf.format(p.quantity.value)} ${p.quantity.unit === 'vial' ? t('arMirror.unit.vial') : p.quantity.unit} · ${p.productName ?? t(`arMirror.product.${p.productKind}`)}`,
      estimate: t('arMirror.estimate'),
    };
  }, [t, locale]);

  useEffect(() => engine.setText(canvasText), [engine, canvasText]);
  useEffect(() => engine.setLayers(layers), [engine, layers]);
  useEffect(() => engine.setLayer(layer), [engine, layer]);
  useEffect(() => engine.setExpression(expression), [engine, expression]);
  useEffect(() => {
    for (const l of MIRROR_LAYERS) engine.setOpacity(l, opacity[l]);
  }, [engine, opacity]);
  const points = useMemo(() => plannedPoints?.points ?? [], [plannedPoints]);
  useEffect(() => engine.setPlannedPoints(points, selectedPoint), [engine, points, selectedPoint]);

  const availabilityOf = useCallback(
    (l: MirrorLayer): LayerAvailability =>
      availability(l, layers, snapshot.packs, {
        plannedPoints: points.length,
        beforeAfter: beforeAfter !== null,
      }),
    [layers, snapshot.packs, points.length, beforeAfter],
  );
  const current = availabilityOf(layer);
  const isAnatomy = layer === 'muscles' || layer === 'vessels' || layer === 'nerves';

  const start = useCallback(() => {
    void engine.start();
  }, [engine]);

  const toggleRecording = useCallback(async () => {
    setNotice(null);
    if (snapshot.recording.active) {
      await engine.stopRecording();
      return;
    }
    setBusy(true);
    try {
      const allowed = consent.granted || (await consent.request());
      if (!allowed) {
        setNotice('arMirror.record.consentRequired');
        return;
      }
      await engine.startRecording();
    } catch {
      setNotice('arMirror.record.error');
    } finally {
      setBusy(false);
    }
  }, [consent, engine, snapshot.recording.active]);

  const session = snapshot.session;
  const top = snapshot.activations.slice(0, 4);
  const exp = expressionById(expression);
  const selected = points.find((p) => p.id === selectedPoint) ?? null;
  const selectedTarget = resolveMuscle(selected?.targetMuscleId ?? null);
  const nf = new Intl.NumberFormat(locale, { maximumFractionDigits: 2 });
  const quantity = (p: PlannedPointView) =>
    `${nf.format(p.quantity.value)} ${p.quantity.unit === 'vial' ? t('arMirror.unit.vial') : p.quantity.unit}`;
  const visibleExpressions = moreExpressions ? GUIDED_EXPRESSIONS.map((e) => e.id) : PRIMARY_EXPRESSIONS;
  const live = session.phase === 'running';
  const recording = snapshot.recording;
  const recordingLeftMs = MAX_RECORDING_MS - recording.elapsedMs;

  const layerOptions = MIRROR_LAYERS.map((l) => {
    const a = availabilityOf(l);
    return {
      value: l,
      label: (
        <span className="arm-layer-label">
          {t(LAYER_KEY[l])}
          {a === 'coming_soon' && <ComingSoon className="arm-layer-soon" />}
        </span>
      ),
    };
  });

  return (
    <Theme theme="theatre" className="arm" aria-label={t('arMirror.title')}>
      <div className="arm-stage" ref={stageRef}>
        <video
          ref={videoRef}
          className={cx('arm-video', !snapshot.webgl && 'arm-video--visible')}
          muted
          playsInline
          aria-hidden="true"
        />
        <canvas ref={glRef} className={cx('arm-gl', !snapshot.webgl && 'arm-gl--off')} aria-hidden="true" />
        <canvas ref={overlayRef} className="arm-overlay" aria-hidden="true" />
        {layer === 'before_after' && beforeAfter && (
          <BeforeAfter beforeUrl={beforeAfter.beforeUrl} afterUrl={beforeAfter.afterUrl} />
        )}
      </div>

      {/* Top bar: live state, the estimate label, recording and sending. */}
      <div className="arm-top" ref={topRef}>
        <GlassPanel padding="sm" intensity="strong" className="arm-topbar">
          <div className="arm-topbar__title">
            <span className={cx('arm-live-dot', live && 'arm-live-dot--on')} aria-hidden="true" />
            <span className="arm-topbar__name">{t('arMirror.live')}</span>
            <span className="arm-topbar__hint">{t('arMirror.follows')}</span>
            <EstimatedBadge label={t('arMirror.estimate')} />
          </div>
          <div className="arm-topbar__actions">
            <IconButton
              className="arm-panels-toggle"
              aria-label={t('arMirror.panels')}
              aria-expanded={panelsOpen}
              aria-controls={`${baseId}-panels`}
              icon={<Icon icon={panelsOpen ? X : SlidersHorizontal} />}
              onClick={() => setPanelsOpen((v) => !v)}
            />
            {recording.active && (
              <div className="arm-rec" id={`${baseId}-rec`} role="timer">
                <Icon icon={Record} weight="fill" className="arm-rec__dot" />
                <span>{t('arMirror.record.recording', { elapsed: formatElapsed(recording.elapsedMs) })}</span>
                <span className="arm-rec__left">
                  {t('arMirror.record.left', { left: formatElapsed(Math.max(0, recordingLeftMs)) })}
                </span>
                {!recording.withAudio && (
                  <span className="arm-rec__left">· {t('arMirror.record.noAudio')}</span>
                )}
              </div>
            )}
            {canRecord && snapshot.recordingSupported && (
              <Button
                variant={recording.active ? 'danger' : 'ghost'}
                size="sm"
                loading={busy}
                disabled={!live && !recording.active}
                leadingIcon={<Icon icon={recording.active ? Stop : VideoCamera} />}
                onClick={() => void toggleRecording()}
                aria-describedby={recording.active ? `${baseId}-rec` : undefined}
              >
                {recording.active ? t('arMirror.record.stop') : t('arMirror.record')}
              </Button>
            )}
            {sendHref && (
              <Button
                variant="nacre"
                size="sm"
                href={sendHref}
                disabled={!recordedOnce}
                leadingIcon={<Icon icon={PaperPlaneTilt} />}
                aria-describedby={recordedOnce ? undefined : `${baseId}-send-hint`}
              >
                {t('arMirror.send')}
              </Button>
            )}
          </div>
          {sendHref && !recordedOnce && (
            <span id={`${baseId}-send-hint`} className="cam-visually-hidden">
              {t('arMirror.send.recordFirst')}
            </span>
          )}
        </GlassPanel>
      </div>

      {/* Side panels: expressions and active muscles (left), the plan (right). */}
      <div className={cx('arm-panels', panelsOpen && 'arm-panels--open')} id={`${baseId}-panels`}>
        <div ref={leftRef} className="arm-panel arm-panel--left">
          <GlassPanel eyebrow={t('arMirror.expression')} intensity="strong">
            <ul className="arm-expressions">
              {visibleExpressions.map((id) => {
                const isSel = id === expression;
                return (
                  <li key={id}>
                    <button
                      type="button"
                      className={cx('arm-expression', isSel && 'arm-expression--on')}
                      aria-pressed={isSel}
                      onClick={() => setExpression(id)}
                    >
                      <Icon icon={isSel && snapshot.expressionPerformed ? CheckCircle : Smiley} size={16} />
                      {t(expressionKey(id))}
                    </button>
                  </li>
                );
              })}
            </ul>
            <button
              type="button"
              className="arm-more"
              aria-expanded={moreExpressions}
              onClick={() => setMoreExpressions((v) => !v)}
            >
              {moreExpressions ? t('arMirror.expression.fewer') : t('arMirror.expression.more')}
            </button>
            <p className="arm-expression-state" aria-live="polite">
              {!snapshot.tracking
                ? t('arMirror.noFace')
                : snapshot.expressionPerformed
                  ? t('arMirror.expression.reached')
                  : t('arMirror.expression.do', { expression: t(expressionKey(exp.id)) })}
            </p>
            <p className="arm-muted">{t(explanationKey(exp.id))}</p>
            <p className="arm-eyebrow">{t('arMirror.activeMuscles')}</p>
            <ul className="arm-meters" aria-label={t('arMirror.activeMuscles')}>
              {top.map((a) => (
                <li key={a.groupId} className="arm-meter">
                  <span className="arm-meter__label">
                    {t(muscleKey(a.groupId))}
                    {a.confidence === 'indirect' ? ' *' : ''}
                  </span>
                  <span className="arm-meter__bar" aria-hidden="true">
                    <span
                      className="arm-meter__fill"
                      style={{ transform: `scaleX(${snapshot.tracking ? a.value : 0})` }}
                    />
                  </span>
                  <span className="arm-meter__value">{snapshot.tracking ? `${percent(a.value)}%` : '—'}</span>
                </li>
              ))}
            </ul>
            {top.some((a) => a.confidence === 'indirect') && (
              <p className="arm-muted">{t('arMirror.indirectNote')}</p>
            )}
          </GlassPanel>
        </div>

        {plannedPoints && (
          <div ref={rightRef} className="arm-panel arm-panel--right">
            <GlassPanel eyebrow={plannedPoints.title} intensity="strong">
              {points.length === 0 ? (
                <p className="arm-muted">{t('arMirror.points.none')}</p>
              ) : (
                <ul className="arm-points">
                  {points.map((p) => (
                    <li key={p.id}>
                      <button
                        type="button"
                        className={cx('arm-point', p.id === selectedPoint && 'arm-point--on')}
                        aria-pressed={p.id === selectedPoint}
                        onClick={() => setSelectedPoint((cur) => (cur === p.id ? null : p.id))}
                      >
                        <span
                          className="arm-point__chip"
                          style={{ background: PRODUCT_COLORS[p.productKind] }}
                        >
                          {p.label}
                        </span>
                        <span>
                          {isRegion(p.regionId)
                            ? t(regionKey(p.regionId))
                            : (plannedPoints.regionLabel?.(p.regionId) ?? p.regionId)}{' '}
                          · {quantity(p)}
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
              <p className="arm-why" aria-live="polite">
                {selected && selectedTarget
                  ? t('arMirror.whyHere.answer', {
                      muscle: t(muscleKey(selectedTarget.group)),
                      action: t(actionKey(selectedTarget.group)),
                    })
                  : (plannedPoints.whyNote ?? t('arMirror.whyHere'))}
              </p>
            </GlassPanel>
          </div>
        )}
      </div>

      {/* Centre states: start, camera problems and loading (nothing else covers the face). */}
      <div className="arm-center">
        {session.phase === 'idle' && (
          <GlassPanel intensity="strong" className="arm-card">
            <p className="arm-card__title">{t('arMirror.start.title')}</p>
            <p className="arm-muted">{t('camera.privacy')}</p>
            <Button variant="nacre" leadingIcon={<Icon icon={VideoCamera} />} onClick={start}>
              {t('camera.start')}
            </Button>
          </GlassPanel>
        )}
        {session.phase === 'starting' && (
          <GlassPanel intensity="strong" className="arm-card">
            <Spinner label={t('camera.starting')} />
            <p className="arm-muted">{t('camera.starting')}</p>
          </GlassPanel>
        )}
        {session.phase === 'error' && session.error && engine.platform && (
          <GlassPanel intensity="strong" className="arm-card">
            <CameraProblem kind={session.error} platform={engine.platform} onRetry={start} />
          </GlassPanel>
        )}
        {session.phase === 'paused' && (
          <GlassPanel intensity="strong" className="arm-card">
            <p className="arm-muted">{t('camera.paused')}</p>
          </GlassPanel>
        )}
        {live && session.trackerFailed && (
          <GlassPanel intensity="strong" className="arm-card">
            <p className="arm-muted">{t('camera.trackerFailed')}</p>
            <Button variant="ghost" size="sm" onClick={() => engine.retryTracker()}>
              {t('camera.retry')}
            </Button>
          </GlassPanel>
        )}
      </div>

      {/* Bottom: the layer switcher and the selected layer's opacity. */}
      <div className="arm-bottom" ref={bottomRef}>
        {/* Layer notices sit above the switcher, beside the face rather than over it. */}
        <div className="arm-dock">
          <div className="arm-notices" aria-live="polite">
            {notice && <p className="arm-notice">{t(notice)}</p>}
            {recording.error && !notice && <p className="arm-notice">{t('arMirror.record.error')}</p>}
            {recordedOnce && !recording.active && (
              <p className="arm-notice arm-notice--ok">{t('arMirror.record.done')}</p>
            )}
          </div>
          {live && !session.trackerFailed && isAnatomy && current === 'coming_soon' && (
            <GlassPanel intensity="strong" className="arm-card arm-card--compact">
              <ComingSoon
                variant="card"
                label={t('arMirror.layer.comingSoon')}
                description={t('arMirror.layer.comingSoonDetail')}
              />
            </GlassPanel>
          )}
          {live && isAnatomy && current === 'incompatible' && (
            <GlassPanel intensity="strong" className="arm-card arm-card--compact">
              <p className="arm-muted">{t('arMirror.layer.incompatible')}</p>
            </GlassPanel>
          )}
          {live && isAnatomy && current === 'failed' && (
            <GlassPanel intensity="strong" className="arm-card arm-card--compact">
              <p className="arm-muted">{t('arMirror.layer.failed')}</p>
            </GlassPanel>
          )}
          {live && isAnatomy && current === 'available' && !snapshot.webgl && (
            <GlassPanel intensity="strong" className="arm-card arm-card--compact">
              <p className="arm-muted">{t('arMirror.layer.noWebgl')}</p>
            </GlassPanel>
          )}
          {live && layer === 'points' && current === 'no_data' && (
            <GlassPanel intensity="strong" className="arm-card arm-card--compact">
              <p className="arm-muted">{t('arMirror.points.none')}</p>
            </GlassPanel>
          )}
          {live && layer === 'before_after' && current === 'no_data' && (
            <GlassPanel intensity="strong" className="arm-card arm-card--compact">
              <p className="arm-muted">{t('arMirror.beforeAfter.none')}</p>
            </GlassPanel>
          )}
          <div className="arm-hints" aria-live="polite">
            {live && session.trackerLoading && (
              <span className="arm-hint">
                <Spinner size={14} label={null} /> {t('camera.loadingTracker')}
              </span>
            )}
            {live &&
              !session.trackerLoading &&
              !session.trackerFailed &&
              !snapshot.tracking &&
              layer !== 'before_after' && <span className="arm-hint">{t('arMirror.noFace')}</span>}
            {live && isAnatomy && current === 'loading' && (
              <span className="arm-hint">
                <Spinner size={14} label={null} /> {t('arMirror.layer.loading')}
              </span>
            )}
            {live && layer === 'points' && current === 'available' && (
              <span className="arm-hint">{t('arMirror.points.onMuscle')}</span>
            )}
          </div>
        </div>
        <div className="arm-switcher">
          <SegmentedControl<MirrorLayer>
            aria-label={t('arMirror.layers')}
            size="sm"
            options={layerOptions}
            value={layer}
            onValueChange={setLayer}
          />
        </div>
        {isAnatomy && current === 'available' && snapshot.webgl && (
          <div className="arm-opacity">
            <Slider
              aria-label={t('arMirror.layer.opacity', { layer: t(LAYER_KEY[layer]) })}
              tone="theatre"
              size="sm"
              min={0}
              max={100}
              value={Math.round(opacity[layer] * 100)}
              valueText={(v) => `${v}%`}
              onValueChange={(v) => setOpacity((o) => ({ ...o, [layer]: v / 100 }))}
            />
          </div>
        )}
      </div>
    </Theme>
  );
}
