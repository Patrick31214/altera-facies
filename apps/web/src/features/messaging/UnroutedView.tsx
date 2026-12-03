'use client';

import { ApiError } from '@af/sdk';
import { Button, EmptyState, Field, Pill, SearchField, Select, Skeleton, TopBar, useToast } from '@af/ui';
import { useRouter, useSearchParams } from 'next/navigation';
import { useCallback, useEffect, useState } from 'react';
import { useApi } from '@/lib/api/client';
import { useApp } from '@/lib/app-context';
import { useRelativeTime } from './useRelativeTime';

interface Item {
  id: string;
  phoneHint: string | null;
  profileName: string | null;
  text: string | null;
  receivedAt: string;
}

/** Platform team: messages to the shared number no clinic could be identified for (law 10). */
export function UnroutedView() {
  const { t } = useApp();
  const { call } = useApi();
  const params = useSearchParams();
  const focus = params.get('mensagem');
  const when = useRelativeTime();
  const [items, setItems] = useState<Item[] | null>(null);
  const load = useCallback(
    () =>
      call((api) => api.GET('/messaging/unrouted', { params: { query: { limit: 50 } } })).then(
        (r) => setItems(r.items),
        () => setItems([]),
      ),
    [call],
  );
  useEffect(() => void load(), [load]);
  return (
    <div className="page">
      <TopBar title={t('messaging.unrouted.title')} subtitle={t('messaging.unrouted.subtitle')} />
      {items === null && <Skeleton height={120} />}
      {items?.length === 0 && <EmptyState size="roomy" title={t('messaging.unrouted.empty')} />}
      <ul className="msg-list">
        {(items ?? []).map((m) => (
          <li key={m.id} className="conv-card" data-focus={focus === m.id || undefined}>
            <p className="conv-card__title">
              {m.profileName ?? m.phoneHint}{' '}
              <Pill size="sm" tone="warn">
                {when(m.receivedAt)}
              </Pill>
            </p>
            <p>{m.text}</p>
            <RouteTo id={m.id} onDone={() => void load()} />
          </li>
        ))}
      </ul>
    </div>
  );
}

/** Pick the organization (search) and its unit, then route. */
function RouteTo({ id, onDone }: { id: string; onDone: () => void }) {
  const { t, can } = useApp();
  const { call } = useApi();
  const toast = useToast();
  const router = useRouter();
  const [ticketBusy, setTicketBusy] = useState(false);
  const [q, setQ] = useState('');
  const [orgs, setOrgs] = useState<{ id: string; name: string }[]>([]);
  const [orgId, setOrgId] = useState('');
  const [clinics, setClinics] = useState<{ id: string; name: string }[]>([]);
  const [clinicId, setClinicId] = useState('');
  const [busy, setBusy] = useState(false);
  return (
    <div className="msg-grid2">
      <Field label={t('messaging.unrouted.organization')}>
        <SearchField
          size="sm"
          placeholder={t('messaging.unrouted.searchOrg')}
          value={q}
          onValueChange={(v) => {
            setQ(v);
            if (v.trim().length >= 2)
              call((api) =>
                api.GET('/founder/organizations', { params: { query: { q: v.trim(), limit: 10 } } }),
              ).then(
                (r) => setOrgs(r.items.map((o) => ({ id: o.id, name: o.name }))),
                () => setOrgs([]),
              );
          }}
        />
        {orgs.length > 0 && (
          <Select
            aria-label={t('messaging.unrouted.organization')}
            value={orgId}
            onValueChange={(v) => {
              setOrgId(v);
              setClinicId('');
              call((api) =>
                api.GET('/founder/organizations/{organizationId}', {
                  params: { path: { organizationId: v } },
                }),
              ).then(
                (o) => setClinics(o.clinics.map((c) => ({ id: c.id, name: c.name }))),
                () => setClinics([]),
              );
            }}
            options={orgs.map((o) => ({ value: o.id, label: o.name }))}
          />
        )}
      </Field>
      <Field label={t('messaging.unrouted.clinic')}>
        <Select
          value={clinicId}
          disabled={clinics.length === 0}
          onValueChange={setClinicId}
          options={clinics.map((c) => ({ value: c.id, label: c.name }))}
        />
      </Field>
      <Button
        size="sm"
        loading={busy}
        disabled={!clinicId}
        onClick={() => {
          setBusy(true);
          call((api) =>
            api.POST('/messaging/unrouted/{unroutedId}/route', {
              params: { path: { unroutedId: id } },
              body: { clinicId },
            }),
          ).then(
            () => {
              toast.success(t('messaging.unrouted.routed'));
              onDone();
            },
            (e: unknown) => {
              toast.error(e instanceof ApiError ? e.message : undefined);
              setBusy(false);
            },
          );
        }}
      >
        {t('messaging.unrouted.route')}
      </Button>
      <Button
        size="sm"
        variant="ghost"
        loading={ticketBusy}
        title={t('messaging.unrouted.toTicketHint')}
        onClick={() => {
          setTicketBusy(true);
          call((api) =>
            api.POST('/messaging/unrouted/{unroutedId}/support-ticket', {
              params: { path: { unroutedId: id } },
              body: { organizationId: orgId || null },
            }),
          ).then(
            (r) => {
              toast.success(t('messaging.unrouted.ticketOpened', { number: r.number }));
              // Straight to the ticket when this person works the support queue (law 13).
              if (can('platform.ticket.read')) router.push(`/founder/suporte?chamado=${r.ticketId}`);
              else onDone();
            },
            (e: unknown) => {
              toast.error(e instanceof ApiError ? e.message : undefined);
              setTicketBusy(false);
            },
          );
        }}
      >
        {t('messaging.unrouted.toTicket')}
      </Button>
    </div>
  );
}
