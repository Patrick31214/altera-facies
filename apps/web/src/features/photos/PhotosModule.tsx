'use client';

import { Button, DatePicker, EmptyState, Field, Icon, Pill, Select, Skeleton, TopBar } from '@af/ui';
import { X } from '@af/ui/icons';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useEffect, useMemo, useState } from 'react';
import { ClinicTopActions } from '@/components/shell/ClinicShell';
import { useApi } from '@/lib/api/client';
import { useApp } from '@/lib/app-context';
import { useFmt } from '../founder/shared';
import { sessionFailure } from '../sessions/errors';
import { sessionHref } from '../sessions/types';
import { EMPTY_FILTERS, filtersActive, parsePhotoFilters, photoCompareHref, photoFiltersApi, photoFiltersQuery, type PhotoFilters } from './logic';
import { PhotoThumb } from './PhotoThumb';
import { PHOTO_ANGLES, PHOTO_KINDS, type PhotoAngle, type PhotoKind, type PhotoSessionGroup } from './types';
import './photos.css';

/**
 * Fotos (`/fotos`): the unit's recent photo sessions — one group per treatment session (or per patient and
 * day without one) — filtered in the URL by period, kind, angle and patient, newest first.
 */
export function PhotosModule() {
  const { t, can, selection } = useApp();
  const { call } = useApi();
  const router = useRouter();
  const params = useSearchParams();
  const fmt = useFmt();
  const filters = useMemo(() => parsePhotoFilters(params), [params]);
  const query = photoFiltersQuery(filters);
  const [loaded, setLoaded] = useState<{ query: string; items: PhotoSessionGroup[]; next: string | null; from: string; to: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [more, setMore] = useState(false);
  const allowed = can('patients.photo.read');

  useEffect(() => {
    if (!allowed || !selection.clinicId) return;
    let live = true;
    call((api) => api.GET('/photos/sessions', { params: { query: { ...photoFiltersApi(filters), limit: 24 } } })).then(
      (r) => live && (setError(null), setLoaded({ query, items: r.items, next: r.nextCursor, from: r.from, to: r.to })),
      (e) => live && (setLoaded({ query, items: [], next: null, from: '', to: '' }), setError(sessionFailure(t, e) ?? t('photos.loadFailed'))),
    );
    return () => {
      live = false;
    };
  }, [allowed, call, filters, query, selection.clinicId, t]);

  const set = (change: Partial<PhotoFilters>) => router.replace(`/fotos${photoFiltersQuery({ ...filters, ...change })}`, { scroll: false });
  const groups = loaded?.query === query ? loaded : null;

  const loadMore = async () => {
    if (!groups?.next) return;
    setMore(true);
    try {
      const r = await call((api) => api.GET('/photos/sessions', { params: { query: { ...photoFiltersApi(filters), limit: 24, cursor: groups.next! } } }));
      setLoaded((p) => (p && p.query === query ? { ...p, items: [...p.items, ...r.items], next: r.nextCursor } : p));
    } catch (e) {
      setError(sessionFailure(t, e) ?? t('photos.loadFailed'));
    } finally {
      setMore(false);
    }
  };

  const patientName = filters.patientId ? (groups?.items[0]?.patient.displayName ?? null) : null;

  return (
    <div className="page photos-module">
      <TopBar title={t('photos.module.title')} subtitle={t('photos.module.subtitle')} actions={<ClinicTopActions />} />
      {!selection.clinicId ? (
        <EmptyState title={t('photos.module.noClinic')} />
      ) : !allowed ? (
        <EmptyState title={t('photos.module.noAccess')} />
      ) : (
        <>
          <div className="photos-filters" role="search" aria-label={t('photos.filters.label')}>
            <Field label={t('photos.filters.from')}>
              <DatePicker size="sm" value={filters.from} max={filters.to ?? undefined} onValueChange={(v) => set({ from: v })} />
            </Field>
            <Field label={t('photos.filters.to')}>
              <DatePicker size="sm" value={filters.to} min={filters.from ?? undefined} onValueChange={(v) => set({ to: v })} />
            </Field>
            <Field label={t('photos.filters.kind')}>
              <Select
                value={filters.kind ?? ''}
                options={[{ value: '', label: t('photos.filters.all') }, ...PHOTO_KINDS.map((k) => ({ value: k, label: t(`patients.photos.kind.${k}`) }))]}
                onValueChange={(v) => set({ kind: (PHOTO_KINDS as readonly string[]).includes(v) ? (v as PhotoKind) : null })}
              />
            </Field>
            <Field label={t('photos.filters.angle')}>
              <Select
                value={filters.angle ?? ''}
                options={[{ value: '', label: t('photos.filters.all') }, ...PHOTO_ANGLES.map((a) => ({ value: a, label: t(`patients.angle.${a}`) }))]}
                onValueChange={(v) => set({ angle: (PHOTO_ANGLES as readonly string[]).includes(v) ? (v as PhotoAngle) : null })}
              />
            </Field>
            {filters.patientId && (
              <Pill tone="ink">
                {patientName ?? t('photos.filters.onePatient')}{' '}
                <button type="button" className="photos-filters__clear" aria-label={t('photos.filters.clearPatient')} onClick={() => set({ patientId: null })}>
                  <Icon icon={X} />
                </button>
              </Pill>
            )}
            {filtersActive(filters) && (
              <Button size="sm" variant="quiet" onClick={() => router.replace(`/fotos${photoFiltersQuery(EMPTY_FILTERS)}`, { scroll: false })}>
                {t('photos.filters.clear')}
              </Button>
            )}
          </div>
          {groups && groups.from && (
            <p className="muted small" aria-live="polite">
              {t('photos.module.period', { from: fmt.date(`${groups.from}T12:00:00Z`), to: fmt.date(`${groups.to}T12:00:00Z`) })}
            </p>
          )}
          {error && (
            <p className="af-error-text" role="alert">
              {error}
            </p>
          )}
          {groups === null ? (
            <Skeleton height={320} />
          ) : groups.items.length === 0 ? (
            <EmptyState title={t('photos.module.empty')} description={filtersActive(filters) ? t('photos.module.emptyFiltered') : t('photos.module.emptyHint')} />
          ) : (
            <ul className="photo-groups">
              {groups.items.map((g) => (
                <li key={g.key} className="photo-group" data-testid="photo-group">
                  <header className="photo-group__head">
                    <div>
                      <Link className="photo-group__patient" href={`/pacientes/${g.patient.id}?aba=fotos`}>
                        {g.patient.displayName}
                      </Link>
                      <p className="muted small">
                        {g.session ? t('photos.module.session', { number: g.session.number }) : t('photos.module.noSession')} · {fmt.dateTime(g.lastTakenAt)} · {t('photos.module.count', { n: g.count })}
                      </p>
                    </div>
                    <div className="photo-group__tools">
                      {g.session && can('clinical.session.read') && (
                        <Button size="sm" variant="ghost" href={sessionHref(g.session.id)}>
                          {t('photos.module.openSession')}
                        </Button>
                      )}
                      {g.session && (
                        <Button size="sm" variant="ghost" href={photoCompareHref(g.patient.id, null, g.session.id)}>
                          {t('photos.compare.open')}
                        </Button>
                      )}
                      <Button size="sm" variant="quiet" onClick={() => set({ patientId: g.patient.id })}>
                        {t('photos.module.onlyPatient')}
                      </Button>
                    </div>
                  </header>
                  <ul className="photo-strip">
                    {g.previews.map((p) => (
                      <li key={p.id}>
                        <PhotoThumb photo={p} patientId={g.patient.id} size="sm" />
                      </li>
                    ))}
                  </ul>
                  <p className="photo-group__angles">
                    {g.angles.map((a) => (
                      <Pill key={a} size="sm" tone="line">
                        {t(`patients.angle.${a}`)}
                      </Pill>
                    ))}
                  </p>
                </li>
              ))}
            </ul>
          )}
          {groups?.next && (
            <Button variant="ghost" loading={more} onClick={() => void loadMore()}>
              {t('patients.loadMore')}
            </Button>
          )}
        </>
      )}
    </div>
  );
}
