'use client';

import { ApiError } from '@af/sdk';
import { Button, EmptyState, Pill, Skeleton, useToast } from '@af/ui';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { RouteSheet, useOverlay } from '@/components/overlay/RouteOverlay';
import { useApi } from '@/lib/api/client';
import { useApp } from '@/lib/app-context';
import type { Protocol } from './types';

/** Care protocols (what is sent after each kind of procedure). Each opens its editor over this sheet's page. */
export function ProtocolsSheet({ mode }: { mode: 'intercepted' | 'page' }) {
  const { t } = useApp();
  return (
    <RouteSheet
      mode={mode}
      parentHref="/cuidados"
      size="lg"
      title={t('care.protocols.title')}
      description={t('care.protocols.description')}
    >
      <ProtocolsBody />
    </RouteSheet>
  );
}

function ProtocolsBody() {
  const { t, can } = useApp();
  const { call } = useApi();
  const overlay = useOverlay();
  const toast = useToast();
  const [items, setItems] = useState<Protocol[] | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    call((api) => api.GET('/care/protocols', { params: { query: { includeArchived: true } } })).then(
      (r) => setItems(r.items),
      () => setItems([]),
    );
  }, [call]);
  const manage = can('care.protocol.manage', undefined);
  if (!items) return <Skeleton height={200} />;
  return (
    <div className="msg-section">
      {items.length === 0 && (
        <EmptyState title={t('care.protocols.empty')} description={t('care.protocols.emptyBody')} />
      )}
      <ul className="msg-list">
        {items.map((p) => (
          <li key={p.id}>
            <Link href={`/cuidados/protocolos/${p.id}`} className="conv-card care-protocol">
              <span className="conv-card__title">
                {p.name}{' '}
                <Pill size="sm" tone={p.archived ? 'line' : p.active ? 'ok' : 'warn'}>
                  {p.archived
                    ? t('care.protocols.archived')
                    : p.active
                      ? t('care.protocols.active')
                      : t('care.protocols.inactive')}
                </Pill>
              </span>
              <span className="conv-card__muted">{p.steps.map((s) => `D${s.day}`).join(' · ')}</span>
              <span className="conv-card__muted">
                {t('care.protocols.redFlags', {
                  n: p.redFlagRules.reduce((n, r) => n + r.keywords.length, 0),
                })}
              </span>
            </Link>
          </li>
        ))}
      </ul>
      {manage && (
        <Button
          variant="ghost"
          loading={busy}
          onClick={() => {
            setBusy(true);
            call((api) => api.POST('/care/protocols/defaults', { body: {} })).then(
              (r) => overlay.closeAfterSave(t('care.protocols.installed', { n: r.installed })),
              (e: unknown) => {
                toast.error(e instanceof ApiError ? e.message : undefined);
                setBusy(false);
              },
            );
          }}
        >
          {t('care.protocols.installDefaults')}
        </Button>
      )}
    </div>
  );
}
