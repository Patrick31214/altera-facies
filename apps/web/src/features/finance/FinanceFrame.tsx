'use client';

import { Button, DatePicker, EmptyState, Icon, SegmentedControl, Select, TopBar } from '@af/ui';
import { DownloadSimple } from '@af/ui/icons';
import Link from 'next/link';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { ClinicTopActions } from '@/components/shell/ClinicShell';
import type { MessageKey } from '@/i18n';
import { useApp } from '@/lib/app-context';
import { periodLabel } from './format';
import { SECTIONS, type ExportKind } from './types';
import { carriedQuery, exportHref, GRANULARITY_PARAM, hrefWith, PRESETS, resolvePeriod, todayIn, type Granularity, type PeriodView, type Preset } from './url';
import './finance.css';

/** The period, units and URL helpers every finance page shares. */
export function useFinanceView() {
  const { session, selection } = useApp();
  const params = useSearchParams();
  const pathname = usePathname();
  const router = useRouter();
  const today = todayIn(session?.user.timeZone ?? 'America/Sao_Paulo');
  const key = params.toString();
  // eslint-disable-next-line react-hooks/exhaustive-deps -- the query string is the dependency
  const period = useMemo(() => resolvePeriod(params, today), [key, today]);
  const set = useCallback((changes: Record<string, string | null>) => router.replace(hrefWith(pathname, params, changes), { scroll: false }), [router, pathname, params]);
  const units = session?.memberships.find((m) => m.organizationId === selection.orgId)?.clinics ?? [];
  return { period, today, params, pathname, set, carried: carriedQuery(params), selection, multiUnit: units.length > 1 };
}

/**
 * Loads a view and loads it again when the person comes back to `base` (an overlay over it closed
 * after a save) or when `deps` change. Errors are kept so the page can say what is missing.
 */
export function useFinanceLoad<T>(base: string, load: () => Promise<T>, deps: readonly unknown[]) {
  const pathname = usePathname();
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<unknown>(null);
  const at = pathname === base;
  const loaded = useRef(false);
  const fn = useRef(load);
  useEffect(() => {
    fn.current = load;
  });
  const reload = useCallback(
    () =>
      fn.current().then(
        (d) => {
          setData(d);
          setError(null);
        },
        (e: unknown) => setError(e),
      ),
    [],
  );
  useEffect(() => {
    if (!at && loaded.current) return;
    loaded.current = true;
    void reload();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- reload on the listed inputs only
  }, [at, reload, ...deps]);
  return { data, error, reload };
}

/**
 * The frame of every /financeiro page: title, sections the person may open (law 4: the UI only
 * hides), the period and units in the URL, and the CSV export of the page's view.
 */
export function FinanceFrame({ section, exportKind, title, subtitle, showPeriod = true, children }: { section: string; exportKind?: ExportKind; title?: string; subtitle?: ReactNode; showPeriod?: boolean; children: ReactNode }) {
  const { t, can, locale, selection } = useApp();
  const view = useFinanceView();
  const sections = SECTIONS.filter((s) => can(s.key));
  const orgWide = can('finance.revenue.read', selection.orgId ? { kind: 'organization', orgId: selection.orgId } : { kind: 'any' });
  const exportKey = exportKind === 'costs' ? 'finance.cost.read' : exportKind === 'cashflow' ? 'finance.cashflow.read' : exportKind === 'receivables' ? 'finance.receivable.read' : exportKind === 'expenses' ? 'finance.expense.read' : 'finance.revenue.read';
  const actions = (
    <>
      {exportKind && can('finance.export.create') && can(exportKey) && (
        <Button asChild variant="ghost" size="sm">
          <a href={exportHref(exportKind, view.period, selection)} download>
            <Icon icon={DownloadSimple} /> {t('finance.export.csv')}
          </a>
        </Button>
      )}
      <ClinicTopActions />
    </>
  );
  if (!selection.orgId || sections.length === 0) {
    return (
      <div className="page">
        <TopBar title={t('finance.title')} actions={<ClinicTopActions />} />
        <EmptyState size="roomy" title={t('finance.noAccess.title')} description={t('finance.noAccess.body')} />
      </div>
    );
  }
  return (
    <div className="page fin">
      <TopBar title={title ?? t('finance.title')} subtitle={subtitle ?? (showPeriod ? periodLabel(view.period.from, view.period.to, locale) : undefined)} actions={actions} />
      <nav className="fin-nav" aria-label={t('finance.nav.label')}>
        {sections.map((s) => {
          const href = `/financeiro${s.slug ? `/${s.slug}` : ''}${view.carried}`;
          const current = s.slug === section;
          return (
            <Link key={s.slug} href={href} className="fin-nav__item" aria-current={current ? 'page' : undefined} scroll={false}>
              {t(s.label)}
            </Link>
          );
        })}
      </nav>
      {showPeriod && <PeriodBar view={view.period} today={view.today} set={view.set} multiUnit={view.multiUnit && orgWide && !!selection.clinicId} />}
      {children}
    </div>
  );
}

function PeriodBar({ view, today, set, multiUnit }: { view: PeriodView; today: string; set: (c: Record<string, string | null>) => void; multiUnit: boolean }) {
  const { t } = useApp();
  return (
    <div className="fin-period" role="group" aria-label={t('finance.period.label')}>
      <Select<Preset>
        size="sm"
        aria-label={t('finance.period.label')}
        value={view.preset}
        onValueChange={(v) => set(v === 'personalizado' ? { periodo: v, de: view.from, ate: view.to } : { periodo: v === 'mes' ? null : v, de: null, ate: null })}
        options={PRESETS.map((p) => ({ value: p, label: t(`finance.period.${p}` as MessageKey) }))}
      />
      {view.preset === 'personalizado' && (
        <>
          <DatePicker size="sm" aria-label={t('finance.period.from')} value={view.from} max={view.to} onValueChange={(v) => v && set({ periodo: 'personalizado', de: v })} />
          <DatePicker size="sm" aria-label={t('finance.period.to')} value={view.to} min={view.from} max={today} onValueChange={(v) => v && set({ periodo: 'personalizado', ate: v })} />
        </>
      )}
      <SegmentedControl<Granularity | 'auto'>
        size="sm"
        aria-label={t('finance.period.groupBy')}
        value={view.granularity ?? 'auto'}
        onValueChange={(v) => set({ agrupar: v === 'auto' ? null : GRANULARITY_PARAM[v] })}
        options={[
          { value: 'auto', label: t('finance.period.auto') },
          { value: 'day', label: t('finance.period.day') },
          { value: 'week', label: t('finance.period.week') },
          { value: 'month', label: t('finance.period.month') },
        ]}
      />
      {multiUnit && (
        <SegmentedControl<'unit' | 'all'>
          size="sm"
          aria-label={t('finance.units.label')}
          value={view.allUnits ? 'all' : 'unit'}
          onValueChange={(v) => set({ unidades: v === 'all' ? 'todas' : null })}
          options={[
            { value: 'unit', label: t('finance.units.this') },
            { value: 'all', label: t('finance.units.all') },
          ]}
        />
      )}
    </div>
  );
}

/** One amount per currency, side by side (never summed across currencies). */
export function PerCurrency({ items, render }: { items: readonly { currency: string }[]; render: (currency: string, index: number) => ReactNode }) {
  return <span className="fin-currencies">{items.map((i, n) => <span key={i.currency}>{render(i.currency, n)}</span>)}</span>;
}
