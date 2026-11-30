'use client';

import { Button, Icon, useToast } from '@af/ui';
import { Pause, Play } from '@phosphor-icons/react';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { useApi } from '@/lib/api/client';
import { useApp } from '@/lib/app-context';
import { ReasonModal } from '../shared';

/**
 * The platform kill switch (law 15): pauses every action that spends money (AI calls, messages,
 * 3D processing) until the Founder resumes it. Both directions need a reason and a recent step-up.
 * With `organization`, it pauses or resumes one clinic's spending only.
 */
export function KillSwitchButton({
  active,
  size = 'md',
  organization,
}: {
  active: boolean;
  size?: 'sm' | 'md';
  organization?: { id: string; name: string };
}) {
  const { t } = useApp();
  const { call } = useApi();
  const router = useRouter();
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const scope = organization ? { scopeType: 'organization' as const, organizationId: organization.id } : { scopeType: 'platform' as const };

  const confirm = async (reason: string) => {
    if (active) await call((api) => api.POST('/founder/spend/kill-switch/release', { body: { ...scope, reason } }));
    else await call((api) => api.POST('/founder/spend/kill-switch/activate', { body: { ...scope, reason } }));
    toast.success(active ? t('founder.spend.resumedToast') : t('founder.spend.pausedToast'));
    router.refresh();
  };

  return (
    <>
      <Button
        variant={active ? 'nacre' : 'ghost'}
        size={size}
        leadingIcon={<Icon icon={active ? Play : Pause} />}
        onClick={() => setOpen(true)}
      >
        {active ? t('founder.spend.resume') : t('founder.spend.pause')}
      </Button>
      <ReasonModal
        open={open}
        onOpenChange={setOpen}
        danger={!active}
        title={
          active
            ? organization
              ? t('founder.spend.resumeOrgTitle', { name: organization.name })
              : t('founder.spend.resumeTitle')
            : organization
              ? t('founder.spend.pauseOrgTitle', { name: organization.name })
              : t('founder.spend.pauseTitle')
        }
        description={active ? t('founder.spend.resumeBody') : t('founder.spend.pauseBody')}
        confirmLabel={active ? t('founder.spend.resume') : t('founder.spend.pause')}
        onConfirm={confirm}
      />
    </>
  );
}
