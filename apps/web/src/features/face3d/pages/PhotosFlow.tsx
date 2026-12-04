'use client';

import { clientOnly } from '@/lib/lazy';
import { EngineLoading } from '@/components/EngineLoading';
import { Button, EstimatedBadge, Icon, ProgressBar } from '@af/ui';
import { ArrowRight, Cube, ShieldCheck, X } from '@af/ui/icons';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { CaptureProgress, CaptureView, CapturedPhoto, ServerGateResult } from '@/features/face-capture';
import { useApi } from '@/lib/api/client';
import { useApp } from '@/lib/app-context';
import { money } from '@/features/founder/format';
import { apiUploadTransport, uploadBlob, type UploadSession } from '../upload';
import { ActionError } from './ActionError';
import { hasValidConsent, missingConsents, recordConsents, type ConsentPurpose, type ConsentRow } from './consents';
import { FaceConsentCard } from './FaceConsentCard';
import { confirmedPrice, priceInForce, priceText as describePrice, readyPrice, UNKNOWN_PRICE, type PriceState } from './price';
import { gateFromChecks, photosReady, reconstructionPhotos, VIEW_PHOTO } from './photoFlow';
import { reconstructionActive, stageKey } from './studioData';
import { useFace3dEvents } from './useFace3dEvents';
import './pages.css';

// Client-only engine (camera, WebGL): loaded after the page is interactive (first-load budget).
const FaceCapture = clientOnly(() => import('@/features/face-capture').then((m) => m.FaceCapture), () => <EngineLoading height="100%" />);

export interface PhotosFlowProps {
  /** reconstruction: "3D estimado" from 1–3 photos; standardized: the clinical set with optional expressions. */
  readonly mode: 'reconstruction' | 'standardized';
  readonly patientId: string;
  /** "Helena Duarte · sessão 3". */
  readonly subtitle: string;
  readonly sessionId: string | null;
  /** The patient's consents (null when they could not be read: the capture asks and the server checks). */
  readonly consents: readonly ConsentRow[] | null;
  readonly can: {
    readonly consentRecord: boolean;
    readonly photoCheck: boolean;
    readonly reconstructionCreate: boolean;
    readonly reconstructionCancel: boolean;
  };
  readonly onCancel: () => void;
  /** Standardized photos saved, or the new 3D opened in the Studio (`href`). */
  readonly onDone: (message: string, href: string | null) => void;
}

/** The Studio focused on a new head (law 13: straight to it). */
export function studioHrefFor(patientId: string, reconstructionId: string, sessionId: string | null): string {
  return `/estudio-3d/${patientId}?rosto=patient_photos&reconstrucao=${reconstructionId}${sessionId ? `&sessao=${sessionId}` : ''}`;
}

type Phase =
  | { kind: 'capture' }
  | { kind: 'uploading'; fraction: number }
  | { kind: 'scanning' }
  | { kind: 'ready' }
  | { kind: 'checking' }
  | { kind: 'generating' }
  | { kind: 'processing'; id: string; state: string; stage: string | null; progress: number; cancelRequested: boolean }
  | { kind: 'succeeded'; id: string }
  | { kind: 'failed'; id: string; errorCode: string | null };

interface Stored {
  readonly blob: Blob;
  readonly photoId: string;
}

function abortReason(signal: AbortSignal): Error {
  return signal.reason instanceof Error ? signal.reason : new DOMException('Aborted', 'AbortError');
}

/** An error with an API-like code, shown with the same explanations as the API's. */
const failure = (code: string) => Object.assign(new Error(code), { code });

const SCAN_POLL_MS = 2000;
const SCAN_TIMEOUT_MS = 4 * 60 * 1000;
const CHECK_POLL_MS = 3000;
const RECON_POLL_MS = 10_000;

/**
 * The photo flows of the 3D modules (screen 6 on the web): consent (recorded after the patient agrees on screen),
 * the guided capture, resumable checksummed uploads with progress, the patient photo records, the security scan,
 * then — only on an explicit tap, each one costs — the Photo AI check per photo and, for the 3D, "Gerar 3D estimado"
 * with live progress. Everything here is labelled "3D estimado".
 */
