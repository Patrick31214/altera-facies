'use client';

import { Avatar, Button, Card, ComingSoon, EmptyState, Field, KpiTile, Pill, PillTabs, SearchField, SegmentedControl, Select, Textarea, Toggle, TopBar } from '@af/ui';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useState, useTransition } from 'react';
import { FounderTopActions } from '@/components/shell/FounderShell';
import type { MessageKey } from '@/i18n';
import { useApi } from '@/lib/api/client';
import { useApp } from '@/lib/app-context';
import { ActionError, ReasonModal, useFmt, usePaged } from '../../founder/shared';
import { Paragraphs, PriorityPill, StatusPill, durationLabel, useWhen } from '../parts';
import { CHANNELS, PRIORITIES, type Channel, type DeskList, type DeskOverview, type DeskRow, type DeskTicket, type Macro } from '../types';
import { viewSlug, type DeskParams } from './DeskScreen';
import '../../founder/founder.css';

const DESK_VIEW_ORDER = ['open', 'mine', 'unassigned', 'breached', 'resolved', 'all'] as const;

export function DeskView({ overview, list, ticket, macros, params }: { overview: DeskOverview; list: DeskList; ticket: DeskTicket | null; macros: readonly Macro[]; params: DeskParams }) {
  const { t } = useApp();
  const router = useRouter();
  const pathname = usePathname();
  const [pending, start] = useTransition();

  const hrefFor = (next: Partial<DeskParams>) => {
    const p = { ...params, ...next };
    const sp = new URLSearchParams();
    if (p.view !== 'open') sp.set('vista', viewSlug(p.view));
    if (p.channel) sp.set('canal', p.channel);
    if (p.q) sp.set('q', p.q);
    if (p.ticketId) sp.set('chamado', p.ticketId);
    const qs = sp.toString();
    return qs ? `${pathname}?${qs}` : pathname;
  };
  const navigate = (next: Partial<DeskParams>) => start(() => router.replace(hrefFor(next), { scroll: false }));
  const keep = hrefFor({}).replace(pathname, '');
  const listQs = new URLSearchParams(keep.replace(/^\?/, ''));
  listQs.delete('chamado');
  const sub = (path: string) => `/founder/suporte/${path}${listQs.toString() ? `?${listQs.toString()}` : ''}`;

  return (
    <div className="page">
      <TopBar
        title={t('support.desk.title')}
        subtitle={t('support.desk.open', { count: overview.open })}
        actions={
          <div className="topbar-actions">
            <Button variant="ghost" size="sm" href={sub('artigos')}>
              {t('support.desk.manageArticles')}
            </Button>
            <Button variant="ghost" size="sm" href={sub('macros')}>
              {t('support.desk.manageMacros')}
            </Button>
            <Button variant="ghost" size="sm" href={sub('configuracoes')}>
              {t('support.desk.settings')}
            </Button>
            <FounderTopActions />
          </div>
        }
      />
      <div className="sp-desk" data-selected={ticket ? 'true' : 'false'} aria-busy={pending}>
        <section className="sp-desk__list" aria-label={t('support.desk.title')}>
          <QueueList key={`${params.view}|${params.channel ?? ''}|${params.q}`} list={list} params={params} hrefFor={hrefFor} navigate={navigate} />
        </section>
        <section className="sp-desk__conversation" aria-label={ticket ? t('support.ticket.title', { number: ticket.number }) : t('support.desk.pick')}>
          {ticket ? (
            <Conversation key={ticket.id} ticket={ticket} macros={macros} team={overview.team} backHref={hrefFor({ ticketId: null })} />
          ) : (
            <Card>
              <EmptyState description={t('support.desk.pick')} />
            </Card>
          )}
        </section>
        <aside className="sp-desk__side" aria-label={t('support.desk.teamNow')}>
          <SidePanel overview={overview} articlesHref={sub('artigos')} />
        </aside>
      </div>
    </div>
  );
}

