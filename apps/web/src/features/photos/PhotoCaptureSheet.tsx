'use client';

import { Button, EmptyState, Icon, Pill, ProgressBar, Skeleton } from '@af/ui';
import { ArrowRight, CheckCircle, ScanSmiley, ShieldCheck, UploadSimple } from '@af/ui/icons';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { RouteSheet, useOverlay } from '@/components/overlay/RouteOverlay';
import { EngineLoading } from '@/components/EngineLoading';
import { decodeFile, jpegFromBitmap } from '@/features/face-capture/photo';
import { apiUploadTransport, uploadBlob } from '@/features/face3d/upload';
import { hasValidConsent, recordConsents } from '@/features/face3d/pages/consents';
import { useApi } from '@/lib/api/client';
import { useApp } from '@/lib/app-context';
import { clientOnly } from '@/lib/lazy';
import { sessionFailure } from '../sessions/errors';
import { CAPTURE_SLOTS, filledSlots, guidedCaptureHref, missingRequiredSlots, nextSlot, slotKey, type CaptureSlot } from './logic';
import { CaptureGuide } from './CaptureGuide';
import type { Photo } from './types';
import type { Patient } from '../patients/types';
import './photos.css';

// The camera is browser-only and loaded after the sheet is interactive (first-load budget).
const CameraShot = clientOnly(() => import('./CameraShot').then((m) => m.default), () => <EngineLoading height={320} />);

interface Shot {
  readonly blob: Blob;
  readonly width: number;
  readonly height: number;
  readonly source: 'camera' | 'file';
  readonly takenAt: string;
}

/**
 * Standardized photos (`/pacientes/<id>/fotos/nova?sessao=`): the patient's photo consent first (recorded
 * once they agree on screen), then the standard sequence — front, 45° left and right, profiles and
 * expressions — each with its framing guide, from the camera or a file, uploaded through the encrypted file
 * pipeline (EXIF and location removed, virus-scanned) and linked to the session.
 */
export function PhotoCaptureSheet({ mode, patientId, sessionId }: { mode: 'intercepted' | 'page'; patientId: string; sessionId: string | null }) {
  const { t } = useApp();
  const parentHref = sessionId ? `/sessoes/${sessionId}` : `/pacientes/${patientId}?aba=fotos`;
  return (
    <RouteSheet mode={mode} parentHref={parentHref} size="xl" eyebrow={t('photos.capture.eyebrow')} title={t('photos.capture.title')} description={t('photos.capture.description')}>
      <CaptureFlow patientId={patientId} sessionId={sessionId} />
    </RouteSheet>
  );
}

