'use client';

import { Button, EmptyState, SegmentedControl, Skeleton } from '@af/ui';
import { useEffect, useState } from 'react';
import { useApi } from '@/lib/api/client';
import { useApp } from '@/lib/app-context';
import { useFmt } from '../../founder/shared';
import type { PanelProps } from '../PatientRecord';
import type { PatientPhoto } from '../types';
// Build 2: the patient portal (the standardized photos the patient sees)
import { PortalPhotoShareButton, usePortalPhotoShares } from '../../portal/PortalPhotoShare';

const KINDS = ['all', 'standardized', 'clinical', 'incident', 'document'] as const;
type Kind = (typeof KINDS)[number];

/** Photos and 3D tab: the patient's photos by kind, and the way into the Studio and Face AI. */
export function PhotosPanel({ patient }: PanelProps) {
  const { t, can } = useApp();
  const { call } = useApi();
  const fmt = useFmt();
  const [kind, setKind] = useState<Kind>('all');
  const [loaded, setLoaded] = useState<{ kind: Kind; items: PatientPhoto[] } | null>(null);
  const photos = loaded?.kind === kind ? loaded.items : null;
  const [cursor, setCursor] = useState<string | null>(null);
  const [denied, setDenied] = useState(false);
  const portalShares = usePortalPhotoShares(patient.id);

  useEffect(() => {
    let live = true;
    call((api) =>
      api.GET('/patients/{patientId}/photos', {
        params: { path: { patientId: patient.id }, query: { limit: 40, ...(kind === 'all' ? {} : { kind }) } },
      }),
    ).then(
      (r) => {
        if (!live) return;
        setLoaded({ kind, items: r.items });
        setCursor(r.nextCursor);
      },
      () => live && (setLoaded({ kind, items: [] }), setDenied(true)),
    );
    return () => {
      live = false;
    };
  }, [call, patient.id, kind]);

  const more = async () => {
    if (!cursor) return;
    const r = await call((api) =>
      api.GET('/patients/{patientId}/photos', {
        params: { path: { patientId: patient.id }, query: { limit: 40, cursor, ...(kind === 'all' ? {} : { kind }) } },
      }),
    );
    setLoaded((p) => ({ kind, items: [...(p?.kind === kind ? p.items : []), ...r.items] }));
    setCursor(r.nextCursor);
  };

  return (
    <div className="patient-stack">
      <div className="patient-actions-row">
        {can('patients.photo.create') && !patient.archived && (
          <Button size="sm" href={`/estudio-3d/${patient.id}/fotos`}>
            {t('patients.photos.capture')}
          </Button>
        )}
        <Button size="sm" variant="ghost" href={`/estudio-3d/${patient.id}`}>
          {t('patients.photos.studio')}
        </Button>
        <Button size="sm" variant="ghost" href={`/face-ai/${patient.id}`}>
          {t('patients.photos.faceAi')}
        </Button>
      </div>
      <SegmentedControl
        size="sm"
        aria-label={t('patients.photos.kind')}
        options={KINDS.map((k) => ({ value: k, label: t(`patients.photos.kind.${k}`) }))}
        value={kind}
        onValueChange={setKind}
      />
      {photos === null ? (
        <Skeleton height={180} />
      ) : photos.length === 0 ? (
        <EmptyState size="compact" title={denied ? t('patients.photos.noAccess') : t('patients.photos.empty')} />
      ) : (
        <ul className="patient-photos">
          {photos.map((p) => (
            <li key={p.id}>
              <a href={p.url} target="_blank" rel="noreferrer" className="patient-photo">
                {p.status === 'available' ? (
                  // Signed, short-lived URLs of the encrypted file store: not optimisable by next/image.
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={p.thumbnailUrl ?? p.url} alt={t('patients.photos.alt', { angle: t(`patients.angle.${p.angle}`), date: fmt.date(p.takenAt) })} loading="lazy" decoding="async" width={160} height={200} />
                ) : (
                  <span className="patient-photo__state">{t(`patients.photos.status.${p.status}`)}</span>
                )}
                <span className="small">
                  {t(`patients.angle.${p.angle}`)} · {t(`patients.expression.${p.expression}`)}
                </span>
                <span className="muted small">{fmt.date(p.takenAt)}</span>
              </a>
              {p.kind === 'standardized' && p.status === 'available' && <PortalPhotoShareButton photoId={p.id} shares={portalShares} />}
            </li>
          ))}
        </ul>
      )}
      {cursor && (
        <Button size="sm" variant="ghost" onClick={() => void more()}>
          {t('patients.loadMore')}
        </Button>
      )}
    </div>
  );
}
