'use client';

import { Button, Icon, useToast } from '@af/ui';
import { Check } from '@af/ui/icons';
import { useCallback, useEffect, useState } from 'react';
import { useApi } from '@/lib/api/client';
import { useApp } from '@/lib/app-context';
import { ReasonModal } from '../founder/ReasonModal';

/**
 * Which standardized photos the patient sees in the portal ("Minha evolução"). Only those the
 * clinic chooses are shown; stopping needs a reason (audited) and can be undone.
 */
export function usePortalPhotoShares(patientId: string) {
  const { can } = useApp();
  const { call } = useApi();
  const [shared, setShared] = useState<ReadonlySet<string> | null>(null);
  const allowed = can('portal.access.read');

  useEffect(() => {
    if (!allowed) return;
    let live = true;
    call((api) => api.GET('/patients/{patientId}/portal/photos', { params: { path: { patientId } } })).then(
      (r) => live && setShared(new Set(r.items.map((i) => i.photoId))),
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [allowed, call, patientId]);

  const share = useCallback(
    async (photoId: string) => {
      await call((api) => api.POST('/patients/{patientId}/portal/photos/share', { params: { path: { patientId } }, body: { photoIds: [photoId] } }));
      setShared((s) => new Set([...(s ?? []), photoId]));
    },
    [call, patientId],
  );

  const unshare = useCallback(
    async (photoId: string, reason: string) => {
      await call((api) => api.POST('/patients/{patientId}/portal/photos/{photoId}/unshare', { params: { path: { patientId, photoId } }, body: { reason } }));
      setShared((s) => new Set([...(s ?? [])].filter((id) => id !== photoId)));
    },
    [call, patientId],
  );

  return { shared, share, unshare, canShare: can('portal.photo.share') };
}

export function PortalPhotoShareButton({ photoId, shares }: { photoId: string; shares: ReturnType<typeof usePortalPhotoShares> }) {
  const { t } = useApp();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [asking, setAsking] = useState(false);
  if (!shares.shared) return null;
  const isShared = shares.shared.has(photoId);
  if (!shares.canShare) return isShared ? <span className="muted small">{t('portal.photos.shared')}</span> : null;

  const share = async () => {
    setBusy(true);
    try {
      await shares.share(photoId);
      toast.success(t('portal.photos.sharedToast'));
    } catch {
      toast.error();
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      {isShared ? (
        <Button size="sm" variant="quiet" leadingIcon={<Icon icon={Check} size={14} />} onClick={() => setAsking(true)} aria-label={`${t('portal.photos.shared')} · ${t('portal.photos.unshare')}`}>
          {t('portal.photos.shared')}
        </Button>
      ) : (
        <Button size="sm" variant="ghost" loading={busy} onClick={() => void share()}>
          {t('portal.photos.share')}
        </Button>
      )}
      <ReasonModal
        open={asking}
        onOpenChange={setAsking}
        title={t('portal.photos.unshareTitle')}
        description={t('portal.photos.unshareBody')}
        confirmLabel={t('portal.photos.unshare')}
        onConfirm={async (reason) => {
          await shares.unshare(photoId, reason);
          toast.success(t('portal.photos.unsharedToast'));
        }}
      />
    </>
  );
}
