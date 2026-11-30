'use client';

import { ApiError } from '@af/sdk';
import { Button, EmptyState, Spinner, useToast } from '@af/ui';
import { useRouter, useSearchParams } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { useApi } from '@/lib/api/client';
import { useApp } from '@/lib/app-context';

/**
 * Return from Meta's Embedded Signup: hands the one-time code and our signed state to the API,
 * which connects the clinic's own number, then goes to the channel section of the settings.
 */
export function MetaCallback() {
  const { t } = useApp();
  const { call } = useApi();
  const router = useRouter();
  const toast = useToast();
  const params = useSearchParams();
  const code = params.get('code');
  const state = params.get('state');
  const [error, setError] = useState<string | null>(() =>
    code && state ? null : (params.get('error_description') ?? t('messaging.meta.cancelled')),
  );
  const started = useRef(false);
  useEffect(() => {
    if (started.current || !code || !state) return;
    started.current = true;
    call((api) => api.POST('/messaging/channel/embedded-signup/complete', { body: { code, state } })).then(
      () => {
        toast.success(t('messaging.meta.connected'));
        router.replace('/mensagens/configuracoes?secao=canal');
      },
      (e: unknown) => setError(e instanceof ApiError ? e.message : t('messaging.error.generic')),
    );
  }, [call, code, state, router, t, toast]);
  return (
    <div className="page">
      {error ? (
        <EmptyState
          size="roomy"
          title={t('messaging.meta.failed')}
          description={error}
          action={<Button href="/mensagens/configuracoes?secao=canal">{t('messaging.meta.back')}</Button>}
        />
      ) : (
        <div className="msg-center" role="status">
          <Spinner /> {t('messaging.meta.connecting')}
        </div>
      )}
    </div>
  );
}
