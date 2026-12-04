'use client';

import { Button, EmptyState, Icon, Pill, Skeleton } from '@af/ui';
import { Archive, ArrowCounterClockwise, ArrowSquareOut } from '@af/ui/icons';
import { useEffect, useState } from 'react';
import { RouteSheet, useOverlay } from '@/components/overlay/RouteOverlay';
import { useApi } from '@/lib/api/client';
import { useApp } from '@/lib/app-context';
import { ReasonModal } from '../founder/ReasonModal';
import { useFmt } from '../founder/shared';
import { sessionFailure } from '../sessions/errors';
import { sessionHref } from '../sessions/types';
import { photoCompareHref } from './logic';
import type { Photo } from './types';
import './photos.css';

/**
 * One photo (`/pacientes/<id>/fotos/<photoId>`): full size from a signed, short-lived URL, what it shows and
 * when, its session, and archiving with a reason (never deleted; restorable from the archived list).
 */
export function PhotoViewerSheet({ mode, patientId, photoId }: { mode: 'intercepted' | 'page'; patientId: string; photoId: string }) {
  const { t } = useApp();
  return (
    <RouteSheet mode={mode} parentHref={`/pacientes/${patientId}?aba=fotos`} size="lg" eyebrow={t('photos.viewer.eyebrow')} title={t('photos.viewer.title')}>
      <Viewer patientId={patientId} photoId={photoId} />
    </RouteSheet>
  );
}

function Viewer({ patientId, photoId }: { patientId: string; photoId: string }) {
  const { t, can } = useApp();
  const { call } = useApi();
  const fmt = useFmt();
  const overlay = useOverlay();
  const [photo, setPhoto] = useState<Photo | null | 'failed'>(null);
  const [archiving, setArchiving] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    call((api) => api.GET('/patients/{patientId}/photos/{photoId}', { params: { path: { patientId, photoId } } })).then(
      (p) => live && setPhoto(p),
      () => live && setPhoto('failed'),
    );
    return () => {
      live = false;
    };
  }, [call, patientId, photoId]);

  if (photo === null) return <Skeleton height={480} />;
  if (photo === 'failed') return <EmptyState size="compact" title={t('photos.viewer.notFound')} />;

  const what = `${t(`patients.angle.${photo.angle}`)} · ${t(`patients.expression.${photo.expression}`)}`;
  const restore = async () => {
    setBusy(true);
    setError(null);
    try {
      await call((api) => api.POST('/patients/{patientId}/photos/{photoId}/restore', { params: { path: { patientId, photoId } }, body: {} }));
      overlay.closeAfterSave(t('photos.restore.done'));
    } catch (e) {
      setError(sessionFailure(t, e) ?? t('photos.err.generic'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="photo-viewer">
      <figure className="photo-viewer__figure">
        {photo.status === 'available' ? (
          // Signed, short-lived URL of the encrypted file store (served `private`): not optimisable by next/image.
          // eslint-disable-next-line @next/next/no-img-element
          <img src={photo.url} alt={t('patients.photos.alt', { angle: what, date: fmt.date(photo.takenAt) })} referrerPolicy="no-referrer" decoding="async" width={photo.width ?? undefined} height={photo.height ?? undefined} />
        ) : (
          <span className="photo-thumb__state">{t(`patients.photos.status.${photo.status}`)}</span>
        )}
      </figure>
      <dl className="photo-viewer__meta">
        <div>
          <dt>{t('photos.viewer.what')}</dt>
          <dd>{what}</dd>
        </div>
        <div>
          <dt>{t('photos.viewer.kind')}</dt>
          <dd>{t(`patients.photos.kind.${photo.kind}`)}</dd>
        </div>
        <div>
          <dt>{t('photos.viewer.taken')}</dt>
          <dd>{fmt.dateTime(photo.takenAt)}</dd>
        </div>
        <div>
          <dt>{t('photos.viewer.status')}</dt>
          <dd>
            <Pill size="sm" tone={photo.status === 'available' ? 'ok' : photo.status === 'processing' ? 'neutral' : 'err'}>
              {t(`patients.photos.status.${photo.status}`)}
            </Pill>
          </dd>
        </div>
        {photo.archivedAt && (
          <div>
            <dt>{t('photos.archived')}</dt>
            <dd>
              {fmt.dateTime(photo.archivedAt)}
              {photo.archiveReason ? ` · ${photo.archiveReason}` : ''}
            </dd>
          </div>
        )}
      </dl>
      {error && (
        <p className="af-error-text" role="alert">
          {error}
        </p>
      )}
      <div className="session-links">
        {photo.sessionId && can('clinical.session.read') && (
          <Button size="sm" variant="ghost" leadingIcon={<Icon icon={ArrowSquareOut} />} href={sessionHref(photo.sessionId)}>
            {t('photos.viewer.openSession')}
          </Button>
        )}
        {photo.sessionId && !photo.archivedAt && (
          <Button size="sm" variant="ghost" href={photoCompareHref(patientId, null, photo.sessionId)}>
            {t('photos.compare.open')}
          </Button>
        )}
        {can('patients.photo.archive') &&
          (photo.archivedAt ? (
            <Button size="sm" leadingIcon={<Icon icon={ArrowCounterClockwise} />} loading={busy} onClick={() => void restore()}>
              {t('photos.restore.action')}
            </Button>
          ) : (
            <Button size="sm" variant="danger" leadingIcon={<Icon icon={Archive} />} onClick={() => setArchiving(true)}>
              {t('photos.archive.action')}
            </Button>
          ))}
      </div>
      <ReasonModal
        open={archiving}
        onOpenChange={setArchiving}
        title={t('photos.archive.title')}
        description={t('photos.archive.description')}
        confirmLabel={t('photos.archive.action')}
        danger
        onConfirm={async (reason) => {
          await call((api) => api.POST('/patients/{patientId}/photos/{photoId}/archive', { params: { path: { patientId, photoId } }, body: { reason } }));
          setArchiving(false);
          overlay.closeAfterSave(t('photos.archive.done'));
        }}
      />
    </div>
  );
}
