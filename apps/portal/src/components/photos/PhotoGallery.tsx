'use client';

import { Button, EmptyState, Icon, Sheet, useToast } from '@af/ui';
import { Images } from '@af/ui/icons';
import { useState } from 'react';
import { formatDate } from '@/lib/format';
import { mergeById } from '@/lib/lists';
import { useParamOverlay } from '@/lib/overlay';
import { errorText, usePatient, usePortal } from '@/lib/portal';

type Angle = 'front' | 'left_45' | 'right_45' | 'left_profile' | 'right_profile' | 'top' | 'bottom' | 'other';

interface Photo {
  readonly id: string;
  readonly takenAt: string;
  readonly angle: Angle;
  readonly url: string;
  readonly thumbnailUrl: string | null;
  readonly width: number | null;
  readonly height: number | null;
}

/**
 * The shared photos, newest first, as a grid; each opens over the page (`?foto=<id>`), and
 * closing returns to the same place in the grid (law 11).
 */
export function PhotoGallery({ first }: { first: { items: readonly Photo[]; nextCursor: string | null } }) {
  const { t, locale, call } = usePortal();
  const patient = usePatient();
  const toast = useToast();
  const viewer = useParamOverlay('foto');
  const [more, setMore] = useState<Photo[]>([]);
  const [cursor, setCursor] = useState(first.nextCursor);
  const [loading, setLoading] = useState(false);
  const photos = mergeById([...first.items, ...more]);
  const tz = patient.clinic.timeZone;
  const open = photos.find((p) => p.id === viewer.value) ?? null;

  const loadMore = async () => {
    if (!cursor) return;
    setLoading(true);
    try {
      const page = await call((api) => api.GET('/portal/patients/{patientId}/photos', { params: { path: { patientId: patient.patientId }, query: { cursor } } }));
      setMore((prev) => [...prev, ...page.items]);
      setCursor(page.nextCursor);
    } catch (error) {
      toast.error(errorText(t, error));
    } finally {
      setLoading(false);
    }
  };

  if (photos.length === 0) return <EmptyState icon={<Icon icon={Images} />} description={t('photos.none')} />;

  return (
    <>
      <ul className="photo-grid">
        {photos.map((p) => {
          const date = formatDate(p.takenAt, locale, tz);
          return (
            <li key={p.id}>
              <button type="button" className="photo-grid__item" onClick={() => viewer.open(p.id)} aria-label={t('photos.open', { date })}>
                {/* eslint-disable-next-line @next/next/no-img-element -- signed, short-lived URLs from the API */}
                <img src={p.thumbnailUrl ?? p.url} alt="" loading="lazy" decoding="async" width={p.width ?? undefined} height={p.height ?? undefined} />
                <span className="photo-grid__meta">
                  <span>{t(`photos.angle.${p.angle}`)}</span>
                  <span>{date}</span>
                </span>
              </button>
            </li>
          );
        })}
      </ul>
      {cursor && (
        <Button variant="quiet" fullWidth loading={loading} onClick={() => void loadMore()}>
          {t('common.loadMore')}
        </Button>
      )}
      {open && (
        <Sheet open size="lg" onOpenChange={(o) => !o && viewer.close()} title={t('photos.viewer', { date: formatDate(open.takenAt, locale, tz) })} description={t(`photos.angle.${open.angle}`)} closeLabel={t('common.close')}>
          {/* eslint-disable-next-line @next/next/no-img-element -- signed, short-lived URLs from the API */}
          <img className="photo-viewer" src={open.url} alt={t('photos.viewer', { date: formatDate(open.takenAt, locale, tz) })} width={open.width ?? undefined} height={open.height ?? undefined} />
        </Sheet>
      )}
    </>
  );
}
