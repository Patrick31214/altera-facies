'use client';

import { Button, Card, EmptyState, SearchField, TopBar } from '@af/ui';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useState, useTransition } from 'react';
import { ClinicTopActions } from '@/components/shell/ClinicShell';
import { useApi } from '@/lib/api/client';
import { useApp } from '@/lib/app-context';
import { PriorityPill, StatusPill, useWhen } from '../parts';
import type { ClinicTicketPage, HelpArticleList, HelpTour } from '../types';
import type { HelpParams } from './HelpScreen/shared';

const TOUR_KEYS = ['support.tour.step0', 'support.tour.step1', 'support.tour.step2', 'support.tour.step3'] as const;

export function HelpView({ articles, tour, tickets, params }: { articles: HelpArticleList; tour: HelpTour | null; tickets: ClinicTicketPage | null; params: HelpParams }) {
  const { t, can, selection } = useApp();
  const router = useRouter();
  const pathname = usePathname();
  const when = useWhen();
  const [q, setQ] = useState(params.q);
  const [pending, start] = useTransition();
  const canOpen = can('support.ticket.create', selection.orgId ? { kind: 'organization', orgId: selection.orgId } : { kind: 'any' });

  const go = (next: Partial<HelpParams>) => {
    const p = { ...params, ...next };
    const sp = new URLSearchParams();
    if (p.q) sp.set('q', p.q);
    if (p.categoryId) sp.set('tema', p.categoryId);
    const qs = sp.toString();
    start(() => router.replace(qs ? `${pathname}?${qs}` : pathname, { scroll: false }));
  };
  const qs = (() => {
    const sp = new URLSearchParams();
    if (params.q) sp.set('q', params.q);
    if (params.categoryId) sp.set('tema', params.categoryId);
    const s = sp.toString();
    return s ? `?${s}` : '';
  })();

  return (
    <div className="page">
      <TopBar
        title={t('support.help.title')}
        subtitle={t('support.help.subtitle')}
        actions={
          <div className="topbar-actions">
            {canOpen && (
              <Button href={`/ajuda/novo${qs}`}>
                {t('support.help.newTicket')}
              </Button>
            )}
            <ClinicTopActions />
          </div>
        }
      />
      <div className="sp-help">
        <Card eyebrow={t('support.help.articles')} count={t('support.help.articlesCount', { count: articles.total })} aria-busy={pending}>
          <div className="sp-search" data-tour-step="0">
            <form
              role="search"
              onSubmit={(e) => {
                e.preventDefault();
                go({ q: q.trim() });
              }}
            >
              <SearchField value={q} onValueChange={setQ} onSearch={(v) => go({ q: v.trim() })} placeholder={t('support.help.search')} aria-label={t('support.help.search')} />
            </form>
          </div>
          <nav className="sp-chips" aria-label={t('support.new.category')} data-tour-step="1">
            <Link className="sp-chip" href={params.q ? `${pathname}?q=${encodeURIComponent(params.q)}` : pathname} scroll={false} aria-current={params.categoryId ? undefined : 'page'}>
              {t('support.help.allCategories')}
            </Link>
            {articles.categories.map((c) => {
              const sp = new URLSearchParams();
              if (params.q) sp.set('q', params.q);
              sp.set('tema', c.id);
              return (
                <Link key={c.id} className="sp-chip" href={`${pathname}?${sp.toString()}`} scroll={false} aria-current={params.categoryId === c.id ? 'page' : undefined}>
                  {c.name}
                </Link>
              );
            })}
          </nav>
          {articles.items.length === 0 ? (
            <EmptyState description={t('support.help.noResults')} action={canOpen ? <Button href={`/ajuda/novo${qs}`} variant="ghost">{t('support.help.newTicket')}</Button> : undefined} />
          ) : (
            <ul className="sp-list">
              {articles.items.map((a) => (
                <li key={a.id}>
                  <Link className="sp-item" href={`/ajuda/artigos/${a.slug}${qs}`} scroll={false} aria-label={`${a.title} · ${t('support.help.article', { ref: a.ref })}`}>
                    <span className="sp-item__top">
                      <strong>{a.title}</strong>
                      <span className="muted small">{a.ref}</span>
                    </span>
                    {a.summary && <span className="muted small">{a.summary}</span>}
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </Card>
        <div className="stack">
          {tour && <TourCard tour={tour} />}
          <Card eyebrow={t('support.help.myTickets')} data-tour-step="3">
            {!tickets || tickets.items.length === 0 ? (
              <EmptyState description={t('support.help.noTickets')} />
            ) : (
              <ul className="sp-list">
                {tickets.items.map((tk) => (
                  <li key={tk.id}>
                    <Link className="sp-item" href={`/ajuda/chamados/${tk.id}${qs}`} scroll={false}>
                      <span className="sp-item__top">
                        <strong>{tk.subject}</strong>
                        <span className="muted small">{when(tk.updatedAt)}</span>
                      </span>
                      <span className="sp-item__meta">
                        <span>#{tk.number}</span>
                        <StatusPill status={tk.status} />
                        <PriorityPill priority={tk.priority} />
                      </span>
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </div>
      </div>
    </div>
  );
}

/** The guided tour on the first visit: it can be skipped and resumed. */
function TourCard({ tour }: { tour: HelpTour }) {
  const { t } = useApp();
  const { call } = useApi();
  const [state, setState] = useState(tour);
  const [busy, setBusy] = useState(false);
  const act = (action: 'advance' | 'back' | 'skip' | 'resume' | 'complete' | 'restart') =>
    void (async () => {
      setBusy(true);
      try {
        setState(await call((api) => api.POST('/help/tour', { body: { action } })));
      } finally {
        setBusy(false);
      }
    })();
  if (state.state === 'completed') return null;
  const step = Math.min(state.step, TOUR_KEYS.length - 1);
  if (state.state === 'skipped') {
    return (
      <Card eyebrow={t('support.tour.title')}>
        <div className="sp-tour">
          <p className="small muted">{t('support.tour.skippedNote')}</p>
          <div>
            <Button size="sm" variant="ghost" loading={busy} onClick={() => act('resume')}>
              {t('support.tour.resume')}
            </Button>
          </div>
        </div>
      </Card>
    );
  }
  return (
    <Card eyebrow={t('support.tour.title')}>
      <div className="sp-tour" role="region" aria-live="polite" aria-label={t('support.tour.title')}>
        {state.state === 'not_started' ? (
          <p>{t('support.tour.step0')}</p>
        ) : (
          <>
            <p className="small muted">{t('support.tour.progress', { step: step + 1, steps: state.steps })}</p>
            <p>{t(TOUR_KEYS[step]!)}</p>
          </>
        )}
        <div className="sp-tour__actions">
          {state.state === 'not_started' ? (
            <Button size="sm" loading={busy} onClick={() => act('advance')}>
              {t('support.tour.start')}
            </Button>
          ) : step >= TOUR_KEYS.length - 1 ? (
            <Button size="sm" loading={busy} onClick={() => act('complete')}>
              {t('support.tour.done')}
            </Button>
          ) : (
            <Button size="sm" loading={busy} onClick={() => act('advance')}>
              {t('support.tour.next')}
            </Button>
          )}
          {state.state === 'in_progress' && step > 0 && (
            <Button size="sm" variant="ghost" disabled={busy} onClick={() => act('back')}>
              {t('support.tour.back')}
            </Button>
          )}
          <Button size="sm" variant="quiet" disabled={busy} onClick={() => act('skip')}>
            {t('support.tour.skip')}
          </Button>
        </div>
      </div>
    </Card>
  );
}
