'use client';

import { Avatar, Button, EmptyState, Icon, Pill, SearchField, Skeleton } from '@af/ui';
import { MagnifyingGlass, Warning } from '@phosphor-icons/react';
import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { useApi } from '@/lib/api/client';
import { useApp } from '@/lib/app-context';
import { ActionError } from './ActionError';
import type { ApiPatientListItem } from './apiTypes';

const PAGE = 20;

/** Search the organisation's patients (encrypted blind-index search on the server) and open one. */
export function PatientSearch({
  basePath,
  label,
}: {
  /** Each result opens `<basePath>/<patientId>` ("/estudio-3d", "/face-ai", "/espelho-ar"). */
  readonly basePath: string;
  readonly label?: string;
}) {
  const { t } = useApp();
  const { call } = useApi();
  const [q, setQ] = useState('');
  const [items, setItems] = useState<ApiPatientListItem[] | null>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const request = useRef(0);

  const fetchPage = async (query: string, after: string | null) => {
    const id = ++request.current;
    setBusy(true);
    setError(null);
    try {
      const page = await call((api) =>
        api.GET('/patients', {
          params: { query: { limit: PAGE, ...(query ? { q: query } : {}), ...(after ? { cursor: after } : {}) } },
        }),
      );
      if (id !== request.current) return;
      setItems((prev) => (after && prev ? [...prev, ...page.items] : page.items));
      setCursor(page.nextCursor);
    } catch (e) {
      if (id === request.current) setError(e);
    } finally {
      if (id === request.current) setBusy(false);
    }
  };

  // Searches as the person types (debounced); an empty query lists the patients.
  useEffect(() => {
    const query = q.trim();
    if (query.length === 1) return;
    const timer = setTimeout(() => void fetchPage(query, null), query ? 250 : 0);
    return () => clearTimeout(timer);
    // fetchPage only reads stable values (call) and the query.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q]);

  return (
    <div className="f3p-search">
      <SearchField
        value={q}
        onValueChange={setQ}
        onSearch={(v) => void fetchPage(v.trim(), null)}
        placeholder={t('face3dPages.search.placeholder')}
        aria-label={label ?? t('face3dPages.search.label')}
      />
      <ActionError error={error} />
      {items === null && busy ? (
        <div className="f3p-results" aria-busy="true">
          <Skeleton height={52} />
          <Skeleton height={52} />
          <Skeleton height={52} />
        </div>
      ) : items && items.length === 0 ? (
        <EmptyState
          icon={<Icon icon={MagnifyingGlass} />}
          title={q.trim() ? t('face3dPages.search.none') : t('face3dPages.search.empty')}
          description={q.trim() ? t('face3dPages.search.noneHint') : undefined}
        />
      ) : items ? (
        <>
          <ul className="f3p-results" aria-label={t('face3dPages.search.results')} aria-busy={busy}>
            {items.map((p) => (
              <li key={p.id}>
                <Link href={`${basePath}/${p.id}`} className="f3p-result">
                  <Avatar name={p.socialName ?? p.displayName} size="sm" />
                  <span className="f3p-result__text">
                    <span className="f3p-result__name">{p.socialName ?? p.displayName}</span>
                    <span className="f3p-result__meta">
                      {[
                        t('face3dPages.search.record', { number: p.recordNumber }),
                        p.age !== null ? t('studio.patientAge', { age: p.age }) : null,
                      ]
                        .filter(Boolean)
                        .join(' · ')}
                    </span>
                  </span>
                  {p.criticalAlert && (
                    <Pill tone="err" size="sm" icon={<Icon icon={Warning} />}>
                      {t('face3dPages.search.alert')}
                    </Pill>
                  )}
                </Link>
              </li>
            ))}
          </ul>
          {cursor && (
            <Button variant="ghost" size="sm" loading={busy} onClick={() => void fetchPage(q.trim(), cursor)}>
              {t('face3dPages.search.more')}
            </Button>
          )}
        </>
      ) : null}
    </div>
  );
}
