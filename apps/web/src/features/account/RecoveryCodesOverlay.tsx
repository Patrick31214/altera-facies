'use client';

import { Button, Checkbox } from '@af/ui';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { ErrorText } from '@/components/ErrorText';
import { RouteModal, useOverlay } from '@/components/overlay/RouteOverlay';
import { RecoveryCodes } from '@/features/auth/RecoveryCodes';
import { useApi } from '@/lib/api/client';
import { useT } from '@/lib/app-context';
import { plural } from './plural';

/**
 * "Gerar novos códigos" (/conta/seguranca/codigos): replaces every recovery code and shows the
 * new ones once, with copy and download.
 */
export function RecoveryCodesOverlay({
  mode,
  remaining,
}: {
  mode: 'intercepted' | 'page';
  remaining: number;
}) {
  const t = useT();
  return (
    <RouteModal
      mode={mode}
      parentHref="/conta#codigos"
      eyebrow={t('account.security.title')}
      title={t('account.codes.title')}
      description={t('account.codes.description')}
    >
      <RecoveryFlow remaining={remaining} />
    </RouteModal>
  );
}

function RecoveryFlow({ remaining }: { remaining: number }) {
  const t = useT();
  const { call } = useApi();
  const router = useRouter();
  const overlay = useOverlay();
  const [codes, setCodes] = useState<string[] | null>(null);
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);

  if (codes) {
    return (
      <div className="stack stack--lg">
        <RecoveryCodes codes={codes} />
        <Checkbox checked={saved} onCheckedChange={setSaved} label={t('auth.codes.saved')} required />
        <div className="row row--between">
          <span />
          <Button onClick={() => overlay.closeAfterSave()} disabled={!saved}>
            {t('account.codes.done')}
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div className="stack stack--lg">
      <p className="small">
        {remaining > 0
          ? plural(t, remaining, 'account.codes.warning.one', 'account.codes.warning.other')
          : t('account.codes.warningNone')}
      </p>
      <ErrorText error={error} />
      <div className="row row--between">
        <Button variant="ghost" onClick={() => overlay.close()} disabled={busy}>
          {t('common.cancel')}
        </Button>
        <Button
          loading={busy}
          onClick={() => {
            setBusy(true);
            setError(null);
            void call((api) => api.POST('/account/security/recovery-codes', { body: {} }))
              .then((r) => {
                setCodes(r.codes);
                // The old codes are gone now: refresh the page underneath even if the person closes with X.
                router.refresh();
              })
              .catch(setError)
              .finally(() => setBusy(false));
          }}
        >
          {t('account.codes.generate')}
        </Button>
      </div>
    </div>
  );
}
