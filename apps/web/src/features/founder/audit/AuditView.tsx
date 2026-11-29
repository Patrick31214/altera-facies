'use client';

import { unwrap } from '@af/sdk';
import { Button, Card, EmptyState, Field, Icon, Pill, Select, TextInput, TopBar } from '@af/ui';
import { ArrowSquareOut, Funnel, X } from '@phosphor-icons/react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { FounderTopActions } from '@/components/shell/FounderShell';
import { useApi } from '@/lib/api/client';
import { useApp } from '@/lib/app-context';
import { actionLabel, targetHref } from '../activity';
import { ActionError, useFmt, usePaged } from '../shared';
import type { AuditEvent, AuditPage } from '../types';
import { auditHref, auditQuery, type AuditFilters } from './filters';
import '../founder.css';

/** /founder/auditoria: who did what, when, from where, with before/after values (law 16). */
export function AuditView({
  first,
  filters,
  eventId,
  users,
  orgs,
}: {
  first: AuditPage;
  filters: AuditFilters;
  eventId: string | null;
  users: readonly { id: string; name: string }[];
  orgs: readonly { id: string; name: string }[];
}) {
  const { t } = useApp();
  const { api } = useApi();
  const router = useRouter();
  const pathname = usePathname();
  const [draft, setDraft] = useState<AuditFilters>(filters);
  const paged = usePaged(first, (cursor) => unwrap(api.GET('/founder/audit', { params: { query: { cursor, limit: 50, ...auditQuery(filters) } } })));
  const active = Object.values(filters).some(Boolean);

  const apply = (f: AuditFilters) => router.push(auditHref(f), { scroll: false });
  const set = <K extends keyof AuditFilters>(k: K, v: AuditFilters[K]) => setDraft((s) => ({ ...s, [k]: v }));
  const userOptions = [...users];
  if (filters.actorUserId && !users.some((u) => u.id === filters.actorUserId)) userOptions.push({ id: filters.actorUserId, name: filters.actorUserId });
  const orgOptions = [...orgs];
  if (filters.organizationId && !orgs.some((o) => o.id === filters.organizationId)) orgOptions.push({ id: filters.organizationId, name: filters.organizationId });

  // A link to one event (from "Agora") scrolls to it once the list is on screen.
  useEffect(() => {
    if (eventId) document.getElementById(`evento-${eventId}`)?.scrollIntoView({ block: 'center' });
  }, [eventId]);

  return (
    <div className="page">
      <TopBar title={t('founder.audit.title')} subtitle={t('founder.audit.subtitle')} actions={<FounderTopActions />} />
      <Card>
        <form
          className="founder-toolbar"
          aria-label={t('founder.audit.filters')}
          onSubmit={(e) => {
            e.preventDefault();
            apply(draft);
          }}
        >
          <Field label={t('founder.audit.f.action')}>
            <TextInput value={draft.action} maxLength={120} spellCheck={false} placeholder={t('founder.audit.f.actionPlaceholder')} onChange={(e) => set('action', e.target.value.trim())} />
          </Field>
          <Field label={t('founder.audit.f.actor')}>
            <Select
              value={draft.actorUserId || 'all'}
              onValueChange={(v) => set('actorUserId', v === 'all' ? '' : v)}
              options={[{ value: 'all', label: t('founder.audit.f.anyone') }, ...userOptions.map((u) => ({ value: u.id, label: u.name }))]}
            />
          </Field>
          <Field label={t('founder.audit.f.org')}>
            <Select
              value={draft.organizationId || 'all'}
              onValueChange={(v) => set('organizationId', v === 'all' ? '' : v)}
              options={[{ value: 'all', label: t('founder.audit.f.anyOrg') }, ...orgOptions.map((o) => ({ value: o.id, label: o.name }))]}
            />
          </Field>
          <Field label={t('founder.audit.f.targetType')}>
            <TextInput value={draft.targetType} maxLength={60} spellCheck={false} placeholder={t('founder.audit.f.targetTypePlaceholder')} onChange={(e) => set('targetType', e.target.value.trim())} />
          </Field>
          <Field label={t('founder.audit.f.targetId')}>
            <TextInput value={draft.targetId} maxLength={120} spellCheck={false} onChange={(e) => set('targetId', e.target.value.trim())} />
          </Field>
          <Field label={t('founder.audit.f.outcome')}>
            <Select
              value={draft.outcome || 'all'}
              onValueChange={(v) => set('outcome', v === 'all' ? '' : (v as AuditFilters['outcome']))}
              options={[
                { value: 'all', label: t('founder.audit.f.anyOutcome') },
                { value: 'success', label: t('founder.audit.outcome.success') },
                { value: 'denied', label: t('founder.audit.outcome.denied') },
                { value: 'failure', label: t('founder.audit.outcome.failure') },
              ]}
            />
          </Field>
          <div className="row">
            <Button type="submit" leadingIcon={<Icon icon={Funnel} />}>
              {t('founder.audit.apply')}
            </Button>
            {active && (
              <Button variant="ghost" leadingIcon={<Icon icon={X} />} href={pathname}>
                {t('founder.audit.clear')}
              </Button>
            )}
          </div>
        </form>
      </Card>

      <Card eyebrow={t('founder.audit.events')}>
        {paged.rows.length === 0 ? (
          <EmptyState size="compact" title={active ? t('founder.audit.noResults') : t('founder.audit.empty')} />
        ) : (
          <ul className="founder-audit-list" aria-label={t('founder.audit.events')}>
            {paged.rows.map((e) => (
              <li key={e.id}>
                <AuditRow event={e} highlighted={e.id === eventId} filters={filters} orgs={orgs} />
              </li>
            ))}
          </ul>
        )}
        {paged.nextCursor && (
          <div className="founder-more">
            <Button variant="ghost" size="sm" loading={paged.loadingMore} onClick={() => void paged.loadMore()}>
              {t('founder.loadMore')}
            </Button>
          </div>
        )}
        <ActionError error={paged.error} />
      </Card>
    </div>
  );
}

