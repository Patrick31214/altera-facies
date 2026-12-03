'use client';

import { Button, ChatBubble, EmptyState, Icon, useToast } from '@af/ui';
import { ChatCircleText } from '@af/ui/icons';
import { useRouter } from 'next/navigation';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Composer } from '@/components/chat/Composer';
import { MessageMedia } from '@/components/chat/MessageMedia';
import { formatShortDay, formatTime, sameDay } from '@/lib/format';
import { mergeById } from '@/lib/lists';
import { errorText, usePatient, usePortal } from '@/lib/portal';

interface Message {
  readonly id: string;
  readonly from: 'patient' | 'clinic';
  readonly automatic: boolean;
  readonly text: string | null;
  readonly media: { kind: string | null; url: string | null } | null;
  readonly channel: 'whatsapp' | 'email' | 'portal';
  readonly clinicId: string;
  readonly createdAt: string;
}

interface Page {
  readonly items: readonly Message[];
  readonly nextCursor: string | null;
}

/**
 * Messages with the clinic: every channel in one thread, oldest first, older pages on demand.
 * Opening the thread marks the clinic's messages as read; a message written here reaches the
 * clinic's inbox (and its team is answerable for it, law 10).
 */
export function MessagesThread({ first, unread }: { first: Page; unread: number }) {
  const { t, locale, call } = usePortal();
  const patient = usePatient();
  const router = useRouter();
  const toast = useToast();
  const tz = patient.clinic.timeZone;
  const [older, setOlder] = useState<Message[]>([]);
  const [cursor, setCursor] = useState(first.nextCursor);
  const [loading, setLoading] = useState(false);
  const [pending, setPending] = useState<{ key: string; text: string }[]>([]);
  const [busy, setBusy] = useState(false);
  const end = useRef<HTMLDivElement>(null);

  const messages = useMemo(() => mergeById([...first.items, ...older]).sort((a, b) => a.createdAt.localeCompare(b.createdAt)), [first.items, older]);

  // A new page from the server holds the messages that were shown as sending.
  const [shown, setShown] = useState(first.items);
  if (shown !== first.items) {
    setShown(first.items);
    setPending([]);
  }

  useEffect(() => {
    if (unread === 0) return;
    void call((api) => api.POST('/portal/patients/{patientId}/messages/read', { params: { path: { patientId: patient.patientId } }, body: {} }))
      .then(() => router.refresh())
      .catch(() => undefined);
  }, [unread, call, patient.patientId, router]);

  useEffect(() => {
    end.current?.scrollIntoView({ block: 'end' });
  }, [first.items, pending.length]);

  useEffect(() => {
    const visible = () => document.visibilityState === 'visible' && router.refresh();
    document.addEventListener('visibilitychange', visible);
    return () => document.removeEventListener('visibilitychange', visible);
  }, [router]);

  const loadOlder = async () => {
    if (!cursor) return;
    setLoading(true);
    try {
      const page = await call((api) => api.GET('/portal/patients/{patientId}/messages', { params: { path: { patientId: patient.patientId }, query: { cursor } } }));
      setOlder((prev) => [...prev, ...page.items]);
      setCursor(page.nextCursor);
    } catch (error) {
      toast.error(errorText(t, error));
    } finally {
      setLoading(false);
    }
  };

  const send = async (text: string): Promise<boolean> => {
    const key = crypto.randomUUID();
    setPending((p) => [...p, { key, text }]);
    setBusy(true);
    try {
      await call((api, idem) => api.POST('/portal/patients/{patientId}/messages', { params: { path: { patientId: patient.patientId } }, body: { text, clinicId: patient.clinic.id }, headers: idem }));
      router.refresh();
      return true;
    } catch (error) {
      setPending((p) => p.filter((x) => x.key !== key));
      toast.error(errorText(t, error));
      return false;
    } finally {
      setBusy(false);
    }
  };

  const via = (m: Message) => (m.channel === 'whatsapp' ? ` · ${t('messages.viaWhatsapp')}` : m.channel === 'email' ? ` · ${t('messages.viaEmail')}` : '');

  return (
    <div className="chat">
      <header className="chat__header">
        <div className="chat__who">
          <h1 className="chat__title">{t('messages.title')}</h1>
          <p className="chat__sub">{t('messages.subtitle')}</p>
        </div>
      </header>
      <div className="chat__log" role="log" aria-live="polite">
        {cursor && (
          <Button variant="quiet" size="sm" loading={loading} onClick={() => void loadOlder()}>
            {t('common.loadMore')}
          </Button>
        )}
        {messages.length === 0 && pending.length === 0 && <EmptyState size="compact" icon={<Icon icon={ChatCircleText} />} description={t('messages.none')} />}
        {messages.map((m, i) => {
          const prev = messages[i - 1];
          return (
            <div key={m.id}>
              {(!prev || !sameDay(prev.createdAt, m.createdAt, tz)) && <p className="chat__separator">{formatShortDay(m.createdAt, locale, tz)}</p>}
              <ChatBubble direction={m.from === 'patient' ? 'out' : m.automatic ? 'ai' : 'in'} agent={patient.clinic.name} media={<MessageMedia media={m.media} label={t('messages.attachment')} />} time={`${formatTime(m.createdAt, locale, tz)}${via(m)}`}>
                {m.text}
              </ChatBubble>
            </div>
          );
        })}
        {pending.map((p) => (
          <ChatBubble key={p.key} direction="out" status="sent">
            {p.text}
          </ChatBubble>
        ))}
        <div ref={end} />
      </div>
      <Composer label={t('messages.composer')} sendLabel={t('messages.send')} onSend={send} busy={busy} />
    </div>
  );
}
