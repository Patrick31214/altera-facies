'use client';

import { ApiError } from '@af/sdk';
import { Button, EmptyState, RadioCardGroup, Skeleton, useToast } from '@af/ui';
import { useSearchParams } from 'next/navigation';
import { useEffect, useState } from 'react';
import { RouteModal, useOverlay } from '@/components/overlay/RouteOverlay';
import { useApi } from '@/lib/api/client';
import { useApp } from '@/lib/app-context';
import type { ConversationDetail, Person } from './types';

/** "Atribuir": the conversation gets a named owner (law 10). Opens over the conversation. */
export function AssignOverlay({
  mode,
  conversationId,
}: {
  mode: 'intercepted' | 'page';
  conversationId: string;
}) {
  const { t } = useApp();
  const params = useSearchParams();
  const qs = params.toString() ? `?${params.toString()}` : '';
  return (
    <RouteModal
      mode={mode}
      parentHref={`/mensagens/${conversationId}${qs}`}
      title={t('messaging.assign.title')}
      description={t('messaging.assign.description')}
      size="sm"
    >
      <AssignBody conversationId={conversationId} />
    </RouteModal>
  );
}

function AssignBody({ conversationId }: { conversationId: string }) {
  const { t, session } = useApp();
  const { call } = useApi();
  const overlay = useOverlay();
  const toast = useToast();
  const [people, setPeople] = useState<Person[] | null>(null);
  const [detail, setDetail] = useState<ConversationDetail | null>(null);
  const [choice, setChoice] = useState<string>('');
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    void Promise.all([
      call((api) => api.GET('/messaging/assignees')),
      call((api) =>
        api.GET('/messaging/conversations/{conversationId}', { params: { path: { conversationId } } }),
      ),
    ]).then(
      ([p, d]) => {
        setPeople(p.items);
        setDetail(d);
        setChoice(d.assignedTo?.id ?? '');
      },
      () => setPeople([]),
    );
  }, [call, conversationId]);
  if (!people || !detail) return <Skeleton height={160} />;
  const me = session?.user.id ?? '';
  const options = (detail.can.assign ? people : people.filter((p) => p.id === me)).map((p) => ({
    value: p.id,
    title: p.id === me ? t('messaging.assign.me', { name: p.name }) : p.name,
  }));
  if (options.length === 0) return <EmptyState title={t('messaging.assign.nobody')} />;
  const save = async () => {
    setSaving(true);
    try {
      await call((api) =>
        api.POST('/messaging/conversations/{conversationId}/assign', {
          params: { path: { conversationId } },
          body: { userId: choice || null },
        }),
      );
      overlay.closeAfterSave();
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : undefined);
      setSaving(false);
    }
  };
  return (
    <div className="overlay-form">
      <RadioCardGroup
        aria-label={t('messaging.assign.title')}
        value={choice}
        onValueChange={setChoice}
        options={options}
      />
      <div className="overlay-form__actions">
        {detail.can.assign && detail.assignedTo && (
          <Button variant="quiet" onClick={() => setChoice('')}>
            {t('messaging.assign.none')}
          </Button>
        )}
        <Button
          loading={saving}
          disabled={(choice || null) === (detail.assignedTo?.id ?? null)}
          onClick={() => void save()}
        >
          {t('common.save')}
        </Button>
      </div>
    </div>
  );
}