function QueueList({ list, params, hrefFor, navigate }: { list: DeskList; params: DeskParams; hrefFor: (p: Partial<DeskParams>) => string; navigate: (p: Partial<DeskParams>) => void }) {
  const { t } = useApp();
  const { call } = useApi();
  const when = useWhen();
  const [q, setQ] = useState(params.q);
  const paged = usePaged<DeskRow>(list, (cursor) =>
    call((api) => api.GET('/founder/support/tickets', { params: { query: { view: params.view, cursor, limit: 50, ...(params.channel ? { channel: params.channel } : {}), ...(params.q ? { q: params.q } : {}) } } })),
  );
  const channelCount = (c: Channel) => list.counts.byChannel[c] ?? 0;
  return (
    <Card padding="sm">
      <div className="stack">
        <PillTabs
          aria-label={t('support.desk.title')}
          size="sm"
          value={params.view}
          onValueChange={(v) => navigate({ view: v as DeskParams['view'], ticketId: null })}
          items={DESK_VIEW_ORDER.map((v) => ({ value: v, label: t(`support.desk.views.${v}` as MessageKey) }))}
        />
        <SegmentedControl
          aria-label={t('support.channel.all')}
          size="sm"
          value={params.channel ?? 'all'}
          onValueChange={(v) => navigate({ channel: v === 'all' ? null : (v), ticketId: null })}
          options={[
            { value: 'all', label: t('support.channel.all') },
            ...CHANNELS.filter((c) => c !== 'phone' || channelCount(c) > 0).map((c) => ({ value: c, label: `${t(`support.channel.${c}` as MessageKey)}${channelCount(c) ? ` ${channelCount(c)}` : ''}` })),
          ]}
        />
        <form
          role="search"
          onSubmit={(e) => {
            e.preventDefault();
            navigate({ q: q.trim(), ticketId: null });
          }}
        >
          <SearchField size="sm" value={q} onValueChange={setQ} onSearch={(v) => navigate({ q: v.trim(), ticketId: null })} placeholder={t('support.desk.search')} aria-label={t('support.desk.search')} />
        </form>
        {paged.rows.length === 0 ? (
          <EmptyState description={t('support.desk.empty')} />
        ) : (
          <ul className="sp-list">
            {paged.rows.map((r) => (
              <li key={r.id}>
                <Link className="sp-item" href={hrefFor({ ticketId: r.id })} scroll={false} aria-current={params.ticketId === r.id ? 'true' : undefined}>
                  <span className="sp-item__top">
                    <span className="sp-row">
                      <Avatar name={r.organizationName ?? r.subject} size="sm" />
                      <strong>{r.organizationName ?? t('support.ticket.team')}</strong>
                    </span>
                    <time className="muted small" dateTime={r.lastActivityAt}>
                      {when(r.lastActivityAt)}
                    </time>
                  </span>
                  <span className="small">{r.subject}</span>
                  <span className="sp-item__meta">
                    <span>#{r.number}</span>
                    <PriorityPill priority={r.priority} />
                    {r.planName && <span>{r.planName}</span>}
                    {(r.firstResponseSla === 'breached' || r.resolutionSla === 'breached') && <Pill tone="err">{t('support.desk.slaBreached')}</Pill>}
                    {r.firstResponseSla === 'at_risk' && <Pill tone="warn">{t('support.desk.slaAtRisk')}</Pill>}
                    {r.escalationLevel > 0 && <Pill tone="toxin">{t('support.desk.escalated')}</Pill>}
                    {!r.assigneeUserId && <Pill tone="warn">{t('support.desk.unassigned')}</Pill>}
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        )}
        {paged.nextCursor && (
          <Button variant="ghost" size="sm" loading={paged.loadingMore} onClick={() => void paged.loadMore()}>
            {t('founder.loadMore')}
          </Button>
        )}
      </div>
    </Card>
  );
}

function Conversation({ ticket: initial, macros, team, backHref }: { ticket: DeskTicket; macros: readonly Macro[]; team: DeskOverview['team']; backHref: string }) {
  const { t, can } = useApp();
  const { call } = useApi();
  const router = useRouter();
  const fmt = useFmt();
  const when = useWhen();
  const [ticket, setTicket] = useState(initial);
  const [body, setBody] = useState('');
  const [internal, setInternal] = useState(false);
  const [macroId, setMacroId] = useState('');
  const [editing, setEditing] = useState<string | null>(null);
  const [editBody, setEditBody] = useState('');
  const [escalating, setEscalating] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [seen, setSeen] = useState(initial);
  if (seen !== initial) {
    setSeen(initial);
    setTicket(initial);
  }
  const reply = can('platform.ticket.reply', { kind: 'platform' });
  const manage = can('platform.ticket.manage', { kind: 'platform' });
  const closed = ticket.status === 'closed';

  const run = (key: string, fn: () => Promise<DeskTicket>) =>
    void (async () => {
      setBusy(key);
      setError(null);
      try {
        setTicket(await fn());
        router.refresh();
      } catch (e) {
        setError(e);
      } finally {
        setBusy(null);
      }
    })();
  const send = (status?: 'resolved') =>
    run(status ?? 'reply', async () => {
      const r = await call((api) =>
        api.POST('/founder/support/tickets/{ticketId}/messages', {
          params: { path: { ticketId: ticket.id } },
          body: { visibility: internal ? 'internal' : 'public', ...(body.trim() ? { body: body.trim() } : {}), ...(macroId && !body.trim() ? { macroId } : {}), ...(status ? { status } : {}) },
        }),
      );
      setBody('');
      setMacroId('');
      return r;
    });
  const pendingSuggestion = ticket.suggestions.find((s) => s.status === 'suggested');
  const failed = ticket.suggestions[0]?.status === 'failed';
  const ctx = ticket.context as { planName?: string | null; city?: string | null; region?: string | null; customerSince?: string };
  const diagnostics = ticket.diagnostics.map((d) => t(`support.desk.diag.${d}` as MessageKey)).join(' · ');

  return (
    <Card>
      <div className="stack stack--lg">
        <div className="sp-conv-head">
          <div className="sp-row">
            <Link href={backHref} scroll={false} className="small muted" aria-label={t('support.desk.back')}>
              ←
            </Link>
            <Avatar name={ticket.organizationName ?? ticket.subject} />
            <div>
              <strong>{ticket.organizationName ?? ticket.subject}</strong>
              <div className="muted small">
                {[ctx.planName, [ctx.city, ctx.region].filter(Boolean).join(' · '), ctx.customerSince ? t('support.desk.customerSince', { date: fmt.dateMedium(ctx.customerSince) }) : null].filter(Boolean).join(' · ')}
              </div>
            </div>
          </div>
          {reply && !closed && (
            <div className="sp-conv-head__actions">
              {ticket.status !== 'resolved' && (
                <Button variant="ghost" size="sm" onClick={() => setEscalating(true)}>
                  {t('support.desk.escalate')}
                </Button>
              )}
              {ticket.status === 'resolved' ? (
                manage && (
                  <Button size="sm" variant="ghost" loading={busy === 'reopen'} onClick={() => run('reopen', () => call((api) => api.PATCH('/founder/support/tickets/{ticketId}', { params: { path: { ticketId: ticket.id } }, body: { status: 'open' } })))}>
                    {t('support.desk.reopen')}
                  </Button>
                )
              ) : (
                <Button size="sm" loading={busy === 'resolved'} onClick={() => run('resolved', () => call((api) => api.POST('/founder/support/tickets/{ticketId}/messages', { params: { path: { ticketId: ticket.id } }, body: { visibility: 'public', status: 'resolved' } })))}>
                  {t('support.desk.resolve')}
                </Button>
              )}
            </div>
          )}
        </div>
        <div className="sp-row">
          <strong>{ticket.subject}</strong>
          <span className="muted small">#{ticket.number}</span>
          <StatusPill status={ticket.status} team />
          <PriorityPill priority={ticket.priority} />
          {ticket.satisfaction && <Pill tone="line">{t('support.desk.rating', { n: ticket.satisfaction.score })}</Pill>}
        </div>
        {manage && (
          <div className="sp-grid-form">
            <Field label={t('support.desk.assignee')}>
              <Select
                value={ticket.assigneeUserId ?? ''}
                placeholder={t('support.desk.unassigned')}
                onValueChange={(v) => run('assign', () => call((api) => api.POST('/founder/support/tickets/{ticketId}/assign', { params: { path: { ticketId: ticket.id } }, body: { userId: v === 'auto' ? null : v } })))}
                options={[
                  { value: 'auto', label: t('support.desk.assignAuto') },
                  ...team.map((m) => ({ value: m.userId, label: `${m.name} · ${t(`support.desk.level.${m.level}` as MessageKey)}` })),
                  ...(ticket.assigneeUserId && !team.some((m) => m.userId === ticket.assigneeUserId) ? [{ value: ticket.assigneeUserId, label: ticket.assigneeName ?? '—' }] : []),
                ]}
              />
            </Field>
            <Field label={t('support.desk.priority')}>
              <Select
                value={ticket.priority}
                onValueChange={(v) => run('priority', () => call((api) => api.PATCH('/founder/support/tickets/{ticketId}', { params: { path: { ticketId: ticket.id } }, body: { priority: v } })))}
                options={PRIORITIES.map((p) => ({ value: p, label: t(`support.priority.${p}` as MessageKey) }))}
              />
            </Field>
          </div>
        )}

        <ol className="sp-thread">
          {ticket.messages.map((m, i) => (
            <li key={m.id} className={m.visibility === 'internal' ? 'sp-bubble sp-bubble--internal sp-bubble--mine' : m.authorType === 'agent' ? 'sp-bubble sp-bubble--mine' : 'sp-bubble'}>
              <div className="sp-bubble__who">
                <strong>{m.authorName ?? (m.authorType === 'customer' ? (ticket.organizationName ?? '') : t('support.ticket.team'))}</strong>
                {m.visibility === 'internal' && <span>· {t('support.desk.internal')}</span>}
                <time dateTime={m.createdAt}>{when(m.createdAt)}</time>
              </div>
              <Paragraphs text={m.body} />
              {i === 0 && diagnostics && <p className="sp-diagnostic">{t('support.desk.diagnostic', { text: diagnostics })}</p>}
            </li>
          ))}
        </ol>
        {ticket.attachments.length > 0 && (
          <p className="muted small">
            {t('support.desk.attachments')}: {ticket.attachments.map((a) => a.name).join(', ')}
          </p>
        )}

        {/* AI-suggested reply: proposed by the platform AI engine, always sent by a person. */}
        {pendingSuggestion ? (
          <section className="sp-suggestion" aria-label={t('support.desk.suggested')}>
            <span className="af-eyebrow">{pendingSuggestion.article ? t('support.desk.suggestedFrom', { ref: pendingSuggestion.article.ref }) : t('support.desk.suggested')}</span>
            {editing === pendingSuggestion.id ? (
              <Textarea value={editBody} rows={5} maxLength={20_000} aria-label={t('support.desk.suggestEdit')} onChange={(e) => setEditBody(e.target.value)} />
            ) : (
              <Paragraphs text={pendingSuggestion.body ?? ''} />
            )}
            {reply && (
              <div className="sp-row">
                {editing === pendingSuggestion.id ? (
                  <Button size="sm" loading={busy === 'edit'} disabled={!editBody.trim()} onClick={() => run('edit', () => call((api) => api.POST('/founder/support/tickets/{ticketId}/suggestions/{suggestionId}/decide', { params: { path: { ticketId: ticket.id, suggestionId: pendingSuggestion.id } }, body: { decision: 'edit', body: editBody.trim() } })))}>
                    {t('support.desk.suggestSend')}
                  </Button>
                ) : (
                  <Button size="sm" loading={busy === 'send'} onClick={() => run('send', () => call((api) => api.POST('/founder/support/tickets/{ticketId}/suggestions/{suggestionId}/decide', { params: { path: { ticketId: ticket.id, suggestionId: pendingSuggestion.id } }, body: { decision: 'send' } })))}>
                    {t('support.desk.suggestSend')}
                  </Button>
                )}
                {editing !== pendingSuggestion.id && (
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => {
                      setEditing(pendingSuggestion.id);
                      setEditBody(pendingSuggestion.body ?? '');
                    }}
                  >
                    {t('support.desk.suggestEdit')}
                  </Button>
                )}
                {pendingSuggestion.article && (
                  <Button size="sm" variant="ghost" href={`/founder/suporte/artigos/${pendingSuggestion.article.id}`}>
                    {t('support.desk.openArticle')}
                  </Button>
                )}
                <Button size="sm" variant="quiet" loading={busy === 'discard'} onClick={() => run('discard', () => call((api) => api.POST('/founder/support/tickets/{ticketId}/suggestions/{suggestionId}/decide', { params: { path: { ticketId: ticket.id, suggestionId: pendingSuggestion.id } }, body: { decision: 'discard' } })))}>
                  {t('support.desk.suggestDiscard')}
                </Button>
              </div>
            )}
          </section>
        ) : ticket.suggestionsAvailable ? (
          reply &&
          !closed && (
            <div className="sp-row">
              <Button size="sm" variant="nacre" loading={busy === 'suggest'} onClick={() => run('suggest', () => call((api) => api.POST('/founder/support/tickets/{ticketId}/suggestions', { params: { path: { ticketId: ticket.id } }, body: {} })))}>
                {t('support.desk.askSuggestion')}
              </Button>
              {failed && <span className="muted small">{t('support.desk.suggestionFailed')}</span>}
            </div>
          )
        ) : (
          <div className="sp-row">
            <span className="small">{t('support.desk.suggestionsSoon')}</span>
            <ComingSoon />
          </div>
        )}
        {ticket.relatedArticles.length > 0 && (
          <div className="sp-row small">
            <span className="muted">{t('support.desk.relatedArticles')}:</span>
            {ticket.relatedArticles.map((a) => (
              <Link key={a.id} href={`/founder/suporte/artigos/${a.id}`}>
                {a.ref} {a.title}
              </Link>
            ))}
          </div>
        )}

        {reply && !closed && (
          <form
            className="sp-composer"
            onSubmit={(e) => {
              e.preventDefault();
              send();
            }}
          >
            <Textarea
              value={body}
              rows={3}
              maxLength={20_000}
              aria-label={internal ? t('support.desk.internalNote') : t('support.desk.sendReply')}
              placeholder={internal ? t('support.desk.notePlaceholder') : t('support.desk.replyPlaceholder')}
              onChange={(e) => setBody(e.target.value)}
            />
            <div className="sp-composer__bar">
              <div className="sp-row">
                <label className="sp-row small">
                  <Toggle checked={internal} onCheckedChange={setInternal} aria-label={t('support.desk.internalNote')} size="sm" />
                  {t('support.desk.internalNote')}
                </label>
                {!internal && macros.length > 0 && (
                  <Select size="sm" aria-label={t('support.desk.macro')} value={macroId} placeholder={t('support.desk.chooseMacro')} onValueChange={setMacroId} options={macros.map((m) => ({ value: m.id, label: m.name }))} />
                )}
              </div>
              <div className="sp-row">
                {!internal && ticket.status !== 'resolved' && (
                  <Button variant="ghost" size="sm" loading={busy === 'resolved'} disabled={!body.trim() && !macroId} onClick={() => send('resolved')}>
                    {t('support.desk.sendAndResolve')}
                  </Button>
                )}
                <Button type="submit" size="sm" loading={busy === 'reply'} disabled={!body.trim() && !macroId}>
                  {internal ? t('support.desk.sendNote') : t('support.desk.sendReply')}
                </Button>
              </div>
            </div>
          </form>
        )}
        <ActionError error={error} />
      </div>
      <ReasonModal
        open={escalating}
        onOpenChange={setEscalating}
        title={t('support.desk.escalate')}
        description={t('support.desk.escalateReason')}
        confirmLabel={t('support.desk.escalate')}
        onConfirm={async (reason) => {
          setTicket(await call((api) => api.POST('/founder/support/tickets/{ticketId}/escalate', { params: { path: { ticketId: ticket.id } }, body: { reason } })));
          router.refresh();
        }}
      />
    </Card>
  );
}

function SidePanel({ overview, articlesHref }: { overview: DeskOverview; articlesHref: string }) {
  const { t, locale } = useApp();
  const fmt = useFmt();
  const m = overview.metrics30d;
  return (
    <>
      <div className="sp-banner" role="status">
        <strong>{t('support.desk.nobodyTitle')}</strong>
        <span className="small">{overview.everyoneAnswered ? t('support.desk.nobodyBody') : t('support.desk.nobodyAlert', { count: overview.unassigned })}</span>
      </div>
      <div className="sp-metrics">
        <KpiTile label={t('support.desk.firstResponse')} value={m.firstResponseAvgSeconds === null ? '—' : durationLabel(m.firstResponseAvgSeconds, locale)} />
        <KpiTile label={t('support.desk.satisfaction')} value={m.satisfactionAvg === null ? '—' : new Intl.NumberFormat(locale, { minimumFractionDigits: 1 }).format(m.satisfactionAvg)} />
        <KpiTile label={t('support.desk.resolved')} value={m.resolvedBp === null ? '—' : fmt.pct(m.resolvedBp, 0)} />
        <KpiTile label={t('support.desk.slaOnTime')} value={m.slaOnTimeBp === null ? '—' : fmt.pct(m.slaOnTimeBp, 0)} />
      </div>
      <Card eyebrow={t('support.desk.teamNow')}>
        {overview.team.length === 0 ? (
          <p className="small muted">—</p>
        ) : (
          <ul className="sp-team">
            {overview.team.map((p) => (
              <li key={p.userId}>
                <span>
                  <span className={`sp-dot sp-dot--${p.status}`} aria-hidden="true" />
                  {p.name.split(' ')[0]} · {t(`support.desk.level.${p.level}` as MessageKey)}
                </span>
                <span className="muted">{p.status === 'available' ? t('support.desk.openCount', { count: p.open }) : t(`support.desk.agentStatus.${p.status}` as MessageKey)}</span>
              </li>
            ))}
          </ul>
        )}
      </Card>
      <Card eyebrow={t('support.desk.helpCenter')}>
        <p className="small">{t('support.desk.helpCenterBody', { count: overview.helpCenter.articles })}</p>
        <Button variant="ghost" size="sm" href={articlesHref}>
          {t('support.desk.manageArticles')}
        </Button>
      </Card>
    </>
  );
}

