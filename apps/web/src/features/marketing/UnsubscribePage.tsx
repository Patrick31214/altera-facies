'use client';

import { Button, Card, Logo, Wordmark } from '@af/ui';
import { useState } from 'react';
import { useT } from '@/lib/app-context';
import './marketing.css';

export interface UnsubscribeState {
  clinicName: string;
  channel: 'whatsapp' | 'email';
  optedOut: boolean;
}

/**
 * /descadastro/[token] — the link at the end of every marketing e-mail. One click (a confirmation,
 * so link scanners in mail servers never unsubscribe anyone) records the opt-out with its source.
 */
export function UnsubscribePage({ token, state: initial }: { token: string; state: UnsubscribeState }) {
  const t = useT();
  const [state, setState] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);

  const confirm = async () => {
    setBusy(true);
    setFailed(false);
    try {
      const res = await fetch(`/v1/public/marketing/unsubscribe/${encodeURIComponent(token)}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: '{}',
      });
      if (!res.ok) throw new Error(String(res.status));
      setState((await res.json()) as UnsubscribeState);
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  };

  return (
    <main className="mkt-public">
      <Card variant="raised" className="mkt-public__card">
        <span className="mkt-actions">
          <Logo size={24} decorative />
          <Wordmark size="sm" />
        </span>
        <h1>{state.optedOut ? t('marketing.unsub.doneTitle') : t('marketing.unsub.title')}</h1>
        <p className="mkt-muted" role="status">
          {state.optedOut
            ? t('marketing.unsub.done', { clinic: state.clinicName })
            : t('marketing.unsub.body', { clinic: state.clinicName })}
        </p>
        {!state.optedOut && (
          <Button variant="primary" loading={busy} onClick={() => void confirm()}>
            {t('marketing.unsub.confirm')}
          </Button>
        )}
        {failed && (
          <p className="mkt-note" data-tone="err" role="alert">
            {t('marketing.unsub.failed')}
          </p>
        )}
        <p className="mkt-muted">{t('marketing.unsub.note')}</p>
      </Card>
    </main>
  );
}
