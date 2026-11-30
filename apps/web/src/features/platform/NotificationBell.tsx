'use client';

import { Bell } from '@phosphor-icons/react/dist/ssr';
import { Icon } from '@af/ui';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { useApi } from '@/lib/api/client';
import { useApp } from '@/lib/app-context';
import { useChannel } from '@/lib/realtime';

/** The bell in the top bar: live unread count; opens the inbox over the current page. */
export function NotificationBell() {
  const { t, session } = useApp();
  const { call } = useApi();
  const [count, setCount] = useState<number | null>(null);
  const refresh = () => void call((api) => api.GET('/notifications/unread-count')).then((r) => setCount(r.unreadCount)).catch(() => undefined);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(refresh, []);
  useChannel(session ? `user:${session.user.id}` : null, (e) => {
    if (e.type === 'notification.created') setCount((n) => (n ?? 0) + 1);
  });
  useEffect(() => {
    const nav = navigator as Navigator & { setAppBadge?: (n?: number) => Promise<void>; clearAppBadge?: () => Promise<void> };
    if (count === null) return;
    void (count > 0 ? nav.setAppBadge?.(count) : nav.clearAppBadge?.())?.catch(() => undefined);
  }, [count]);
  const label = count ? `${t('platform.notifications.open')} · ${t('platform.notifications.unread', { n: count })}` : t('platform.notifications.open');
  return (
    <Link href="/notificacoes" scroll={false} className="notif-bell" aria-label={label} onClick={() => setTimeout(refresh, 1500)}>
      <Icon icon={Bell} size={20} />
      {!!count && <span className="notif-bell__count" aria-hidden="true">{count > 99 ? '99+' : count}</span>}
    </Link>
  );
}
