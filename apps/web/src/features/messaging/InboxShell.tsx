'use client';

import { Avatar, Button, EmptyState, Icon, Pill, PillTabs, SearchField, Skeleton, Title, TopBar, cx } from '@af/ui';
import { GearSix, Plus } from '@af/ui/icons';
import Link from 'next/link';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { ClinicTopActions } from '@/components/shell/ClinicShell';
import { NotificationBell } from '@/features/platform/NotificationBell';
import { useApi } from '@/lib/api/client';
import { useApp } from '@/lib/app-context';
import { useChannel } from '@/lib/realtime';
import { displayName, parseFilter, type ConversationItem, type Counts, type InboxFilter } from './types';
import { useRelativeTime, useWaited } from './useRelativeTime';
import './messaging.css';

const TABS: InboxFilter[] = ['all', 'new', 'care', 'alerts'];
const CHIPS: InboxFilter[] = ['unassigned', 'mine', 'waiting', 'ai_handled'];

/**
 * Secretary AI inbox (screen 10): the conversation list stays mounted (layout) while a
 * conversation opens beside it with its own URL; the filter and search live in the URL, so
 * closing a conversation or an overlay returns exactly where the person was (law 11).
 * On a phone the list and the conversation are two full-screen steps.
 */
export function InboxShell({ children }: { children: ReactNode }) {
  const { t, selection, can } = useApp();
  const { call } = useApi();
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const filter = parseFilter(params.get('filtro'));
  const q = params.get('q') ?? '';
  const [search, setSearch] = useState(q);
  const [items, setItems] = useState<ConversationItem[] | null>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  const [counts, setCounts] = useState<Counts | null>(null);
  const [error, setError] = useState<string | null>(null);
  const selected = /^\/mensagens\/([0-9a-f-]{36})/.exec(pathname)?.[1] ?? null;
  const when = useRelativeTime();
  const waited = useWaited();

  const qs = useCallback(
    (next: { filtro?: InboxFilter; q?: string }) => {
      const p = new URLSearchParams(params.toString());
      if (next.filtro === 'all') p.delete('filtro');
      else if (next.filtro !== undefined) p.set('filtro', next.filtro);
      if (next.q === '') p.delete('q');
      else if (next.q !== undefined) p.set('q', next.q);
      const s = p.toString();
      return s ? `?${s}` : '';
    },
    [params],
  );

  const load = useCallback(
    (after?: string) => {
      const query = {
        filter,
        limit: 40,
        ...(q.length >= 2 ? { q } : {}),
        ...(after ? { cursor: after } : {}),
      };
      return Promise.all([
        call((api) => api.GET('/messaging/conversations', { params: { query } })),
        after ? Promise.resolve(null) : call((api) => api.GET('/messaging/inbox/counts')),
      ]).then(
        ([list, c]) => {
          setItems((prev) => [...(after ? (prev ?? []) : []), ...list.items]);
          setCursor(list.nextCursor);
          if (c) setCounts(c);
          setError(null);
        },
        (e: Error) => setError(e.message),
      );
    },
    [call, filter, q],
  );

  // Reload when the filter changes and whenever an overlay or a conversation closes.
  const atList = !/\/(atribuir|configuracoes|nova)$/.test(pathname);
  const loadedOnce = useRef(false);
  useEffect(() => {
    if (!selection.clinicId || (!atList && loadedOnce.current)) return;
    loadedOnce.current = true;
    void load();
  }, [load, selection.clinicId, atList, selected]);

  // Realtime: any change in the unit's inbox refreshes the list (debounced).
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useChannel(
    selection.orgId && selection.clinicId ? `clinic:${selection.orgId}:${selection.clinicId}:inbox` : null,
    () => {
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(() => void load(), 400);
    },
  );

  const tabCount = (f: InboxFilter) => {
    if (!counts) return undefined;
    const map: Record<InboxFilter, number> = {
      all: counts.all,
      new: counts.new,
      care: counts.care,
      alerts: counts.alerts,
      unassigned: counts.unassigned,
      mine: counts.mine,
      waiting: counts.waiting,
      ai_handled: counts.aiHandled,
    };
    return map[f] > 0 ? map[f] : undefined;
  };

  const tabs = TABS.map((f) => ({ value: f, label: t(`messaging.filter.${f}`), count: tabCount(f) }));

  if (!selection.clinicId) {
    return (
      <div className="page">
        <TopBar title={t('messaging.title')} actions={<ClinicTopActions />} />
        <EmptyState
          size="roomy"
          title={t('messaging.pickUnit.title')}
          description={t('messaging.pickUnit.body')}
        />
      </div>
    );
  }

  return (
    <div className="inbox" data-open={selected ? 'conversation' : 'list'}>
      <section className="inbox-list" aria-label={t('messaging.list.label')}>
        <header className="inbox-list__head">
          <Title level={1} className="inbox-list__title">
            {t('messaging.title')}
          </Title>
          <div className="inbox-list__actions">
            {can('messaging.settings.read') && (
              <Link
                className="af-btn af-btn--ghost af-btn--sm inbox-iconlink"
                href={`/mensagens/configuracoes${qs({})}`}
                scroll={false}
                aria-label={t('messaging.settings.open')}
              >
                <Icon icon={GearSix} />
              </Link>
            )}
            {can('messaging.conversation.reply') && (
              <Link
                className="af-btn af-btn--ghost af-btn--sm inbox-iconlink"
                href={`/mensagens/nova${qs({})}`}
                scroll={false}
                aria-label={t('messaging.new.open')}
              >
                <Icon icon={Plus} />
              </Link>
            )}
            <NotificationBell />
          </div>
        </header>
        <PillTabs
          aria-label={t('messaging.filter.label')}
          size="sm"
          items={tabs}
          value={(TABS as string[]).includes(filter) ? filter : ''}
          onValueChange={(v) =>
            router.replace(`${pathname}${qs({ filtro: v as InboxFilter })}`, { scroll: false })
          }
        />
        <div className="inbox-chips" role="group" aria-label={t('messaging.filter.more')}>
          {CHIPS.map((f) => (
            <button
              key={f}
              type="button"
              className="inbox-chip"
              aria-pressed={filter === f}
              onClick={() =>
                router.replace(`${pathname}${qs({ filtro: filter === f ? 'all' : f })}`, { scroll: false })
              }
            >
              {t(`messaging.filter.${f}`)}
              {tabCount(f) !== undefined && <span className="inbox-chip__count">{tabCount(f)}</span>}
            </button>
          ))}
        </div>
        <SearchField
          size="sm"
          placeholder={t('messaging.search.placeholder')}
          value={search}
          onValueChange={setSearch}
          onSearch={(v) =>
            router.replace(`${pathname}${qs({ q: v.trim().length >= 2 ? v.trim() : '' })}`, { scroll: false })
          }
        />
        {error && (
          <p className="inbox-error" role="alert">
            {error}
          </p>
        )}
        {items === null && !error && (
          <div className="inbox-skeletons" aria-hidden>
            {[0, 1, 2, 3].map((i) => (
              <Skeleton key={i} height={64} />
            ))}
          </div>
        )}
        {items?.length === 0 && (
          <EmptyState
            title={t('messaging.list.empty')}
            description={filter === 'all' ? t('messaging.list.emptyAll') : t('messaging.list.emptyFilter')}
          />
        )}
        <ul className="inbox-items">
          {(items ?? []).map((c) => (
            <li key={c.id}>
              <Link
                href={`/mensagens/${c.id}${qs({})}`}
                scroll={false}
                className={cx('inbox-item', selected === c.id && 'inbox-item--active')}
                aria-current={selected === c.id ? 'page' : undefined}
                data-unread={c.unreadCount > 0 || undefined}
              >
                <Avatar name={displayName(c)} size="md" />
                <span className="inbox-item__main">
                  <span className="inbox-item__top">
                    <span className="inbox-item__name">
                      {c.patient?.name ?? (c.contact.name ? c.contact.name : (c.contact.phoneHint ?? '—'))}
                    </span>
                    {c.lastMessageAt && <time dateTime={c.lastMessageAt}>{when(c.lastMessageAt)}</time>}
                  </span>
                  <span className="inbox-item__preview">{previewText(c, t)}</span>
                  <span className="inbox-item__pills">
                    {c.suggestionReady && (
                      <Pill tone="toxin" size="sm">
                        {t('messaging.pill.suggestion')}
                      </Pill>
                    )}
                    {c.firstContact && (
                      <Pill tone="warn" size="sm">
                        {t('messaging.pill.firstContact')}
                      </Pill>
                    )}
                    {c.care && (
                      <Pill tone={c.care.alertLevel === 'urgent' ? 'err' : 'filler'} size="sm">
                        {t('messaging.pill.care', { day: c.care.day ?? 0 })}
                      </Pill>
                    )}
                    {c.escalationLevel > 0 && (
                      <Pill tone="err" size="sm">
                        {t('messaging.pill.escalated')}
                      </Pill>
                    )}
                    {c.alert && !c.escalationLevel && (
                      <Pill tone="err" size="sm">
                        {t('messaging.pill.alert')}
                      </Pill>
                    )}
                    {c.awaitingSince && !c.escalationLevel && !c.firstContact && (
                      <Pill tone="line" size="sm">
                        {t('messaging.pill.waiting', { since: waited(c.awaitingSince) })}
                      </Pill>
                    )}
                    {c.aiHandled && (
                      <Pill tone="ok" size="sm">
                        {t('messaging.pill.aiHandled')}
                      </Pill>
                    )}
                    {c.assignedTo && (
                      <Pill tone="neutral" size="sm">
                        {c.assignedTo.name}
                      </Pill>
                    )}
                  </span>
                </span>
                {c.unreadCount > 0 && (
                  <span
                    className="inbox-item__unread"
                    aria-label={t('messaging.unread', { count: c.unreadCount })}
                  >
                    {c.unreadCount}
                  </span>
                )}
              </Link>
            </li>
          ))}
        </ul>
        {cursor && (
          <Button variant="ghost" size="sm" onClick={() => void load(cursor)}>
            {t('messaging.list.more')}
          </Button>
        )}
      </section>
      <section className="inbox-detail">{children}</section>
    </div>
  );
}

function previewText(c: ConversationItem, t: ReturnType<typeof useApp>['t']): string {
  const p = c.preview;
  if (!p) return '';
  const prefix = p.direction === 'outbound' ? t('messaging.preview.you') : '';
  if (p.kind === 'media') return `${prefix}${t('messaging.preview.media')}${p.text ? ` · ${p.text}` : ''}`;
  if (p.kind === 'template') return `${prefix}${t('messaging.preview.template')}`;
  return `${prefix}${p.text ?? ''}`;
}