function CaptureFlow({ patientId, sessionId }: { patientId: string; sessionId: string | null }) {
  const { t, can } = useApp();
  const { call } = useApi();
  const overlay = useOverlay();
  const [patient, setPatient] = useState<Patient | null | 'failed'>(null);
  const [photos, setPhotos] = useState<Photo[]>([]);
  const [active, setActive] = useState<CaptureSlot>(CAPTURE_SLOTS[0]!);
  const [shot, setShot] = useState<Shot | null>(null);
  const [progress, setProgress] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [consenting, setConsenting] = useState(false);
  const [saved, setSaved] = useState(0);
  const file = useRef<HTMLInputElement>(null);

  const loadPatient = useCallback(
    () =>
      call((api) => api.GET('/patients/{patientId}', { params: { path: { patientId } } })).then(
        (p) => setPatient(p),
        () => setPatient('failed'),
      ),
    [call, patientId],
  );
  useEffect(() => {
    void loadPatient();
  }, [loadPatient]);
  useEffect(() => {
    if (!sessionId) return;
    let live = true;
    call((api) => api.GET('/patients/{patientId}/photos', { params: { path: { patientId }, query: { sessionId, kind: 'standardized', includeProcessing: true, limit: 60 } } })).then(
      (r) => {
        if (!live) return;
        setPhotos(r.items);
        const next = nextSlot(filledSlots(r.items));
        if (next) setActive(next);
      },
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [call, patientId, sessionId]);

  const filled = useMemo(() => filledSlots(photos), [photos]);
  const byId = useMemo(() => new Map(photos.map((p) => [p.id, p])), [photos]);
  const missing = missingRequiredSlots(filled);

  if (patient === null) return <Skeleton height={360} />;
  if (patient === 'failed') return <EmptyState size="compact" title={t('photos.loadFailed')} />;
  if (!can('patients.photo.create')) return <EmptyState size="compact" title={t('photos.capture.noAccess')} />;

  if (!hasValidConsent(patient.consents, 'photo_capture')) {
    const allowed = can('patients.consent.record');
    return (
      <section className="photo-consent" aria-labelledby="photo-consent-title">
        <h3 id="photo-consent-title" className="session-card__title">
          <Icon icon={ShieldCheck} /> {t('capture.consent.title')}
        </h3>
        <p>{t('capture.consent.body.standardized')}</p>
        <p className="muted small">{t('capture.consent.rights')}</p>
        {!allowed && <p className="af-error-text">{t('photos.consent.noPermission')}</p>}
        {error && (
          <p className="af-error-text" role="alert">
            {error}
          </p>
        )}
        <div className="session-card__actions">
          <Button variant="ghost" onClick={() => overlay.close()}>
            {t('capture.consent.decline')}
          </Button>
          <Button
            disabled={!allowed}
            loading={consenting}
            onClick={async () => {
              setConsenting(true);
              setError(null);
              try {
                await recordConsents(call, patientId, ['photo_capture'], sessionId);
                await loadPatient();
              } catch (e) {
                setError(sessionFailure(t, e) ?? t('photos.err.consent'));
              } finally {
                setConsenting(false);
              }
            }}
          >
            {t('photos.consent.accept')}
          </Button>
        </div>
      </section>
    );
  }

  const chooseFile = async (f: File | undefined) => {
    if (!f) return;
    setError(null);
    try {
      const bitmap = await decodeFile(f);
      try {
        const jpeg = await jpegFromBitmap(bitmap);
        setShot({ ...jpeg, source: 'file', takenAt: new Date().toISOString() });
      } finally {
        bitmap.close();
      }
    } catch {
      setError(t('photos.err.decode'));
    }
  };

  const keep = async () => {
    if (!shot) return;
    setError(null);
    setProgress(0);
    try {
      const object = await uploadBlob(
        shot.blob,
        {
          kind: 'patient_photo',
          patientId,
          sessionId,
          contentType: 'image/jpeg',
          metadata: { angle: active.angle, expression: active.expression, source: shot.source, purpose: 'standardized' },
          onProgress: (p) => setProgress(p.fraction),
        },
        apiUploadTransport(call),
      );
      const created = await call((api) =>
        api.POST('/patients/{patientId}/photos', {
          params: { path: { patientId } },
          body: {
            objectId: object.objectId,
            angle: active.angle,
            expression: active.expression,
            kind: 'standardized',
            ...(sessionId ? { sessionId } : {}),
            takenAt: shot.takenAt,
            capture: { guide: shot.source === 'camera' },
          },
        }),
      );
      const next = [created, ...photos];
      setPhotos(next);
      setSaved((n) => n + 1);
      setShot(null);
      const after = nextSlot(filledSlots(next));
      if (after) setActive(after);
    } catch (e) {
      setError(sessionFailure(t, e) ?? t('photos.err.upload'));
    } finally {
      setProgress(null);
    }
  };

  const fileButton = (
    <>
      <input
        ref={file}
        type="file"
        accept="image/jpeg,image/png,image/webp,image/heic,image/heif"
        className="visually-hidden"
        data-testid="photo-file"
        aria-label={t('photos.capture.fromFile')}
        onChange={(e) => {
          void chooseFile(e.target.files?.[0]);
          e.target.value = '';
        }}
      />
      <Button size="sm" variant="ghost" leadingIcon={<Icon icon={UploadSimple} />} onClick={() => file.current?.click()}>
        {t('photos.capture.fromFile')}
      </Button>
    </>
  );

  const slotLabel = (s: CaptureSlot) => (s.expression === 'neutral' ? t(`patients.angle.${s.angle}`) : t(`patients.expression.${s.expression}`));

  return (
    <div className="photo-capture">
      <div className="photo-capture__main">
        <header className="session-card__head">
          <h3 className="session-card__title">{t('photos.capture.slot', { slot: slotLabel(active) })}</h3>
          <Pill size="sm" tone={active.need === 'required' ? 'ink' : 'line'}>
            {t(`photos.need.${active.need}`)}
          </Pill>
        </header>
        <p className="muted small">{t(`photos.hint.${active.expression === 'neutral' ? active.angle : active.expression}` as 'photos.hint.front')}</p>
        {shot ? (
          <div className="photo-preview">
            <div className="photo-camera__frame">
              <ShotImage blob={shot.blob} alt={t('photos.capture.previewAlt', { slot: slotLabel(active) })} />
              <CaptureGuide angle={active.angle} />
            </div>
            {progress !== null && <ProgressBar value={Math.round(progress * 100)} aria-label={t('photos.capture.uploading')} valueText={`${Math.round(progress * 100)}%`} />}
            <div className="session-card__actions">
              <Button variant="ghost" disabled={progress !== null} onClick={() => setShot(null)}>
                {t('photos.capture.retake')}
              </Button>
              <Button loading={progress !== null} onClick={() => void keep()}>
                {t('photos.capture.keep')}
              </Button>
            </div>
          </div>
        ) : (
          <CameraShot angle={active.angle} onShot={(s) => setShot({ ...s, source: 'camera', takenAt: new Date().toISOString() })} alternative={fileButton} />
        )}
        {shot && <div className="photo-capture__alt">{fileButton}</div>}
        {error && (
          <p className="af-error-text" role="alert">
            {error}
          </p>
        )}
      </div>

      <aside className="photo-capture__aside" aria-label={t('photos.capture.sequence')}>
        <ol className="photo-slots">
          {CAPTURE_SLOTS.map((s) => {
            const id = filled.get(slotKey(s));
            const p = id ? byId.get(id) : undefined;
            const current = slotKey(s) === slotKey(active);
            return (
              <li key={slotKey(s)}>
                <button type="button" className={`photo-slot${current ? ' photo-slot--active' : ''}${p ? ' photo-slot--done' : ''}`} aria-current={current ? 'step' : undefined} onClick={() => (setActive(s), setShot(null))}>
                  {p?.status === 'available' && p.thumbnailUrl ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={p.thumbnailUrl} alt="" width={40} height={50} loading="lazy" referrerPolicy="no-referrer" />
                  ) : (
                    <span className="photo-slot__icon">{p ? <Icon icon={CheckCircle} /> : null}</span>
                  )}
                  <span className="photo-slot__label">{slotLabel(s)}</span>
                  <span className="muted small">{p ? t(`patients.photos.status.${p.status}`) : t(`photos.need.${s.need}`)}</span>
                </button>
              </li>
            );
          })}
        </ol>
        <Button size="sm" variant="nacre" fullWidth leadingIcon={<Icon icon={ScanSmiley} />} href={guidedCaptureHref(patientId, sessionId)}>
          {t('photos.capture.guided')}
        </Button>
        <p className="muted small">{t('photos.capture.guidedHint')}</p>
        {missing.length > 0 && <p className="small session-warn">{t('photos.capture.missing', { list: missing.map(slotLabel).join(', ') })}</p>}
        <Button fullWidth trailingIcon={<Icon icon={ArrowRight} />} disabled={progress !== null} onClick={() => (saved > 0 ? overlay.closeAfterSave(t('photos.capture.saved', { n: saved })) : overlay.close())}>
          {t('photos.capture.done')}
        </Button>
      </aside>
    </div>
  );
}

function ShotImage({ blob, alt }: { blob: Blob; alt: string }) {
  const img = useRef<HTMLImageElement>(null);
  useEffect(() => {
    // A local object URL of the photo just taken, released when it is replaced or kept.
    const u = URL.createObjectURL(blob);
    if (img.current) img.current.src = u;
    return () => URL.revokeObjectURL(u);
  }, [blob]);
  // eslint-disable-next-line @next/next/no-img-element
  return <img ref={img} className="photo-camera__video" alt={alt} />;
}
