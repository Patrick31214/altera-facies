'use client';

import Link from 'next/link';
import { useApp } from '@/lib/app-context';
import { useFmt } from '../founder/shared';
import { photoViewerHref } from './logic';
import type { Photo } from './types';
import './photos.css';

/**
 * A photo's thumbnail from the encrypted file store (a signed, short-lived URL served `private`: never cached
 * publicly), opening the photo over the page.
 */
export function PhotoThumb({ photo, patientId, size = 'md', label }: { photo: Photo; patientId: string; size?: 'sm' | 'md'; label?: string }) {
  const { t } = useApp();
  const fmt = useFmt();
  const what = `${t(`patients.angle.${photo.angle}`)} · ${t(`patients.expression.${photo.expression}`)}`;
  const w = size === 'sm' ? 96 : 160;
  const h = size === 'sm' ? 120 : 200;
  return (
    <Link href={photoViewerHref(patientId, photo.id)} scroll={false} className={`photo-thumb photo-thumb--${size}${photo.archivedAt ? ' photo-thumb--archived' : ''}`} data-testid="photo-thumb">
      {photo.status === 'available' ? (
        // Signed, short-lived URLs of the encrypted file store: not optimisable by next/image.
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={photo.thumbnailUrl ?? photo.url}
          alt={t('patients.photos.alt', { angle: what, date: fmt.date(photo.takenAt) })}
          loading="lazy"
          decoding="async"
          referrerPolicy="no-referrer"
          width={w}
          height={h}
        />
      ) : (
        <span className="photo-thumb__state">{t(`patients.photos.status.${photo.status}`)}</span>
      )}
      <span className="photo-thumb__caption small">{label ?? what}</span>
      {photo.archivedAt && <span className="photo-thumb__badge small">{t('photos.archived')}</span>}
    </Link>
  );
}