export function PhotosFlow(props: PhotosFlowProps) {
  const { mode, patientId, sessionId, can } = props;
  const { t, locale } = useApp();
  const { call } = useApi();
  const transport = useMemo(() => apiUploadTransport(call), [call]);
  // Costs are shown before anyone taps (law 15): the clinic's current unit price of each paid step. A paid button
  // works only with its price on screen, and sends that price: the server refuses it if the price changed.
  const [prices, setPrices] = useState<{ check: PriceState; generate: PriceState }>({ check: UNKNOWN_PRICE, generate: UNKNOWN_PRICE });
  const loadPrices = useCallback(() => {
    if (can.photoCheck)
      void call((api) => api.GET('/face-ai/photo-checks/price')).then(
        (r) => setPrices((p) => ({ ...p, check: readyPrice(r.unitPrice) })),
        () => undefined,
      );
    if (mode === 'reconstruction' && can.reconstructionCreate)
      void call((api) => api.GET('/face3d/reconstructions/price')).then(
        (r) => setPrices((p) => ({ ...p, generate: readyPrice(r.unitPrice) })),
        () => undefined,
      );
  }, [call, can.photoCheck, can.reconstructionCreate, mode]);
  useEffect(loadPrices, [loadPrices]);
  const priceText = (price: PriceState, withPrice: 'face3dPages.photos.checkCostAmount' | 'face3dPages.photos.generateCostAmount', without: 'face3dPages.photos.checkCost' | 'face3dPages.photos.generateCost') =>
    describePrice(price, (p) => money(p.amountCents, locale, p.currency), {
      amount: (amount) => t(withPrice, { amount }),
      generic: t(without),
      unknown: `${t(without)} · ${t('face3dPages.price.unknown')}`,
    });
  const [askFaceConsent, setAskFaceConsent] = useState(false);
  const [phase, setPhase] = useState<Phase>({ kind: 'capture' });
  const [gate, setGate] = useState<ServerGateResult[] | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [ids, setIds] = useState<Partial<Record<CaptureView, string>>>({});
  const stored = useRef(new Map<CaptureView, Stored>());
  const resume = useRef(new Map<Blob, UploadSession>());
  const abort = useRef<AbortController | null>(null);
  const wake = useRef<() => void>(() => undefined);
  const watched = useRef<string | null>(null);
  const nextStep = useRef<HTMLHeadingElement>(null);

  const purposes: ConsentPurpose[] = mode === 'reconstruction' ? ['photo_capture', 'face_capture'] : ['photo_capture'];
  const [consents, setConsents] = useState(props.consents);
  const missing = consents ? missingConsents(consents, purposes) : purposes;

  useEffect(() => () => abort.current?.abort(), []);

  // Waits that end early when a realtime event says the thing they wait for changed.
  const sleep = useCallback((ms: number, signal: AbortSignal) => {
    return new Promise<void>((resolve, reject) => {
      const timer = setTimeout(done, ms);
      function done() {
        clearTimeout(timer);
        signal.removeEventListener('abort', stop);
        resolve();
      }
      function stop() {
        clearTimeout(timer);
        reject(abortReason(signal));
      }
      wake.current = done;
      signal.addEventListener('abort', stop, { once: true });
    });
  }, []);

  useFace3dEvents((e) => {
    if (e.type === 'face3d.analysis.finished' && e.patientId === patientId) wake.current();
    if ((e.type === 'face3d.reconstruction.progress' || e.type === 'face3d.reconstruction.finished') && e.reconstructionId === watched.current) {
      if (e.type === 'face3d.reconstruction.progress')
        setPhase((p) => (p.kind === 'processing' && p.id === e.reconstructionId ? { ...p, state: e.state, stage: e.stage, progress: e.progress } : p));
      wake.current();
    }
  });

  const fresh = () => {
    abort.current?.abort();
    const controller = new AbortController();
    abort.current = controller;
    return controller.signal;
  };

  // ------------------------------------------------------------------ consent
  const requestConsent = async (): Promise<boolean> => {
    setError(null);
    if (missing.length === 0) return true;
    if (!can.consentRecord) {
      setError({ code: 'consent_required' });
      return false;
    }
    try {
      await recordConsents(call, patientId, missing, sessionId);
      const now = new Date().toISOString();
      setConsents((prev) => [...(prev ?? []), ...missing.map((purpose) => ({ purpose, grantedAt: now, revokedAt: null }))]);
      return true;
    } catch (e) {
      setError(e);
      return false;
    }
  };

  // ------------------------------------------------------------------ upload, records, security scan
  const submit = async (photos: CapturedPhoto[]) => {
    const signal = fresh();
    setError(null);
    setGate(null);
    const changed = photos.filter((p) => stored.current.get(p.view)?.blob !== p.blob);
    const total = changed.reduce((n, p) => n + p.blob.size, 0) || 1;
    let done = 0;
    setPhase({ kind: 'uploading', fraction: 0 });
    try {
      for (const photo of changed) {
        const object = await uploadBlob(
          photo.blob,
          {
            kind: 'patient_photo',
            patientId,
            sessionId,
            contentType: 'image/jpeg',
            metadata: {
              view: photo.view,
              source: photo.deviceChecks.source,
              outOfStandard: String(photo.deviceChecks.outOfStandard),
              purpose: mode === 'reconstruction' ? 'face3d_estimated' : 'standardized',
            },
            signal,
            resume: resume.current.get(photo.blob) ?? null,
            onSession: (s) => resume.current.set(photo.blob, s),
            onProgress: (p) => setPhase({ kind: 'uploading', fraction: (done + p.fraction * photo.blob.size) / total }),
          },
          transport,
        );
        const spec = VIEW_PHOTO[photo.view];
        const distance = photo.deviceChecks.distanceCm;
        const created = await call((api) =>
          api.POST('/patients/{patientId}/photos', {
            params: { path: { patientId } },
            body: {
              objectId: object.objectId,
              angle: spec.angle,
              expression: spec.expression,
              kind: 'standardized',
              ...(sessionId ? { sessionId } : {}),
              takenAt: photo.takenAt,
              capture: {
                guide: photo.deviceChecks.source === 'camera',
                ...(distance !== null && distance >= 10 && distance <= 500 ? { distanceCm: Math.round(distance) } : {}),
              },
            },
          }),
        );
        stored.current.set(photo.view, { blob: photo.blob, photoId: created.id });
        resume.current.delete(photo.blob);
        done += photo.blob.size;
        setPhase({ kind: 'uploading', fraction: done / total });
      }
      // Views the person removed (skipped after a retake) are no longer part of the set.
      for (const view of [...stored.current.keys()]) if (!photos.some((p) => p.view === view)) stored.current.delete(view);
      const current = Object.fromEntries([...stored.current].map(([v, s]) => [v, s.photoId])) as Partial<Record<CaptureView, string>>;
      setIds(current);

      // The server scans and processes each file before it can be used.
      setPhase({ kind: 'scanning' });
      const wanted = Object.values(current);
      const started = Date.now();
      for (;;) {
        const listed = await call((api) =>
          api.GET('/patients/{patientId}/photos', {
            params: { path: { patientId }, query: { kind: 'standardized', includeProcessing: true, limit: 50 } },
          }),
        );
        const state = photosReady(wanted, listed.items);
        if (state.refused.length > 0) throw failure('file_rejected');
        if (state.ready) break;
        if (Date.now() - started > SCAN_TIMEOUT_MS) throw failure('file_not_ready');
        await sleep(SCAN_POLL_MS, signal);
      }
      setPhase({ kind: 'ready' });
      requestAnimationFrame(() => nextStep.current?.focus());
    } catch (e) {
      setError(e);
      setPhase({ kind: 'capture' });
    }
  };

  // ------------------------------------------------------------------ Photo AI (explicit, costs)
  const check = async () => {
    const price = confirmedPrice(prices.check);
    if (price === undefined) return;
    // The check finds the face's landmarks (biometric data): the face consent first (the 3D flow asked it already).
    if (consents !== null && !hasValidConsent(consents, 'face_capture')) {
      setAskFaceConsent(true);
      return;
    }
    const signal = fresh();
    setError(null);
    setPhase({ kind: 'checking' });
    try {
      const photoIds = Object.values(ids);
      const ref = await call((api) =>
        api.POST('/patients/{patientId}/photo-checks', { params: { path: { patientId } }, body: { photoIds, confirmedPrice: price } }),
      );
      for (;;) {
        const r = await call((api) =>
          api.GET('/patients/{patientId}/photo-checks', { params: { path: { patientId }, query: { analysisId: ref.id } } }),
        );
        if (r.analysis?.state === 'succeeded') {
          const byPhoto = new Map(Object.entries(ids).map(([view, id]) => [id, view as CaptureView]));
          setGate(gateFromChecks(r.checks, byPhoto));
          break;
        }
        if (r.analysis?.state === 'failed') throw failure(r.analysis.errorCode ?? 'face_engine_unavailable');
        await sleep(CHECK_POLL_MS, signal);
      }
    } catch (e) {
      const inForce = priceInForce(e);
      if (inForce) setPrices((p) => ({ ...p, check: inForce }));
      if ((e as { code?: unknown } | null)?.code === 'consent_required') setAskFaceConsent(true);
      setError(e);
    } finally {
      setPhase((p) => (p.kind === 'checking' ? { kind: 'ready' } : p));
    }
  };

  // ------------------------------------------------------------------ 3D estimado (explicit, costs)
  const follow = async (id: string, signal: AbortSignal) => {
    for (;;) {
      await sleep(RECON_POLL_MS, signal);
      const r = await call((api) =>
        api.GET('/face3d/reconstructions/{reconstructionId}', { params: { path: { reconstructionId: id }, query: { include: 'none' } } }),
      );
      if (r.state === 'succeeded') return setPhase({ kind: 'succeeded', id });
      if (r.state === 'failed' || r.state === 'cancelled') return setPhase({ kind: 'failed', id, errorCode: r.state === 'cancelled' ? 'cancelled' : r.errorCode });
      setPhase((p) => (p.kind === 'processing' && p.id === id ? { ...p, state: r.state, stage: r.stage, progress: r.progress, cancelRequested: r.cancelRequestedAt !== null } : p));
    }
  };

  const generate = async () => {
    const photos = reconstructionPhotos(ids);
    const price = confirmedPrice(prices.generate);
    if (!photos || price === undefined) return;
    const signal = fresh();
    setError(null);
    setPhase({ kind: 'generating' });
    try {
      const r = await call((api) =>
        api.POST('/patients/{patientId}/reconstructions', {
          params: { path: { patientId } },
          body: { photos, ...(sessionId ? { sessionId } : {}), confirmedPrice: price },
        }),
      );
      watched.current = r.id;
      setPhase({ kind: 'processing', id: r.id, state: r.state, stage: r.stage, progress: r.progress, cancelRequested: false });
      await follow(r.id, signal);
    } catch (e) {
      const inForce = priceInForce(e);
      if (inForce) setPrices((p) => ({ ...p, generate: inForce }));
      setError(e);
      setPhase((p) => (p.kind === 'generating' ? { kind: 'ready' } : p));
    }
  };

  const cancel = async (id: string) => {
    setError(null);
    try {
      const r = await call((api) => api.POST('/face3d/reconstructions/{reconstructionId}/cancel', { params: { path: { reconstructionId: id } }, body: {} }));
      setPhase((p) => (p.kind === 'processing' ? { ...p, cancelRequested: true, state: r.state } : p));
      if (!reconstructionActive(r.state)) setPhase({ kind: 'failed', id, errorCode: 'cancelled' });
    } catch (e) {
      setError(e);
    }
  };

  // ------------------------------------------------------------------ view
  const progress: CaptureProgress | null =
    phase.kind === 'uploading'
      ? { stage: 'upload', fraction: phase.fraction, label: t('face3dPages.photos.uploading', { percent: Math.round(phase.fraction * 100) }) }
      : phase.kind === 'scanning'
        ? { stage: 'scan', fraction: 1, label: t('face3dPages.photos.scanning') }
        : phase.kind === 'checking'
          ? { stage: 'check', fraction: 1, label: t('face3dPages.photos.checking') }
          : phase.kind === 'processing'
            ? {
                stage: 'processing',
                fraction: phase.progress,
                label: t('face3dPages.photos.processing', { stage: t(stageKey(phase.state, phase.stage)), percent: Math.round(phase.progress * 100) }),
              }
            : null;
  const failedViews = gate?.filter((g) => !g.passed) ?? [];
  const uploaded = Object.keys(ids).length > 0 && phase.kind !== 'capture' && phase.kind !== 'uploading' && phase.kind !== 'scanning';

  return (
    <div className="f3p-flow">
      {mode === 'reconstruction' && <EstimatedBadge />}
      {uploaded && (
        <section className="f3p-step" aria-labelledby="f3p-next">
          <h3 id="f3p-next" ref={nextStep} tabIndex={-1} className="f3p-step__title">
            {phase.kind === 'succeeded'
              ? t('face3dPages.photos.readyTitle')
              : phase.kind === 'processing' || phase.kind === 'generating'
                ? t('face3dPages.photos.processingTitle')
                : t('face3dPages.photos.uploadedTitle', { count: Object.keys(ids).length })}
          </h3>

          {(phase.kind === 'ready' || phase.kind === 'checking') && (
            <>
              {can.photoCheck && (
                <div className="f3p-aside__actions">
                  <Button
                    variant="ghost"
                    loading={phase.kind === 'checking'}
                    disabled={prices.check.kind === 'unknown'}
                    leadingIcon={<Icon icon={ShieldCheck} />}
                    onClick={() => void check()}
                  >
                    {gate ? t('face3dPages.photos.checkAgain') : t('face3dPages.photos.check')}
                  </Button>
                  <span className="f3p-cost">{priceText(prices.check, 'face3dPages.photos.checkCostAmount', 'face3dPages.photos.checkCost')}</span>
                  {prices.check.kind === 'unknown' && (
                    <Button size="sm" variant="quiet" onClick={loadPrices}>
                      {t('face3dPages.price.retry')}
                    </Button>
                  )}
                </div>
              )}
              {askFaceConsent && consents !== null && !hasValidConsent(consents, 'face_capture') && (
                <FaceConsentCard
                  patientId={patientId}
                  sessionId={sessionId}
                  canRecord={can.consentRecord}
                  onRecorded={() => {
                    setConsents((prev) => [...(prev ?? []), { purpose: 'face_capture', grantedAt: new Date().toISOString(), revokedAt: null }]);
                    setAskFaceConsent(false);
                    setError(null);
                  }}
                />
              )}
              {gate && (
                <p className="f3p-muted" role="status">
                  {failedViews.length === 0 ? t('face3dPages.photos.gateOk') : t('face3dPages.photos.gateFailed', { count: failedViews.length })}
                </p>
              )}
            </>
          )}

          {mode === 'reconstruction' && (phase.kind === 'ready' || phase.kind === 'checking' || phase.kind === 'generating') && can.reconstructionCreate && (
            <div className="f3p-flow">
              <p className="f3p-muted">{t('face3dPages.photos.generateBody')}</p>
              <div className="f3p-aside__actions">
                <Button
                  variant="nacre"
                  loading={phase.kind === 'generating'}
                  disabled={phase.kind === 'checking' || !ids.front || prices.generate.kind === 'unknown'}
                  leadingIcon={<Icon icon={Cube} />}
                  onClick={() => void generate()}
                >
                  {failedViews.length > 0 ? t('face3dPages.photos.generateAnyway') : t('face3dPages.photos.generate')}
                </Button>
              </div>
              <p className="f3p-cost">
                {priceText(prices.generate, 'face3dPages.photos.generateCostAmount', 'face3dPages.photos.generateCost')}
                {prices.generate.kind === 'unknown' && (
                  <Button size="sm" variant="quiet" onClick={loadPrices}>
                    {t('face3dPages.price.retry')}
                  </Button>
                )}
              </p>
            </div>
          )}

          {mode === 'standardized' && (phase.kind === 'ready' || phase.kind === 'checking') && (
            <div className="f3p-aside__actions">
              <Button variant="nacre" disabled={phase.kind === 'checking'} trailingIcon={<Icon icon={ArrowRight} />} onClick={() => props.onDone(t('common.saved'), null)}>
                {t('face3dPages.photos.finish')}
              </Button>
            </div>
          )}

          {phase.kind === 'processing' && (
            <div className="f3p-progress" role="status" aria-live="polite">
              <div className="f3p-progress__row">
                <span>{phase.cancelRequested ? t('face3dPages.progress.cancelling') : t(stageKey(phase.state, phase.stage))}</span>
                <strong>{t('face3dPages.progress.percent', { value: Math.round(phase.progress * 100) })}</strong>
              </div>
              <ProgressBar value={Math.round(phase.progress * 100)} aria-label={t('face3dPages.photos.processingTitle')} />
              <p className="f3p-muted">{t('face3dPages.photos.processingBody')}</p>
              <div className="f3p-aside__actions">
                <Button variant="ghost" href={studioHrefFor(patientId, phase.id, sessionId)}>
                  {t('face3dPages.photos.backToStudio')}
                </Button>
                {can.reconstructionCancel && !phase.cancelRequested && (
                  <Button variant="ghost" leadingIcon={<Icon icon={X} />} onClick={() => void cancel(phase.id)}>
                    {t('face3dPages.progress.cancel')}
                  </Button>
                )}
              </div>
            </div>
          )}

          {phase.kind === 'succeeded' && (
            <div className="f3p-aside__actions">
              <Button variant="nacre" trailingIcon={<Icon icon={ArrowRight} />} onClick={() => props.onDone(t('face3dPages.progress.ready'), studioHrefFor(patientId, phase.id, sessionId))}>
                {t('face3dPages.photos.open')}
              </Button>
            </div>
          )}

          {phase.kind === 'failed' && (
            <p className="af-error-text" role="alert">
              {phase.errorCode === 'cancelled' ? t('face3dPages.photos.cancelled') : t('face3dPages.progress.lastFailed')}
              {phase.errorCode && phase.errorCode !== 'cancelled' ? ` (${phase.errorCode})` : ''}
            </p>
          )}
        </section>
      )}
      <ActionError error={error} />
      <FaceCapture
        mode={mode}
        includeExpressions={mode === 'standardized'}
        subtitle={props.subtitle}
        consent={{ granted: missing.length === 0, request: requestConsent }}
        onComplete={(photos) => void submit(photos)}
        serverGate={gate}
        progress={progress}
        onCancel={props.onCancel}
      />
    </div>
  );
}
