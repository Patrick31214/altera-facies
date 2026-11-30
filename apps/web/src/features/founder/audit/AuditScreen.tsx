import { EmptyState, TopBar } from '@af/ui';
import { FounderTopActions } from '@/components/shell/FounderShell';
import { load, serverApi } from '@/lib/api/server';
import { getT } from '@/lib/locale';
import { AuditView } from './AuditView';
import { auditQuery, type AuditFilters } from './filters';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function auditFiltersOf(sp: Record<string, string | string[] | undefined>): { filters: AuditFilters; eventId: string | null } {
  const s = (k: string, max: number) => (typeof sp[k] === 'string' ? (sp[k]).trim().slice(0, max) : '');
  const outcome = s('resultado', 10);
  const actor = s('ator', 36);
  const org = s('org', 36);
  const evento = s('evento', 36);
  return {
    filters: {
      action: s('action', 120),
      actorUserId: UUID.test(actor) ? actor : '',
      targetType: s('alvo', 60),
      targetId: s('alvoId', 120),
      outcome: outcome === 'success' || outcome === 'denied' || outcome === 'failure' ? outcome : '',
      organizationId: UUID.test(org) ? org : '',
    },
    eventId: UUID.test(evento) ? evento : null,
  };
}

/** Loads /founder/auditoria (filters from the URL), the people and organizations for the filters. */
export async function AuditScreen({ filters, eventId }: { filters: AuditFilters; eventId: string | null }) {
  const api = await serverApi();
  const [first, users, orgs] = await Promise.all([
    load(api.GET('/founder/audit', { params: { query: { limit: 50, ...auditQuery(filters) } } })),
    load(api.GET('/founder/users', { params: { query: { limit: 200 } } })),
    load(api.GET('/founder/organizations', { params: { query: { limit: 200 } } })),
  ]);
  if (!first) {
    const t = await getT();
    return (
      <div className="page">
        <TopBar title={t('founder.audit.title')} actions={<FounderTopActions />} />
        <EmptyState title={t('founder.forbidden.title')} description={t('founder.forbidden.body')} />
      </div>
    );
  }
  return (
    <AuditView
      key={JSON.stringify(filters)}
      first={first}
      filters={filters}
      eventId={eventId}
      users={(users?.items ?? []).map((u) => ({ id: u.id, name: `${u.displayName} · ${u.email}` }))}
      orgs={(orgs?.items ?? []).map((o) => ({ id: o.id, name: o.name }))}
    />
  );
}
