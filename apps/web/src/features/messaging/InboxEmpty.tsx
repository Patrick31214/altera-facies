'use client';

import { EmptyState, Icon } from '@af/ui';
import { ChatCircle } from '@phosphor-icons/react';
import { useApp } from '@/lib/app-context';

/** The right side of the inbox before a conversation is chosen (desktop and tablet). */
export function InboxEmpty() {
  const { t } = useApp();
  return (
    <div className="conv conv--empty">
      <EmptyState
        size="roomy"
        icon={<Icon icon={ChatCircle} />}
        title={t('messaging.empty.title')}
        description={t('messaging.empty.body')}
      />
    </div>
  );
}
