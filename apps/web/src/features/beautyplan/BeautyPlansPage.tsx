'use client';

import { Button, EmptyState, Pill, Skeleton, TopBar } from '@af/ui';
import Link from 'next/link';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useCallback, useEffect, useState } from 'react';
import { ClinicTopActions } from '@/components/shell/ClinicShell';
import { useApi } from '@/lib/api/client';
import { useApp } from '@/lib/app-context';
import { ActionError, useFmt } from '../founder/shared';
import { UUID } from '../patients/types';
import { dayLabel, PAYMENT_TONE, STATUS_TONE } from './logic';
import { PLAN_STATUSES, type PlanList, type PlanListRow, type PlanStatus } from './types';
import './beautyplan.css';

const isStatus = (s: string | null): s is PlanStatus => !!s && (PLAN_STATUSES as readonly string[]).includes(s);

/**
 * The Beauty Plans module (`/beauty-plans`): every plan of the unit by status (counts on each
 * filter), the archived ones behind their own filter, and the presentation and payment defaults.
 * Filters live in the URL (`?status=`, `?arquivados=1`), so closing a plan opened from here returns
 * to the same list. `?plano=<id>` (links from Face AI) opens that plan over its patient record.
 */
export function BeautyPlansPage({ backdrop = false }: { backdrop?: boolean } = {}) {
  const { t, can, locale } = useApp();
  const { call } = useApi();
  const fmt = useFmt();
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const statusParam = params.get('status');
  const status = isStatus(statusParam) ? statusParam : null;
  const archived = params.get('arquivados') === '1';
  const target = params.get('plano');
  const [page, setPage] = useState<PlanList | null>(null);
  const [extra, setExtra] = useState<PlanListRow[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<unknown>(null);
  // Loads on its own page (and again when an overlay over it closes), or once under a sheet opened directly.
  const own = backdrop || pathname === '/beauty-plans';

  const fetchPage = useCallback(
    (c?: string) =>
      call((api) =>
        api.GET('/beauty-plans', {
          params: { query: { limit: 30, ...(status ? { status } : {}), ...(archived ? { archived: 'true' as const } : {}), ...(c ? { cursor: c } : {}) } },
        }),
      ),
    [call, status, archived],
  );

  useEffect(() => {
    if (!own || (target && UUID.test(target))) return;
    let live = true;
    fetchPage().then(
      (p) => {
        if (!live) return;
        setPage(p);
        setExtra([]);
        setCursor(p.nextCursor);
      },
      (e: unknown) => live && setError(e),
    );
    return () => {
      live = false;
    };
  }, [fetchPage, own, target]);

  // A link to one plan: open it over its patient record.
  useEffect(() => {
    if (!target || !UUID.test(target)) return;
    call((api) => api.GET('/beauty-plans/{planId}', { params: { path: { planId: target } } })).then(
      (p) => router.replace(`/pacientes/${p.patientId}/planos/${p.id}`),
      (e: unknown) => setError(e),
    );
  }, [target, call, router]);

  const filter = (next: { status?: PlanStatus | null; archived?: boolean }) => {
    const p = new URLSearchParams();
    const s = next.status === undefined ? status : next.status;
    const a = next.archived ?? archived;
    if (s) p.set('status', s);
    if (a) p.set('arquivados', '1');
    router.replace(`/beauty-plans${p.toString() ? `?${p.toString()}` : ''}`, { scroll: false });
  };

  const more = async () => {
    if (!cursor) return;
    setLoadingMore(true);
    try {
      const p = await fetchPage(cursor);
      setExtra((x) => [...x, ...p.items]);
      setCursor(p.nextCursor);
    } catch (e) {
      setError(e);
    } finally {
      setLoadingMore(false);
    }
  };

  const total = page ? Object.values(page.counts).reduce((n, c) => n + c, 0) : 0;
  const rows = page ? [...page.items, ...extra] : [];

  return (
    <div className="page">
      <TopBar
        title={t('beautyPlan.module.title')}
        actions={
          <>
            {can('plans.settings.manage') && (
              <Button size="sm" variant="ghost" href="/beauty-plans/configuracoes">
                {t('beautyPlan.settings.title')}
              </Button>
            )}
            <ClinicTopActions />
          </>
        }
      />
      <p className="muted">{t('beautyPlan.module.hint')}</p>
      <div className="bp-filters" role="group" aria-label={t('beautyPlan.module.filters')}>
        <Button size="sm" variant={!status && !archived ? 'primary' : 'ghost'} aria-pressed={!status && !archived} onClick={() => filter({ status: null, archived: false })}>
          {t('beautyPlan.module.all', { n: archived ? 0 : total })}
        </Button>
        {PLAN_STATUSES.map((s) => (
          <Button key={s} size="sm" variant={status === s ? 'primary' : 'ghost'} aria-pressed={status === s} onClick={() => filter({ status: s })}>
            {t(`beautyPlan.status.${s}`)} {page?.counts[s] ? `· ${page.counts[s]}` : ''}
          </Button>
        ))}
        <Button size="sm" variant={archived ? 'primary' : 'ghost'} aria-pressed={archived} onClick={() => filter({ archived: !archived })}>
          {t('beautyPlan.module.archived')}
        </Button>
      </div>
      <ActionError error={error} />
      {page === null && !error ? (
        <Skeleton height={320} />
      ) : rows.length === 0 ? (
        <EmptyState size="roomy" title={t('beautyPlan.module.empty')} description={t('beautyPlan.module.emptyHint')} />
      ) : (
        <ul className="bp-list">
          {rows.map((p) => (
            <li key={p.id}>
              <Link className="bp-item" href={`/pacientes/${p.patientId}/planos/${p.id}`} scroll={false}>
                <span className="bp-item__main">
                  <span className="bp-item__title">{p.patientName}</span>
                  <span className="small">{p.title}</span>
                  <span className="muted small">
                    {[
                      fmt.money(p.investment.amountCents, p.investment.currency),
                      p.paid.amountCents > 0 ? t('beautyPlan.module.paid', { amount: fmt.money(p.paid.amountCents, p.paid.currency) }) : null,
                      p.sentAt ? t('beautyPlan.detail.sentOn', { date: fmt.date(p.sentAt) }) : null,
                      p.validUntil ? t('beautyPlan.view.validUntil', { date: dayLabel(p.validUntil, locale) }) : null,
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </span>
                </span>
                <span className="bp-item__aside">
                  {p.archived && <Pill size="sm">{t('beautyPlan.detail.archived')}</Pill>}
                  <Pill size="sm" tone={STATUS_TONE[p.status]} dot>
                    {t(`beautyPlan.status.${p.status}`)}
                  </Pill>
                  {p.paymentStatus !== 'none' && (
                    <Pill size="sm" tone={PAYMENT_TONE[p.paymentStatus]}>
                      {t(`beautyPlan.payment.${p.paymentStatus}`)}
                    </Pill>
                  )}
                </span>
              </Link>
            </li>
          ))}
        </ul>
      )}
      {cursor && (
        <Button variant="ghost" loading={loadingMore} onClick={() => void more()}>
          {t('beautyPlan.module.loadMore')}
        </Button>
      )}
    </div>
  );
}
