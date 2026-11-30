'use client';

import { Button, GlassPanel, Icon, Pill, ProgressBar, Spinner, Theme, cx } from '@af/ui';
import { Camera, CheckCircle, Circle, ImageSquare, ShieldCheck, WarningCircle } from '@phosphor-icons/react';
import { useCallback, useEffect, useId, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { type MessageKey } from '@/i18n';
import { useT } from '@/lib/app-context';
import { CameraProblem } from '../camera/CameraProblem';
import { type CheckId } from './checks';
import { FaceCaptureEngine } from './engine';
import type * as FilesModule from './files';
import { PhotoError, type CapturedPhoto } from './photo';
import { canSubmit, capturePlan, nextView, type CaptureMode, type CaptureView, type ViewSpec } from './views';
import '../camera/camera.css';
import './faceCapture.css';

export interface FaceCaptureConsent {
  readonly granted: boolean;
  /** The integrator's consent flow (biometric data, LGPD); resolves true once consent is recorded. */
  readonly request: () => Promise<boolean>;
}

/** The server's quality gate for one photo, shown with a retake button. */
export interface ServerGateResult {
  readonly view: CaptureView;
  readonly passed: boolean;
  readonly checks: readonly { readonly id: string; readonly ok: boolean; readonly message: string }[];
}

export interface CaptureProgress {
  readonly stage: string;
  /** 0–1. */
  readonly fraction: number;
  readonly label: string;
}

export interface FaceCaptureProps {
  readonly mode: CaptureMode;
  readonly consent: FaceCaptureConsent;
  /** Every photo of the set, in plan order (also after retakes). */
  readonly onComplete: (photos: CapturedPhoto[]) => void;
  readonly serverGate?: readonly ServerGateResult[] | null;
  /** Upload / processing progress shown after submitting. */
  readonly progress?: CaptureProgress | null;
  /** Standardized mode: start with the expression views (frown, raised brows, smile) included. */
  readonly includeExpressions?: boolean;
  /** "Helena Duarte · sessão 3". */
  readonly subtitle?: string;
  readonly onCancel?: () => void;
}

type Step = 'consent' | 'camera' | 'review';

const VIEW_KEY: Record<CaptureView, MessageKey> = {
  front: 'capture.view.front',
  left_45: 'capture.view.left_45',
  right_45: 'capture.view.right_45',
  frown: 'capture.view.frown',
  raise_brows: 'capture.view.raise_brows',
  smile: 'capture.view.smile',
};

const EXPRESSION_CHIP: Record<ViewSpec['expression'], MessageKey> = {
  neutral: 'capture.chip.neutral',
  frown: 'capture.chip.frown',
  raise_brows: 'capture.chip.raiseBrows',
  smile: 'capture.chip.smile',
};

interface Shot {
  readonly photo: CapturedPhoto;
  readonly url: string;
}

/**
 * Guided capture (screen 6 on the web, "1–3 fotos · estimado"): consent first, live guidance (pose, distance,
 * light, sharpness, expression, framing), a shutter that enables only when every check passes, auto-capture after a
 * 600 ms hold, review with retakes and the server's quality gate. Props-driven: it uploads nothing itself.
 */
export function FaceCapture({
  mode,
  consent,
  onComplete,
  serverGate = null,
  progress = null,
  includeExpressions = false,
  subtitle,
  onCancel,
}: FaceCaptureProps) {
  const t = useT();
  const baseId = useId();
  const [step, setStep] = useState<Step>(consent.granted ? 'camera' : 'consent');
  const [withExpressions, setWithExpressions] = useState(includeExpressions);
  const plan = useMemo(
    () => capturePlan(mode, mode === 'standardized' && withExpressions),
    [mode, withExpressions],
  );
  const [shots, setShots] = useState<Partial<Record<CaptureView, Shot>>>({});
  const [skipped, setSkipped] = useState<ReadonlySet<CaptureView>>(new Set());
  const [current, setCurrent] = useState<CaptureView | null>(plan[0]?.id ?? null);
  const [retakeOnly, setRetakeOnly] = useState(false);
  const [flash, setFlash] = useState<CaptureView | null>(null);
  const [submitted, setSubmitted] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [error, setError] = useState<MessageKey | null>(null);
  const [asking, setAsking] = useState(false);
  const [fileView, setFileView] = useState<CaptureView | null>(null);
  const [fileBusy, setFileBusy] = useState<CaptureView | null>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const filesRef = useRef<typeof FilesModule | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const shotsRef = useRef(shots);
  const [engine] = useState(() => new FaceCaptureEngine());
  const snap = useSyncExternalStore(engine.subscribe, engine.getSnapshot, engine.getSnapshot);

  const done = new Set<CaptureView>([...(Object.keys(shots) as CaptureView[]), ...skipped]);
  const view = plan.find((v) => v.id === current) ?? null;
  const total = plan.length;
  const taken = plan.filter((v) => shots[v.id]).length;
  const fraction = total === 0 ? 0 : taken / total;

  const addShot = useCallback((photo: CapturedPhoto) => {
    setShots((prev) => {
      const old = prev[photo.view];
      if (old) URL.revokeObjectURL(old.url);
      return { ...prev, [photo.view]: { photo, url: URL.createObjectURL(photo.blob) } };
    });
    setDirty(true);
  }, []);

  // The engine reports photos asynchronously; the handlers always see the current plan.
  useEffect(() => {
    const onPhoto = (photo: CapturedPhoto) => {
      addShot(photo);
      setFlash(photo.view);
      if (timerRef.current) clearTimeout(timerRef.current);
      timerRef.current = setTimeout(() => {
        setFlash(null);
        if (retakeOnly) {
          setRetakeOnly(false);
          setStep('review');
          return;
        }
        const after = new Set(done);
        after.add(photo.view);
        const next = nextView(plan, after);
        if (next) setCurrent(next.id);
        else setStep('review');
      }, 800);
    };
    engine.setHandlers({ onPhoto, onCaptureError: () => setError('capture.error.capture') });
  });

  useEffect(() => {
    shotsRef.current = shots;
  }, [shots]);

  // Attach once; release the camera, landmarkers and preview URLs on unmount.
  useEffect(() => {
    const video = videoRef.current;
    const canvas = canvasRef.current;
    const stage = stageRef.current;
    if (!video || !canvas || !stage) return;
    engine.attach(video, canvas);
    const measure = () => {
      const r = stage.getBoundingClientRect();
      engine.resize(r.width, r.height);
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(stage);
    return () => {
      ro.disconnect();
      engine.detach();
      // The file fallback is loaded on demand; release its landmarker only if it was used.
      filesRef.current?.releaseFileTracker();
      if (timerRef.current) clearTimeout(timerRef.current);
      for (const s of Object.values(shotsRef.current)) if (s) URL.revokeObjectURL(s.url);
    };
  }, [engine]);

  // The camera is open only during the camera step (released for review and consent).
  useEffect(() => {
    if (step === 'camera') void engine.start();
    else engine.stop();
  }, [engine, step]);

  // Stable while the view is the same, so the gate is re-armed only when the view changes.
  const armed = useMemo(
    () => (step === 'camera' && flash === null ? (plan.find((v) => v.id === current) ?? null) : null),
    [step, flash, plan, current],
  );
  useEffect(() => {
    engine.arm(armed);
  }, [engine, armed]);

  useEffect(() => {
    engine.setProgress(fraction);
  }, [engine, fraction]);

  const askConsent = async () => {
    setAsking(true);
    setError(null);
    try {
      if (await consent.request()) setStep('camera');
      else setError('capture.consent.refused');
    } finally {
      setAsking(false);
    }
  };

  const retake = (v: CaptureView) => {
    setCurrent(v);
    setRetakeOnly(true);
    setStep('camera');
  };

  const skip = () => {
    if (!view || view.required) return;
    const next = new Set(skipped);
    next.add(view.id);
    setSkipped(next);
    const after = new Set(done);
    after.add(view.id);
    const n = nextView(plan, after);
    if (n && !retakeOnly) setCurrent(n.id);
    else {
      setRetakeOnly(false);
      setStep('review');
    }
  };

  const chooseFile = (v: CaptureView) => {
    setFileView(v);
    fileRef.current?.click();
  };

  const onFile = async (file: File | undefined) => {
    const v = plan.find((p) => p.id === fileView);
    if (!file || !v) return;
    setFileBusy(v.id);
    setError(null);
    try {
      const files = (filesRef.current ??= await import('./files'));
      addShot(await files.photoFromFile(file, v));
      setStep('review');
    } catch (e) {
      setError(
        e instanceof PhotoError && e.code === 'decode_failed' ? 'capture.error.format' : 'capture.error.file',
      );
    } finally {
      setFileBusy(null);
      if (fileRef.current) fileRef.current.value = '';
    }
  };

  const submit = () => {
    const photos = plan.flatMap((v) => (shots[v.id] ? [shots[v.id]!.photo] : []));
    onComplete(photos);
    setSubmitted(true);
    setDirty(false);
  };

  const addExpressions = () => {
    setWithExpressions(true);
    const expanded = capturePlan(mode, true);
    const n = nextView(expanded, done);
    if (n) {
      setCurrent(n.id);
      setStep('camera');
    }
  };

  const session = snap.session;
  const evaluation = snap.evaluation;
  const checkOk = (id: CheckId) => evaluation?.checks.find((c) => c.id === id)?.ok ?? false;
  const live = session.phase === 'running';
  const allPass = (evaluation?.allPass ?? false) && snap.tracking;
  const holdPercent = Math.round(fraction * 100);
  const gateFor = (v: CaptureView) => serverGate?.find((g) => g.view === v) ?? null;
  const ready = canSubmit(plan, new Set(Object.keys(shots) as CaptureView[]));
  const cameraUnavailable = session.phase === 'error' && session.error !== null;

  return (
    <Theme theme="theatre" className="fc">
      <header className="fc-head">
        <div className="fc-head__text">
          {subtitle && <p className="fc-subtitle">{subtitle}</p>}
          <h2 className="fc-title">
            {mode === 'reconstruction' ? t('capture.title.reconstruction') : t('capture.title.standardized')}
          </h2>
        </div>
        {mode === 'reconstruction' ? (
          <Pill tone="toxin" size="sm">
            {t('capture.badge.estimated')}
          </Pill>
        ) : (
          <Pill tone="line" size="sm">
            {t('capture.badge.standardized')}
          </Pill>
        )}
      </header>

      {step === 'consent' && (
        <GlassPanel intensity="strong" className="fc-card" aria-labelledby={`${baseId}-consent`}>
          <Icon icon={ShieldCheck} size={28} />
          <h3 id={`${baseId}-consent`} className="fc-card__title">
            {t('capture.consent.title')}
          </h3>
          <p className="fc-muted">
            {mode === 'reconstruction'
              ? t('capture.consent.body.reconstruction')
              : t('capture.consent.body.standardized')}
          </p>
          <p className="fc-muted">{t('capture.consent.rights')}</p>
          {error && (
            <p className="fc-error" role="alert">
              {t(error)}
            </p>
          )}
          <div className="fc-actions">
            <Button variant="nacre" loading={asking} onClick={() => void askConsent()}>
              {t('capture.consent.accept')}
            </Button>
            {onCancel && (
              <Button variant="ghost" onClick={onCancel}>
                {t('capture.consent.decline')}
              </Button>
            )}
          </div>
        </GlassPanel>
      )}

      {/* The camera stage stays mounted (the engine is attached to it) and is shown only in the camera step. */}
      <section
        className={cx('fc-camera', step !== 'camera' && 'fc-camera--hidden')}
        aria-label={t('capture.camera.a11y')}
      >
        <div className="fc-stage" ref={stageRef}>
          <video ref={videoRef} className="fc-video" muted playsInline aria-hidden="true" />
          <canvas ref={canvasRef} className="fc-canvas" aria-hidden="true" />
          <div className={cx('fc-oval', allPass && 'fc-oval--ok')} aria-hidden="true" />
          {flash && (
            <div className="fc-flash" role="status">
              <Icon icon={CheckCircle} size={28} weight="fill" />
              {t('capture.captured', { view: t(VIEW_KEY[flash]) })}
            </div>
          )}
          {step === 'camera' && session.phase === 'idle' && (
            <div className="fc-stage__center">
              <Button
                variant="nacre"
                leadingIcon={<Icon icon={Camera} />}
                onClick={() => void engine.start()}
              >
                {t('camera.start')}
              </Button>
            </div>
          )}
          {session.phase === 'starting' && (
            <div className="fc-stage__center">
              <Spinner label={t('camera.starting')} />
            </div>
          )}
          {live && session.trackerLoading && (
            <div className="fc-stage__center">
              <span className="fc-hint">
                <Spinner size={14} label={null} /> {t('camera.loadingTracker')}
              </span>
            </div>
          )}
          {cameraUnavailable && engine.platform && session.error && (
            <div className="fc-stage__center fc-stage__center--solid">
              <CameraProblem
                kind={session.error}
                platform={engine.platform}
                onRetry={() => void engine.start()}
                alternative={
                  <Button
                    variant="ghost"
                    leadingIcon={<Icon icon={ImageSquare} />}
                    onClick={() => setStep('review')}
                  >
                    {t('capture.file.useExisting')}
                  </Button>
                }
              />
            </div>
          )}
          {live && session.trackerFailed && (
            <div className="fc-stage__center fc-stage__center--solid">
              <p className="fc-muted">{t('camera.trackerFailed')}</p>
              <Button variant="ghost" size="sm" onClick={() => engine.retryTracker()}>
                {t('camera.retry')}
              </Button>
            </div>
          )}
        </div>

        <div className="fc-status">
          <p className="fc-percent" aria-label={t('capture.progress', { percent: holdPercent })}>
            {holdPercent}%
          </p>
          <p className="fc-guide" aria-live="polite">
            {view && live && evaluation ? t(evaluation.guidance) : view ? t(VIEW_KEY[view.id]) : ''}
          </p>
          {view && (
            <p className="fc-muted">
              {t('capture.step', { n: plan.findIndex((v) => v.id === view.id) + 1, total })} ·{' '}
              {t(VIEW_KEY[view.id])}
              {!view.required && ` · ${t('capture.optional')}`}
            </p>
          )}
        </div>

        <ul className="fc-chips" aria-label={t('capture.checks')}>
          <li className={cx('fc-chip', checkOk('light') && 'fc-chip--ok')}>
            <Icon icon={checkOk('light') ? CheckCircle : Circle} size={14} />
            {t('capture.chip.light')}
          </li>
          <li className={cx('fc-chip', checkOk('distance') && snap.distanceCm !== null && 'fc-chip--ok')}>
            <Icon icon={checkOk('distance') && snap.distanceCm !== null ? CheckCircle : Circle} size={14} />
            {snap.distanceCm !== null
              ? t('capture.chip.distance', { cm: Math.round(snap.distanceCm) })
              : t('capture.chip.distanceUnknown')}
          </li>
          <li className={cx('fc-chip', checkOk('expression') && 'fc-chip--ok')}>
            <Icon icon={checkOk('expression') ? CheckCircle : Circle} size={14} />
            {t(EXPRESSION_CHIP[view?.expression ?? 'neutral'])}
          </li>
        </ul>

        <div className="fc-controls">
          <div className="fc-controls__side">
            {view && !view.required && (
              <Button variant="quiet" size="sm" onClick={skip}>
                {t('capture.skip')}
              </Button>
            )}
          </div>
          <button
            type="button"
            className="fc-shutter"
            disabled={!allPass || !view || snap.capturing || flash !== null}
            onClick={() => engine.shutter()}
            aria-label={
              view ? t('capture.shutter', { view: t(VIEW_KEY[view.id]) }) : t('capture.shutterGeneric')
            }
          >
            <span className="fc-shutter__inner" />
          </button>
          <div className="fc-controls__side fc-controls__side--end">
            {(onCancel || taken > 0) && (
              <Button
                variant="quiet"
                size="sm"
                onClick={() => (taken > 0 ? setStep('review') : onCancel?.())}
              >
                {taken > 0 ? t('capture.toReview') : t('capture.cancel')}
              </Button>
            )}
          </div>
        </div>
        {live && view && !allPass && snap.tracking && (
          <Button
            variant="quiet"
            size="sm"
            className="fc-override"
            disabled={snap.capturing || flash !== null}
            onClick={() => engine.shutter()}
          >
            {t('capture.override')}
          </Button>
        )}
        {mode === 'reconstruction' && (
          <div className="fc-mode" role="group" aria-label={t('capture.mode.a11y')}>
            <span className="fc-mode__on">{t('capture.mode.photos')}</span>
          </div>
        )}
        <p className="fc-privacy">{t('camera.privacy')}</p>
      </section>

      {step === 'review' && (
        <section className="fc-review" aria-labelledby={`${baseId}-review`}>
          <h3 id={`${baseId}-review`} className="fc-review__title">
            {t('capture.review.title')}
          </h3>
          {mode === 'reconstruction' && <p className="fc-muted">{t('capture.review.estimatedNote')}</p>}
          <ul className="fc-grid">
            {plan.map((v) => {
              const s = shots[v.id];
              const gate = gateFor(v.id);
              return (
                <li key={v.id} className="fc-tile">
                  <div className="fc-tile__media">
                    {s ? (
                      // Local object URL of the photo just taken; next/image cannot optimise blob: URLs.
                      // eslint-disable-next-line @next/next/no-img-element
                      <img src={s.url} alt={t('capture.review.photoAlt', { view: t(VIEW_KEY[v.id]) })} />
                    ) : (
                      <span className="fc-tile__empty">
                        {skipped.has(v.id)
                          ? t('capture.review.skipped')
                          : v.required
                            ? t('capture.review.missing')
                            : t('capture.optional')}
                      </span>
                    )}
                  </div>
                  <div className="fc-tile__body">
                    <p className="fc-tile__name">
                      {t(VIEW_KEY[v.id])}
                      {v.required && <span className="fc-required"> · {t('capture.required')}</span>}
                    </p>
                    <div className="fc-tile__pills">
                      {s?.photo.deviceChecks.outOfStandard && (
                        <Pill tone="warn" size="sm">
                          {t('capture.review.outOfStandard')}
                        </Pill>
                      )}
                      {s?.photo.deviceChecks.source === 'file' && (
                        <Pill tone="line" size="sm">
                          {t('capture.review.fromFile')}
                        </Pill>
                      )}
                      {gate && !dirty && (
                        <Pill
                          tone={gate.passed ? 'ok' : 'err'}
                          size="sm"
                          icon={<Icon icon={gate.passed ? CheckCircle : WarningCircle} size={12} />}
                        >
                          {gate.passed ? t('capture.gate.passed') : t('capture.gate.failed')}
                        </Pill>
                      )}
                    </div>
                    {gate && !gate.passed && !dirty && (
                      <ul className="fc-gate">
                        {gate.checks
                          .filter((c) => !c.ok)
                          .map((c) => (
                            <li key={c.id}>{c.message}</li>
                          ))}
                      </ul>
                    )}
                    <div className="fc-tile__actions">
                      <Button
                        variant={gate && !gate.passed ? 'primary' : 'ghost'}
                        size="sm"
                        leadingIcon={<Icon icon={Camera} />}
                        onClick={() => retake(v.id)}
                      >
                        {s ? t('capture.review.retake') : t('capture.review.take')}
                      </Button>
                      <Button
                        variant="quiet"
                        size="sm"
                        loading={fileBusy === v.id}
                        leadingIcon={<Icon icon={ImageSquare} />}
                        onClick={() => chooseFile(v.id)}
                      >
                        {t('capture.file.choose')}
                      </Button>
                    </div>
                  </div>
                </li>
              );
            })}
          </ul>
          {mode === 'standardized' && !withExpressions && (
            <Button variant="ghost" size="sm" onClick={addExpressions}>
              {t('capture.review.addExpressions')}
            </Button>
          )}
          {error && (
            <p className="fc-error" role="alert">
              {t(error)}
            </p>
          )}
          {submitted && progress && !dirty && (
            <div className="fc-upload" role="status">
              <p className="fc-upload__label">{progress.label}</p>
              <ProgressBar
                value={Math.round(progress.fraction * 100)}
                max={100}
                aria-label={progress.label}
              />
            </div>
          )}
          <div className="fc-actions">
            <Button variant="nacre" disabled={!ready || (submitted && !dirty)} onClick={submit}>
              {submitted ? t('capture.review.resubmit') : t('capture.review.submit')}
            </Button>
            {onCancel && (
              <Button variant="ghost" onClick={onCancel}>
                {t('capture.cancel')}
              </Button>
            )}
          </div>
          {!ready && <p className="fc-muted">{t('capture.review.requiredMissing')}</p>}
        </section>
      )}

      <input
        ref={fileRef}
        type="file"
        accept="image/jpeg,image/png,image/webp,image/heic,image/heif"
        className="cam-visually-hidden"
        tabIndex={-1}
        aria-hidden="true"
        onChange={(e) => void onFile(e.target.files?.[0])}
      />
    </Theme>
  );
}
