'use client';

import { Button, Icon } from '@af/ui';
import { ArrowLeft } from '@phosphor-icons/react';
import { useT } from '@/lib/app-context';

/** Back to "Minha conta", landing on its sessions summary. */
export function BackToAccount() {
  const t = useT();
  return (
    <Button href="/conta#sessoes" variant="quiet" size="sm" leadingIcon={<Icon icon={ArrowLeft} />}>
      {t('account.title')}
    </Button>
  );
}
