'use client';

import { Buildings, LockSimple } from '@phosphor-icons/react';
import { Card, EmptyState, Icon } from '@af/ui';
import { useT } from '@/lib/app-context';
import type { TeamGate } from './types';

/** Compact "sem permissão" / "escolha uma organização" state — not an error page. */
export function TeamGateState({ gate }: { gate: Exclude<TeamGate, { kind: 'ok' }> }) {
  const t = useT();
  if (gate.kind === 'no_org') {
    return (
      <Card padding="md">
        <EmptyState
          icon={<Icon icon={Buildings} />}
          title={t('team.noOrgTitle')}
          description={t('team.noOrgBody')}
        />
      </Card>
    );
  }
  return (
    <Card padding="md" data-testid="team-denied">
      <EmptyState
        icon={<Icon icon={LockSimple} />}
        title={t('team.deniedTitle')}
        description={gate.pickUnit ? t('team.deniedPickUnit') : t('team.deniedBody')}
      />
    </Card>
  );
}
