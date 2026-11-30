'use client';

import { ApiError } from '@af/sdk';
import { Button, EmptyState, SearchField, useToast } from '@af/ui';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { RouteModal } from '@/components/overlay/RouteOverlay';
import { useApi } from '@/lib/api/client';
import { useApp } from '@/lib/app-context';

/** "+": open (or find) the conversation with a patient, then go straight to it. */
export function NewConversationOverlay({ mode }: { mode: 'intercepted' | 'page' }) {
  const { t } = useApp();
  const { call } = useApi();
  const router = useRouter();
  const toast = useToast();
  const [q, setQ] = useState('');
  const [items, setItems] = useState<{ id: string; displayName: string; recordNumber: number }[] | null>(
    null,
  );
  const [busy, setBusy] = useState<string | null>(null);
  const search = (v: string) => {
    if (v.trim().length < 2) return setItems(null);
    call((api) => api.GET('/patients', { params: { query: { q: v.trim(), limit: 10 } } })).then(
      (r) => setItems(r.items),
      () => setItems([]),
    );
  };
  const open = async (patientId: string) => {
    setBusy(patientId);
    try {
      const c = await call((api) => api.POST('/messaging/conversations', { body: { patientId } }));
      router.replace(`/mensagens/${c.id}`, { scroll: false });
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : undefined);
      setBusy(null);
    }
  };
  return (
    <RouteModal
      mode={mode}
      parentHref="/mensagens"
      title={t('messaging.new.title')}
      description={t('messaging.new.description')}
      size="md"
    >
      <SearchField
        placeholder={t('messaging.new.search')}
        value={q}
        onValueChange={(v) => {
          setQ(v);
          search(v);
        }}
      />
      {items?.length === 0 && <EmptyState title={t('messaging.new.none')} />}
      <ul className="msg-list">
        {(items ?? []).map((p) => (
          <li key={p.id} className="msg-pick">
            <span>
              {p.displayName} <span className="conv-card__muted">#{p.recordNumber}</span>
            </span>
            <Button size="sm" loading={busy === p.id} onClick={() => void open(p.id)}>
              {t('messaging.new.open')}
            </Button>
          </li>
        ))}
      </ul>
    </RouteModal>
  );
}
