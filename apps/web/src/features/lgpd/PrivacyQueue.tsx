'use client';

import { Button, Card, Checkbox, EmptyState, Pill, SegmentedControl, Select, Skeleton, TopBar } from '@af/ui';
import Link from 'next/link';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ClinicTopActions } from '@/components/shell/ClinicShell';
import { useApi } from '@/lib/api/client';
import { useApp } from '@/lib/app-context';
import { useFmt } from '../founder/shared';
import { KINDS, deadlineTone, filtersQuery, readFilters, statusTone, type QueueFilters, type RequestPage } from './lib';
import './lgpd.css';

/**
 * Privacy requests (LGPD), screen `/privacidade`: every data copy, correction and deletion asked
 * for by patients (portal) or registered by the team, with the 15-day deadline, the assignee and
 * the counts that matter (open, overdue, mine). Filters live in the URL; each request opens over
 * the queue (`/privacidade/pedidos/<id>`) and closing returns to the same place.
 */
export function PrivacyQueue() {
  const { t, can, selection } = useApp();
  const { call } = useApi();
  const fmt = useFmt();
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const filters = readFilters(new URLSearchParams(params.toString()));
  const query = filtersQuery(filters);
  const [page, setPage] = useState<RequestPage | null>(null);
  const [failed, setFailed] = useState(false);
  const canRead = can('lgpd.request.read');
  const canSettings = can('lgpd.settings.manage') || can('passport.settings.manage');

  const load = useCallback(
    (after: string | null = null) =>
      call((api) =>
        api.GET('/lgpd/requests', {
          params: {
            query: {
              status: filters.status,
              assigned: filters.assigned,
              ...(filters.kind !== 'all' ? { kind: filters.kind } : {}),
              ...(filters.overdue ? { overdue: true } : {}),
              ...(filters.patientId ? { patientId: filters.patientId } : {}),
              limit: 50,
              ...(after ? { cursor: after } : {}),
            },
          },
        }),
      ).then(
        (r) => {
          setFailed(false);
          setPage((prev) => (after && prev ? { ...r, items: [...prev.items, ...r.items] } : r));
        },
        () => setFailed(true),
      ),
    [call, filters.status, filters.kind, filters.assigned, filters.overdue, filters.patientId],
  );

  // Load, again when the filters change, and whenever a request closes over the queue.
  const own = pathname === '/privacidade';
  const loaded = useRef<string | null>(null);
  const key = `${selection.orgId}:${selection.clinicId}:${query}`;
  useEffect(() => {
    if (!canRead || (loaded.current === key && !own)) return;
    loaded.current = key;
    void load();
  }, [canRead, key, own, load]);

  const set = (next: Partial<QueueFilters>) => router.replace(`/privacidade${filtersQuery({ ...filters, ...next })}`, { scroll: false });

  const actions = (
    <>
      {canSettings && (
        <Button size="sm" variant="ghost" href={`/privacidade/configuracoes${query}`}>
          {t('lgpd.settings')}
        </Button>
      )}
      <ClinicTopActions />
    </>
  );

  if (!canRead) {
    return (
      <div className="page">
        <TopBar title={t('lgpd.title')} actions={actions} />
        <EmptyState size="roomy" title={t('lgpd.noAccess')} />
      </div>
    );
  }

  return (
    <div className="page">
      <TopBar title={t('lgpd.title')} subtitle={t('lgpd.subtitle')} actions={actions} />

      <div className="lgpd-counts">
        <button type="button" className="lgpd-count" aria-pressed={filters.status === 'open' && !filters.overdue && filters.assigned === 'anyone'} onClick={() => set({ status: 'open', overdue: false, assigned: 'anyone' })}>
          <span className="lgpd-count__n">{page?.counts.open ?? '–'}</span>
          <span>{t('lgpd.count.open')}</span>
        </button>
        <button type="button" className="lgpd-count lgpd-count--alert" aria-pressed={filters.overdue} onClick={() => set({ status: 'open', overdue: true, assigned: 'anyone' })}>
          <span className="lgpd-count__n">{page?.counts.overdue ?? '–'}</span>
          <span>{t('lgpd.count.overdue')}</span>
        </button>
        <button type="button" className="lgpd-count" aria-pressed={filters.assigned === 'me'} onClick={() => set({ status: 'open', overdue: false, assigned: 'me' })}>
          <span className="lgpd-count__n">{page?.counts.mine ?? '–'}</span>
          <span>{t('lgpd.count.mine')}</span>
        </button>
      </div>

      <Card>
        <div className="lgpd-filters">
          <SegmentedControl
            aria-label={t('lgpd.filter.status')}
            size="sm"
            value={filters.status}
            onValueChange={(v) => set({ status: v })}
            options={(['open', 'closed', 'all'] as const).map((s) => ({ value: s, label: t(`lgpd.filter.status.${s}`) }))}
          />
          <Select
            aria-label={t('lgpd.filter.kind')}
            value={filters.kind}
            onValueChange={(v) => set({ kind: v })}
            options={[{ value: 'all' as const, label: t('lgpd.filter.kind.all') }, ...KINDS.map((k) => ({ value: k, label: t(`lgpd.kind.${k}`) }))]}
          />
          <Select
            aria-label={t('lgpd.filter.assigned')}
            value={filters.assigned}
            onValueChange={(v) => set({ assigned: v })}
            options={(['anyone', 'me', 'nobody'] as const).map((a) => ({ value: a, label: t(`lgpd.filter.assigned.${a}`) }))}
          />
          <Checkbox label={t('lgpd.filter.overdue')} checked={filters.overdue} onCheckedChange={(on) => set({ overdue: on })} />
          {filters.patientId && (
            <Button size="sm" variant="ghost" onClick={() => set({ patientId: null })}>
              {t('lgpd.filter.clearPatient', { name: page?.items[0]?.patient.name ?? '…' })}
            </Button>
          )}
        </div>

        {failed ? (
          <p className="af-error-text" role="alert">
            {t('lgpd.loadFailed')}
          </p>
        ) : !page ? (
          <Skeleton height={160} />
        ) : page.items.length === 0 ? (
          <EmptyState size="compact" title={t('lgpd.empty')} />
        ) : (
          <ul className="lgpd-list">
            {page.items.map((r) => (
              <li key={r.id}>
                <Link className="lgpd-row" href={`/privacidade/pedidos/${r.id}${query}`} scroll={false}>
                  <span className="lgpd-row__main">
                    <strong>{t(`lgpd.kind.${r.kind}`)}</strong>
                    <span>
                      {r.patient.name}
                      {r.patient.archived ? ` (${t('lgpd.archived')})` : ''}
                    </span>
                    {r.section && <span className="muted small">{t(`lgpd.section.${r.section}`)}</span>}
                  </span>
                  <span className="lgpd-row__meta">
                    <Pill size="sm" tone={statusTone(r.status)}>
                      {t(`lgpd.status.${r.status}`)}
                    </Pill>
                    <Pill size="sm" tone={deadlineTone(r.deadline)}>
                      {r.deadline === 'done' ? t('lgpd.deadline.done') : t(`lgpd.deadline.${r.deadline}`, { date: fmt.date(r.dueAt) })}
                    </Pill>
                    <span className="muted small">{r.assignedTo?.name ?? t('lgpd.unassigned')}</span>
                    <span className="muted small">
                      {t(`lgpd.source.${r.source}`)} · {fmt.date(r.createdAt)}
                    </span>
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        )}
        {page?.nextCursor && (
          <Button variant="quiet" fullWidth onClick={() => void load(page.nextCursor)}>
            {t('lgpd.loadMore')}
          </Button>
        )}
      </Card>
    </div>
  );
}
