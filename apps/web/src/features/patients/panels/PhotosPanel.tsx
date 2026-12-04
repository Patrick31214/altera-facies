'use client';

import { Button, EmptyState, Icon, SegmentedControl, Skeleton, Toggle } from '@af/ui';
import { Camera, Images } from '@af/ui/icons';
import { useEffect, useState } from 'react';
import { useApi } from '@/lib/api/client';
import { useApp } from '@/lib/app-context';
import { photoCaptureHref, photoCompareHref } from '../../photos/logic';
import { PhotoThumb } from '../../photos/PhotoThumb';
import type { PanelProps } from '../PatientRecord';
import type { PatientPhoto } from '../types';
// Build 2: the patient portal (the standardized photos the patient sees)
import { PortalPhotoShareButton, usePortalPhotoShares } from '../../portal/PortalPhotoShare';

const KINDS = ['all', 'standardized', 'clinical', 'incident', 'document'] as const;
type Kind = (typeof KINDS)[number];

/**
 * Photos and 3D tab: the patient's photos by kind (each opens over the record), the archived ones to restore,
 * standardized capture, before/after, and the way into the Studio and Face AI.
 */
export function PhotosPanel({ patient }: PanelProps) {
  const { t, can } = useApp();
  const { call } = useApi();
  const [kind, setKind] = useState<Kind>('all');
  const [archived, setArchived] = useState(false);
  const key = `${kind}:${archived}`;
  const [loaded, setLoaded] = useState<{ key: string; items: PatientPhoto[] } | null>(null);
  const photos = loaded?.key === key ? loaded.items : null;
  const [cursor, setCursor] = useState<string | null>(null);
  const [denied, setDenied] = useState(false);
  const portalShares = usePortalPhotoShares(patient.id);

  const query = (c?: string) => ({ limit: 40, ...(kind === 'all' ? {} : { kind }), ...(archived ? { archived: 'true' as const } : {}), ...(c ? { cursor: c } : {}) });

  useEffect(() => {
    let live = true;
    const k = `${kind}:${archived}`;
    call((api) =>
      api.GET('/patients/{patientId}/photos', {
        params: { path: { patientId: patient.id }, query: { limit: 40, ...(kind === 'all' ? {} : { kind }), ...(archived ? { archived: 'true' as const } : {}) } },
      }),
    ).then(
      (r) => {
        if (!live) return;
        setLoaded({ key: k, items: r.items });
        setCursor(r.nextCursor);
      },
      () => live && (setLoaded({ key: k, items: [] }), setDenied(true)),
    );
    return () => {
      live = false;
    };
  }, [call, patient.id, kind, archived]);

  const more = async () => {
    if (!cursor) return;
    const r = await call((api) => api.GET('/patients/{patientId}/photos', { params: { path: { patientId: patient.id }, query: query(cursor) } }));
    setLoaded((p) => ({ key, items: [...(p?.key === key ? p.items : []), ...r.items] }));
    setCursor(r.nextCursor);
  };

  return (
    <div className="patient-stack">
      <div className="patient-actions-row">
        {can('patients.photo.create') && !patient.archived && (
          <Button size="sm" leadingIcon={<Icon icon={Camera} />} href={photoCaptureHref(patient.id)}>
            {t('patients.photos.capture')}
          </Button>
        )}
        <Button size="sm" variant="ghost" leadingIcon={<Icon icon={Images} />} href={photoCompareHref(patient.id, null, null)}>
          {t('photos.compare.open')}
        </Button>
        <Button size="sm" variant="ghost" href={`/estudio-3d/${patient.id}`}>
          {t('patients.photos.studio')}
        </Button>
        <Button size="sm" variant="ghost" href={`/face-ai/${patient.id}`}>
          {t('patients.photos.faceAi')}
        </Button>
      </div>
      <div className="patient-actions-row">
        <SegmentedControl
          size="sm"
          aria-label={t('patients.photos.kind')}
          options={KINDS.map((k) => ({ value: k, label: t(`patients.photos.kind.${k}`) }))}
          value={kind}
          onValueChange={setKind}
        />
        {can('patients.photo.archive') && (
          <label className="patients-toggle">
            <Toggle size="sm" checked={archived} onCheckedChange={setArchived} aria-label={t('photos.showArchived')} />
            <span aria-hidden="true">{t('photos.showArchived')}</span>
          </label>
        )}
      </div>
      {photos === null ? (
        <Skeleton height={180} />
      ) : photos.length === 0 ? (
        <EmptyState size="compact" title={denied ? t('patients.photos.noAccess') : archived ? t('photos.archivedEmpty') : t('patients.photos.empty')} />
      ) : (
        <ul className="patient-photos">
          {photos.map((p) => (
            <li key={p.id}>
              <PhotoThumb photo={p} patientId={patient.id} />
              {p.kind === 'standardized' && p.status === 'available' && !archived && <PortalPhotoShareButton photoId={p.id} shares={portalShares} />}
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
