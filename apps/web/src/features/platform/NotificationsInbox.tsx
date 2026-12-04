'use client';

import { Button, EmptyState } from '@af/ui';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { RouteSheet } from '@/components/overlay/RouteOverlay';
import { useApi } from '@/lib/api/client';
import { useApp } from '@/lib/app-context';

interface Item {
  id: string;
  title: string;
  body: string | null;
  link: string;
  readAt: string | null;
  createdAt: string;
  priority: string;
}

/** The in-app inbox (sheet over the current page). Every item goes to the exact place (law 13). */
export function NotificationsInbox({ mode }: { mode: 'intercepted' | 'page' }) {
  const { t, locale, session } = useApp();
  const { call } = useApi();
  const router = useRouter();
  const [items, setItems] = useState<Item[] | null>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  const tz = session?.user.timeZone ?? 'America/Sao_Paulo';
  const load = async (after?: string) => {
    const r = await call((api) => api.GET('/notifications', { params: { query: { limit: 30, ...(after ? { cursor: after } : {}) } } }));
    setItems((prev) => [...(after ? (prev ?? []) : []), ...r.items]);
    setCursor(r.nextCursor);
  };
  useEffect(() => {
    let alive = true;
    call((api) => api.GET('/notifications', { params: { query: { limit: 30 } } })).then(
      (r) => {
        if (!alive) return;
        setItems(r.items);
        setCursor(r.nextCursor);
      },
      () => alive && setItems([]),
    );
    return () => {
      alive = false;
    };
  }, [call]);
  const open = async (n: Item) => {
    if (!n.readAt) await call((api) => api.POST('/notifications/{notificationId}/read', { params: { path: { notificationId: n.id } }, body: {} })).catch(() => undefined);
    router.push(n.link);
  };
  const fmt = new Intl.DateTimeFormat(locale, { dateStyle: 'short', timeStyle: 'short', timeZone: tz });
  return (
    <RouteSheet
      mode={mode}
      parentHref="/inicio"
      title={t('platform.notifications.title')}
      headerAside={
        <Button href="/conta/notificacoes" size="sm" variant="ghost">
          {t('platform.notifications.settings')}
        </Button>
      }
      footer={
        items?.some((i) => !i.readAt) ? (
          <Button
            variant="ghost"
            onClick={() =>
              void call((api) => api.POST('/notifications/read-all', { body: {} })).then(() => setItems((xs) => (xs ?? []).map((x) => ({ ...x, readAt: x.readAt ?? new Date().toISOString() }))))
            }
          >
            {t('platform.notifications.markAll')}
          </Button>
        ) : undefined
      }
    >
      {items && items.length === 0 && <EmptyState title={t('platform.notifications.empty')} />}
      <ul className="notif-list">
        {(items ?? []).map((n) => (
          <li key={n.id}>
            <button type="button" className="notif-item" data-unread={!n.readAt || undefined} data-priority={n.priority} onClick={() => void open(n)}>
              <span className="notif-item__title">{n.title}</span>
              {n.body && <span className="notif-item__body">{n.body}</span>}
              <time className="notif-item__time" dateTime={n.createdAt}>
                {fmt.format(new Date(n.createdAt))}
              </time>
            </button>
          </li>
        ))}
      </ul>
      {cursor && (
        <Button variant="ghost" onClick={() => void load(cursor)}>
          {t('platform.notifications.loadMore')}
        </Button>
      )}
    </RouteSheet>
  );
}
