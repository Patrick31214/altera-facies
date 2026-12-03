'use client';

import { Button, Icon, Skeleton } from '@af/ui';
import { Camera, Images } from '@af/ui/icons';
import { useEffect, useState } from 'react';
import { useApi } from '@/lib/api/client';
import { useApp } from '@/lib/app-context';
import { PhotoThumb } from '../photos/PhotoThumb';
import { photoCaptureHref, photoCompareHref } from '../photos/logic';
import type { Photo } from '../photos/types';
import type { Session } from './types';

/** The session's standardized photos, with the way into the guided capture and the before/after comparison. */
export function SessionPhotos({ session }: { session: Session }) {
  const { t, can } = useApp();
  const { call } = useApi();
  const [photos, setPhotos] = useState<Photo[] | null>(null);
  const patientId = session.patient.id;

  useEffect(() => {
    let live = true;
    call((api) => api.GET('/patients/{patientId}/photos', { params: { path: { patientId }, query: { sessionId: session.id, includeProcessing: true, limit: 30 } } })).then(
      (r) => live && setPhotos(r.items),
      () => live && setPhotos([]),
    );
    return () => {
      live = false;
    };
  }, [call, patientId, session.id]);

  return (
    <section className="session-card" aria-labelledby="session-photos-title">
      <header className="session-card__head">
        <h3 id="session-photos-title" className="session-card__title">
          <Icon icon={Images} /> {t('photos.session.title')}
        </h3>
        <div className="session-card__tools">
          {can('patients.photo.create') && session.status !== 'cancelled' && (
            <Button size="sm" leadingIcon={<Icon icon={Camera} />} href={photoCaptureHref(patientId, session.id)}>
              {t('photos.capture.open')}
            </Button>
          )}
          <Button size="sm" variant="ghost" href={photoCompareHref(patientId, null, session.id)}>
            {t('photos.compare.open')}
          </Button>
        </div>
      </header>
      {photos === null ? (
        <Skeleton height={96} />
      ) : photos.length === 0 ? (
        <p className="muted small">{t('photos.session.empty')}</p>
      ) : (
        <ul className="photo-strip">
          {photos.map((p) => (
            <li key={p.id}>
              <PhotoThumb photo={p} patientId={patientId} size="sm" />
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