function AuditRow({ event: e, highlighted, filters, orgs }: { event: AuditEvent; highlighted: boolean; filters: AuditFilters; orgs: readonly { id: string; name: string }[] }) {
  const { t } = useApp();
  const fmt = useFmt();
  const label = actionLabel(e.action);
  const target = targetHref(e);
  const orgName = e.organizationId ? (orgs.find((o) => o.id === e.organizationId)?.name ?? e.organizationId) : null;
  const tone = e.outcome === 'success' ? 'ok' : e.outcome === 'denied' ? 'warn' : 'err';
  const outcomeLabel = e.outcome === 'success' ? t('founder.audit.outcome.success') : e.outcome === 'denied' ? t('founder.audit.outcome.denied') : t('founder.audit.outcome.failure');
  const changes = diff(e.before, e.after);

  return (
    <details id={`evento-${e.id}`} className={`founder-audit-row${highlighted ? ' founder-audit-row--target' : ''}`} open={highlighted || undefined}>
      <summary>
        <span className="af-num small">{fmt.dateTime(e.occurredAt)}</span>
        <span>{e.actorName ?? (e.actorType === 'system' ? t('founder.audit.system') : e.actorType)}</span>
        <span className="founder-cell-stack">
          {label ? (
            <>
              <span>{t(label)}</span>
              <span className="founder-mono muted founder-hide-mobile">{e.action}</span>
            </>
          ) : (
            <span className="founder-mono">{e.action}</span>
          )}
        </span>
        <span className="small muted founder-hide-mobile">{e.targetType ? `${e.targetType}${e.targetId ? ` · ${e.targetId.slice(0, 8)}` : ''}` : '—'}</span>
        <Pill size="sm" tone={tone}>
          {outcomeLabel}
        </Pill>
      </summary>
      <div className="founder-audit-row__body">
        <dl className="founder-kv">
          <dt>{t('founder.audit.d.action')}</dt>
          <dd>
            <span className="founder-mono">{e.action}</span>{' '}
            {filters.action !== e.action && (
              <Link className="founder-link small" href={auditHref({ ...filters, action: e.action })}>
                {t('founder.audit.filterThis')}
              </Link>
            )}
          </dd>
          <dt>{t('founder.audit.d.actor')}</dt>
          <dd>
            {e.actorName ?? '—'} <span className="muted small">({e.actorType})</span>{' '}
            {e.actorUserId && filters.actorUserId !== e.actorUserId && (
              <Link className="founder-link small" href={auditHref({ ...filters, actorUserId: e.actorUserId })}>
                {t('founder.audit.filterThis')}
              </Link>
            )}
          </dd>
          {orgName && e.organizationId && (
            <>
              <dt>{t('founder.audit.d.org')}</dt>
              <dd>
                <Link className="founder-link" href={`/founder/clinicas/${e.organizationId}`}>
                  {orgName}
                </Link>{' '}
                {filters.organizationId !== e.organizationId && (
                  <Link className="founder-link small" href={auditHref({ ...filters, organizationId: e.organizationId })}>
                    {t('founder.audit.filterThis')}
                  </Link>
                )}
              </dd>
            </>
          )}
          {e.targetType && (
            <>
              <dt>{t('founder.audit.d.target')}</dt>
              <dd>
                <span className="founder-mono">
                  {e.targetType}
                  {e.targetId ? ` · ${e.targetId}` : ''}
                </span>{' '}
                {target && (
                  <Link className="founder-link small" href={target}>
                    {t('founder.audit.openTarget')} <Icon icon={ArrowSquareOut} size={12} />
                  </Link>
                )}{' '}
                {e.targetId && filters.targetId !== e.targetId && (
                  <Link className="founder-link small" href={auditHref({ ...filters, targetType: e.targetType, targetId: e.targetId })}>
                    {t('founder.audit.historyOfTarget')}
                  </Link>
                )}
              </dd>
            </>
          )}
          {e.reason && (
            <>
              <dt>{t('common.reason')}</dt>
              <dd>{e.reason}</dd>
            </>
          )}
          <dt>{t('founder.audit.d.ip')}</dt>
          <dd className="founder-mono">{e.ip ?? '—'}</dd>
          <dt>{t('founder.audit.d.userAgent')}</dt>
          <dd className="small">{e.userAgent ?? '—'}</dd>
          <dt>{t('founder.audit.d.requestId')}</dt>
          <dd className="founder-mono">{e.requestId ?? '—'}</dd>
          {e.aiProposalId && (
            <>
              <dt>{t('founder.audit.d.aiProposal')}</dt>
              <dd className="founder-mono">{e.aiProposalId}</dd>
            </>
          )}
        </dl>
        {changes.length > 0 && (
          <section className="founder-section" aria-label={t('founder.audit.changes')}>
            <h4 className="af-eyebrow">{t('founder.audit.changes')}</h4>
            <ul className="founder-diff">
              {changes.slice(0, 200).map((c) => (
                <li key={c.path}>
                  <span>{c.path}</span>
                  <span className="founder-diff__before">{c.before}</span>
                  <span className="founder-diff__after">{c.after}</span>
                </li>
              ))}
            </ul>
          </section>
        )}
        {(e.before !== null || e.after !== null || e.metadata !== null) && (
          <details>
            <summary className="small">{t('founder.audit.raw')}</summary>
            <pre className="founder-json">{JSON.stringify({ before: e.before, after: e.after, metadata: e.metadata }, null, 2)}</pre>
          </details>
        )}
      </div>
    </details>
  );
}

/** Field-level differences between two JSON values (dotted paths), for the before/after view. */
export function diff(before: unknown, after: unknown, path = ''): { path: string; before: string; after: string }[] {
  const show = (v: unknown) => (v === undefined ? '∅' : JSON.stringify(v));
  const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
  if (isObj(before) && isObj(after)) {
    const keys = [...new Set([...Object.keys(before), ...Object.keys(after)])].sort();
    return keys.flatMap((k) => diff(before[k], after[k], path ? `${path}.${k}` : k));
  }
  if (Array.isArray(before) && Array.isArray(after)) {
    if (JSON.stringify(before) === JSON.stringify(after)) return [];
    const n = Math.max(before.length, after.length);
    return Array.from({ length: n }, (_, i) => diff(before[i], after[i], `${path}[${i}]`)).flat();
  }
  if (JSON.stringify(before) === JSON.stringify(after)) return [];
  if (before === null && after === undefined) return [];
  return [{ path: path || '·', before: show(before), after: show(after) }];
}
