'use client';

import { Button, EmptyState, Sheet, SkeletonText, useToast } from '@af/ui';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useState } from 'react';
import { formatDayTime } from '@/lib/format';
import { errorText, usePatient, usePortal } from '@/lib/portal';

interface Notification {
  readonly id: string;
  readonly title: string;
  readonly body: string | null;
  readonly link: string;
  readonly read: boolean;
  readonly createdAt: string;
}

/** The patient's notifications (`?avisos=1`); each goes straight to what it is about (law 13). */
export default function NotificationsSheet({ onClose }: { onClose: () => void }) {
  const { t, locale, call } = usePortal();
  const patient = usePatient();
  const router = useRouter();
  const toast = useToast();
  const [items, setItems] = useState<Notification[] | null>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  const [unread, setUnread] = useState(0);
  const [loading, setLoading] = useState(false);

  const fetchPage = useCallback((after: string | null) => call((api) => api.GET('/portal/notifications', { params: { query: after ? { cursor: after } : {} } })), [call]);

  useEffect(() => {
    let live = true;
    fetchPage(null)
      .then((page) => {
        if (!live) return;
        setItems(page.items);
        setCursor(page.nextCursor);
        setUnread(page.unread);
      })
      .catch((error: unknown) => {
        if (!live) return;
        toast.error(errorText(t, error));
        setItems([]);
      });
    return () => {
      live = false;
    };
  }, [fetchPage, t, toast]);

  const loadMore = async (after: string) => {
    setLoading(true);
    try {
      const page = await fetchPage(after);
      setItems((prev) => [...(prev ?? []), ...page.items]);
      setCursor(page.nextCursor);
      setUnread(page.unread);
    } catch (error) {
      toast.error(errorText(t, error));
    } finally {
      setLoading(false);
    }
  };

  const markRead = async (ids?: string[]) => {
    try {
      await call((api) => api.POST('/portal/notifications/read', { body: ids ? { ids } : {} }));
      setItems((prev) => prev?.map((n) => (!ids || ids.includes(n.id) ? { ...n, read: true } : n)) ?? prev);
      setUnread((n) => (ids ? Math.max(0, n - ids.length) : 0));
      router.refresh();
    } catch (error) {
      toast.error(errorText(t, error));
    }
  };

  const openItem = (n: Notification) => {
    if (!n.read) void markRead([n.id]);
    router.push(n.link);
  };

  return (
    <Sheet
      open
      onOpenChange={(open) => !open && onClose()}
      title={t('notifications.title')}
      closeLabel={t('common.close')}
      footer={
        unread > 0 ? (
          <Button variant="ghost" fullWidth onClick={() => void markRead()}>
            {t('notifications.markAll')}
          </Button>
        ) : undefined
      }
    >
      {items === null ? (
        <SkeletonText lines={4} />
      ) : items.length === 0 ? (
        <EmptyState size="compact" title={t('notifications.empty')} />
      ) : (
        <ul className="portal-list">
          {items.map((n) => (
            <li key={n.id}>
              <button type="button" className={n.read ? 'portal-notification' : 'portal-notification portal-notification--unread'} onClick={() => openItem(n)}>
                <span className="portal-notification__title">{n.title}</span>
                {n.body && <span className="portal-notification__body">{n.body}</span>}
                <span className="portal-notification__time">{formatDayTime(n.createdAt, locale, patient.clinic.timeZone)}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {cursor && (
        <Button variant="quiet" fullWidth loading={loading} onClick={() => void loadMore(cursor)}>
          {t('common.loadMore')}
        </Button>
      )}
    </Sheet>
  );
}
