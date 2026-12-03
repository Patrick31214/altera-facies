'use client';

import { Avatar, Button, DataTable, EmptyState, Pill, SearchField, SegmentedControl, Toggle, TopBar } from '@af/ui';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ClinicTopActions } from '@/components/shell/ClinicShell';
import { useApi } from '@/lib/api/client';
import { useApp } from '@/lib/app-context';
import { useFmt } from '../founder/shared';
import { SEARCH_MODES, parseSearchMode, patientHref, type PatientItem, type SearchMode } from './types';
import './patients.css';

/**
 * Patients (screen 4's entry): search by name, phone or document — names are found through
 * blind-index terms, contacts and documents by exact match — and every row opens the record.
 * The search, its mode and the archive toggle live in the URL so closing an overlay returns here.
 */
export function PatientsList() {
  const { t, can } = useApp();
  const { call } = useApi();
  const fmt = useFmt();
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const q = params.get('q') ?? '';
  const mode = parseSearchMode(params.get('busca'));
  const archived = params.get('arquivados') === '1';
  const [text, setText] = useState(q);
  const [rows, setRows] = useState<PatientItem[] | null>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [failed, setFailed] = useState(false);

  const setUrl = useCallback(
    (next: Record<string, string | null>) => {
      const p = new URLSearchParams(params.toString());
      for (const [k, v] of Object.entries(next)) {
        if (v) p.set(k, v);
        else p.delete(k);
      }
      router.replace(`/pacientes${p.toString() ? `?${p.toString()}` : ''}`, { scroll: false });
    },
    [params, router],
  );

  const query = useCallback(
    (after: string | null) => {
      const term = q.trim();
      return call((api) =>
        api.GET('/patients', {
          params: {
            query: {
              limit: 30,
              ...(after ? { cursor: after } : {}),
              ...(archived ? { archived: true } : {}),
              ...(term && mode === 'name' ? { q: term } : {}),
              ...(term && mode === 'phone' ? (term.includes('@') ? { email: term } : { phone: term }) : {}),
              ...(term && mode === 'document' ? { document: term } : {}),
            },
          },
        }),
      );
    },
    [call, q, mode, archived],
  );

  // Reload on a new search and whenever an overlay over the list closes (a patient was created).
  const atList = pathname === '/pacientes';
  const loadedFor = useRef<string | null>(null);
  useEffect(() => {
    const key = `${q}|${mode}|${archived}`;
    if (!atList && loadedFor.current === key) return;
    loadedFor.current = key;
    let live = true;
    query(null).then(
      (r) => {
        if (!live) return;
        setRows(r.items);
        setCursor(r.nextCursor);
        setFailed(false);
      },
      () => live && (setRows([]), setFailed(true)),
    );
    return () => {
      live = false;
    };
  }, [query, q, mode, archived, atList]);

  // Typing updates the URL after a short pause (one request per pause, not per key).
  useEffect(() => {
    if (text === q) return;
    const id = setTimeout(() => setUrl({ q: text.trim() || null }), 300);
    return () => clearTimeout(id);
  }, [text, q, setUrl]);

  const more = async () => {
    if (!cursor) return;
    setLoadingMore(true);
    try {
      const r = await query(cursor);
      setRows((prev) => [...(prev ?? []), ...r.items]);
      setCursor(r.nextCursor);
    } finally {
      setLoadingMore(false);
    }
  };

  const placeholders: Record<SearchMode, string> = {
    name: t('patients.search.name'),
    phone: t('patients.search.phone'),
    document: t('patients.search.document'),
  };

  return (
    <div className="page patients">
      <TopBar
        title={t('patients.title')}
        subtitle={t('patients.subtitle')}
        actions={
          <>
            {can('patients.patient.create') && (
              <Button href={`/pacientes/novo${params.toString() ? `?${params.toString()}` : ''}`} size="sm">
                {t('patients.new')}
              </Button>
            )}
            <ClinicTopActions />
          </>
        }
      />
      <div className="patients-toolbar">
        <SegmentedControl
          size="sm"
          aria-label={t('patients.search.mode')}
          options={SEARCH_MODES.map((m) => ({ value: m, label: t(`patients.search.mode.${m}`) }))}
          value={mode}
          onValueChange={(v) => setUrl({ busca: v === 'name' ? null : v })}
        />
        <SearchField
          className="patients-toolbar__search"
          value={text}
          onValueChange={setText}
          onSearch={(v) => setUrl({ q: v.trim() || null })}
          placeholder={placeholders[mode]}
          aria-label={t('patients.search.label')}
          inputMode={mode === 'phone' ? 'tel' : mode === 'document' ? 'numeric' : undefined}
        />
        {can('patients.patient.archive') && (
          <label className="patients-toggle">
            <Toggle
              size="sm"
              checked={archived}
              onCheckedChange={(v) => setUrl({ arquivados: v ? '1' : null })}
              aria-label={t('patients.archived.toggle')}
            />
            <span aria-hidden="true">{t('patients.archived.toggle')}</span>
          </label>
        )}
      </div>
      <DataTable
        caption={t('patients.title')}
        rows={rows ?? []}
        loading={rows === null}
        rowKey={(p) => p.id}
        getRowHref={(p) => patientHref(p.id)}
        nextCursor={cursor}
        onLoadMore={() => void more()}
        loadingMore={loadingMore}
        empty={
          <EmptyState
            size="compact"
            title={failed ? t('patients.list.failed') : q ? t('patients.list.noMatch') : archived ? t('patients.archived.empty') : t('patients.list.empty')}
            description={!q && !archived && !failed ? t('patients.list.emptyHint') : undefined}
          />
        }
        columns={[
          {
            key: 'name',
            header: t('patients.col.name'),
            cell: (p) => (
              <span className="patients-name">
                <Avatar name={p.displayName} size="sm" />
                <span className="founder-cell-stack">
                  <strong>{p.displayName}</strong>
                  <span className="muted small">
                    {[t('patients.recordNumber', { n: p.recordNumber }), p.age !== null ? t('patients.age', { n: p.age }) : null]
                      .filter(Boolean)
                      .join(' · ')}
                  </span>
                </span>
              </span>
            ),
          },
          {
            key: 'alerts',
            header: t('patients.col.alerts'),
            cell: (p) =>
              p.alertCount > 0 ? (
                <Pill size="sm" tone={p.criticalAlert ? 'err' : 'warn'} dot>
                  {t('patients.alerts.count', { n: p.alertCount })}
                </Pill>
              ) : (
                <span className="muted small">—</span>
              ),
          },
          {
            key: 'last',
            header: t('patients.col.lastVisit'),
            hideOnMobile: true,
            cell: (p) => (p.lastVisitAt ? fmt.date(p.lastVisitAt) : '—'),
          },
          {
            key: 'next',
            header: t('patients.col.nextVisit'),
            hideOnMobile: true,
            cell: (p) => (p.nextVisitAt ? fmt.dateTime(p.nextVisitAt) : '—'),
          },
          {
            key: 'status',
            header: t('patients.col.status'),
            hideOnMobile: true,
            cell: (p) => (
              <Pill size="sm" tone={p.archived ? 'line' : p.status === 'active' ? 'ok' : 'neutral'}>
                {p.archived ? t('patients.status.archived') : t(`patients.status.${p.status}`)}
              </Pill>
            ),
          },
        ]}
      />
    </div>
  );
}
