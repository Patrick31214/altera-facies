'use client';

import { Button, Card, Icon, Modal } from '@af/ui';
import { SignOut } from '@af/ui/icons';
import { useSignOut } from '@/components/SignOut';
import { useParamOverlay } from '@/lib/overlay';
import { usePortal } from '@/lib/portal';

/** Sign out of this device, or of every device (asked first, in a modal: `?sair=todos`). */
export function AccountActions() {
  const { t } = usePortal();
  const { busy, signOut, signOutEverywhere } = useSignOut();
  const confirm = useParamOverlay('sair');
  return (
    <Card padding="md">
      <div className="stack">
        <Button variant="ghost" fullWidth leadingIcon={<Icon icon={SignOut} />} loading={busy === 'here'} onClick={() => void signOut()}>
          {t('profile.signOut')}
        </Button>
        <Button variant="quiet" fullWidth onClick={() => confirm.open('todos')}>
          {t('profile.signOutEverywhere')}
        </Button>
      </div>
      {confirm.value === 'todos' && (
        <Modal
          open
          role="alertdialog"
          size="sm"
          onOpenChange={(open) => !open && confirm.close()}
          title={t('profile.signOutEverywhereTitle')}
          description={t('profile.signOutEverywhereBody')}
          closeLabel={t('common.close')}
          footer={
            <div className="row row--end">
              <Button variant="ghost" onClick={confirm.close}>
                {t('common.cancel')}
              </Button>
              <Button variant="danger" loading={busy === 'everywhere'} onClick={() => void signOutEverywhere()}>
                {t('profile.signOutEverywhereConfirm')}
              </Button>
            </div>
          }
        />
      )}
    </Card>
  );
}
