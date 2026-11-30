'use client';

import { Avatar, DropdownMenu } from '@af/ui';
import { useRouter } from 'next/navigation';
import { useApi } from '@/lib/api/client';
import { useApp } from '@/lib/app-context';

export function ProfileMenu() {
  const { session, t } = useApp();
  const { call } = useApi();
  const router = useRouter();
  if (!session) return null;
  return (
    <DropdownMenu
      trigger={
        <button type="button" className="profile-trigger" aria-label={t('shell.profile.menu')}>
          <Avatar name={session.user.displayName} size="sm" />
        </button>
      }
      items={[
        { type: 'label', key: 'who', label: session.user.displayName },
        { type: 'separator', key: 's1' },
        { key: 'account', label: t('shell.profile.account'), href: '/conta' },
        { key: 'sessions', label: t('shell.profile.sessions'), href: '/conta/sessoes' },
        ...(session.platformAccess
          ? [
              { type: 'separator' as const, key: 's2' },
              { key: 'founder', label: t('shell.nav.founderConsole'), href: '/founder' },
            ]
          : []),
        { type: 'separator', key: 's3' },
        {
          key: 'out',
          label: t('shell.profile.signOut'),
          onSelect: () => {
            void call((api) => api.POST('/auth/sign-out', { body: {} }))
              .catch(() => undefined)
              .finally(() => {
                router.replace('/entrar');
                router.refresh();
              });
          },
        },
      ]}
    />
  );
}
