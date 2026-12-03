'use client';

import { Button, Card, Checkbox, EmptyState, Pill, Skeleton } from '@af/ui';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useApi } from '@/lib/api/client';
import { useApp } from '@/lib/app-context';
import { useFmt } from '../founder/shared';
import { documentStatus } from './status';
import type { DocumentSummary } from './types';
import './documents.css';

/**
 * The patient's documents (Documents tab of the record): every document issued for the patient,
 * what each one waits for (patient's link, professional's ICP-Brasil signature) and the way to
 * issue a new one. Each document opens over the record (`/pacientes/<id>/documentos/<docId>`).
 */
export function PatientDocuments({
  patientId,
  archivedPatient,
}: {
  patientId: string;
  archivedPatient: boolean;
}) {
  const { t, can } = useApp();
  const { call } = useApi();
  const fmt = useFmt();
  const pathname = usePathname();
  const [items, setItems] = useState<DocumentSummary[] | null>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  const [archived, setArchived] = useState(false);
  const [failed, setFailed] = useState(false);
  const [more, setMore] = useState(false);

  const load = useCallback(
    (after: string | null = null) =>
      call((api) =>
        api.GET('/documents', {
          params: {
            query: {
              patientId,
              archived: archived ? 'true' : 'false',
              limit: 30,
              ...(after ? { cursor: after } : {}),
            },
          },
        }),
      ).then(
        (r) => {
          setFailed(false);
          setItems((prev) => (after && prev ? [...prev, ...r.items] : r.items));
          setCursor(r.nextCursor);
        },
        () => setFailed(true),
      ),
    [call, patientId, archived],
  );

  // Load, then again whenever an overlay over the record closes (issue, send, sign).
  const own = pathname === `/pacientes/${patientId}`;
  const loaded = useRef<string | null>(null);
  const key = `${patientId}:${archived}`;
  useEffect(() => {
    if (loaded.current === key && !own) return;
    loaded.current = key;
    void load();
  }, [load, own, key]);

  if (!can('documents.document.read')) return null;
  const issue = can('documents.document.issue') && !archivedPatient;

  return (
    <Card
      eyebrow={t('documents.title')}
      count={items?.length || undefined}
      actions={
        issue ? (
          <Button size="sm" variant="nacre" href={`/pacientes/${patientId}/documentos/novo?aba=documentos`}>
            {t('documents.issue')}
          </Button>
        ) : undefined
      }
    >
      <div className="doc-stack">
        <Checkbox label={t('documents.showArchived')} checked={archived} onCheckedChange={setArchived} />
        {failed ? (
          <p className="muted small" role="alert">
            {t('documents.loadFailed')}
          </p>
        ) : items === null ? (
          <Skeleton height={96} />
        ) : items.length === 0 ? (
          <EmptyState size="compact" title={archived ? t('documents.emptyArchived') : t('documents.empty')} />
        ) : (
          <ul className="doc-list">
            {items.map((d) => {
              const st = documentStatus(d);
              return (
                <li key={d.id}>
                  <Link
                    className="doc-row"
                    href={`/pacientes/${patientId}/documentos/${d.id}?aba=documentos`}
                    scroll={false}
                  >
                    <span className="doc-row__main">
                      <span className="doc-row__title">{d.title}</span>
                      <span className="muted small">
                        {t(`documents.kind.${d.kind}`)} ·{' '}
                        {t('documents.issuedOn', { date: fmt.date(d.issuedAt) })}
                      </span>
                    </span>
                    <Pill size="sm" tone={st.tone} dot>
                      {t(st.label)}
                    </Pill>
                  </Link>
                </li>
              );
            })}
          </ul>
        )}
        {cursor && (
          <Button
            variant="ghost"
            size="sm"
            loading={more}
            onClick={() => {
              setMore(true);
              void load(cursor).finally(() => setMore(false));
            }}
          >
            {t('documents.loadMore')}
          </Button>
        )}
      </div>
    </Card>
  );
}
