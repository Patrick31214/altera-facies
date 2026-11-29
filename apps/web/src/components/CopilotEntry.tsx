'use client';

import { CopilotBar } from '@af/ui';
import { useRouter } from 'next/navigation';
import { useT } from '@/lib/app-context';

/** The Copilot entry (screen 1). The Copilot engine arrives in a later build: it opens "Em breve". */
export function CopilotEntry() {
  const router = useRouter();
  const t = useT();
  return (
    <CopilotBar
      onOpen={() => router.push('/copilot', { scroll: false })}
      placeholder={t('shell.copilot.placeholder')}
      examples={t('shell.copilot.examples')}
      shortcut
    />
  );
}
