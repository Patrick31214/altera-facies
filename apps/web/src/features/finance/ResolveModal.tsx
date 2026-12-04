'use client';

import { Button, DatePicker, Field, RadioCardGroup, Select, Textarea } from '@af/ui';
import { useSearchParams } from 'next/navigation';
import { useState } from 'react';
import { RouteModal, useOverlay } from '@/components/overlay/RouteOverlay';
import type { MessageKey } from '@/i18n';
import { useApi } from '@/lib/api/client';
import { useApp } from '@/lib/app-context';
import { ActionError } from '../founder/shared';
import { fieldMessage } from './fields';
import { carriedQuery, todayIn } from './url';

const KINDS = ['paid_outside', 'uncollectible', 'not_owed'] as const;
const METHODS = ['pix', 'cash', 'bank_transfer', 'card_machine', 'other'] as const;
type Kind = (typeof KINDS)[number];
type Method = (typeof METHODS)[number];

/**
 * "Dar baixa" (modal over the receivables list, its own URL): a charge paid outside the platform
 * (cash, Pix to the clinic's account, card machine…), written off as uncollectible, or not owed.
 * The reason is required and audited; the charge leaves the receivables and the cash flow counts a
 * payment received outside on the day given.
 */
export function ResolveModal({ mode, chargeId }: { mode: 'intercepted' | 'page'; chargeId: string }) {
  const { t } = useApp();
  const params = useSearchParams();
  return (
    <RouteModal mode={mode} parentHref={`/financeiro/recebiveis${carriedQuery(params)}`} title={t('finance.resolve.title')} eyebrow={t('finance.nav.receivables')} description={t('finance.resolve.body')}>
      <ResolveForm chargeId={chargeId} allUnits={params.get('unidades') === 'todas'} />
    </RouteModal>
  );
}

function ResolveForm({ chargeId, allUnits }: { chargeId: string; allUnits: boolean }) {
  const { t, can, session } = useApp();
  const { call } = useApi();
  const overlay = useOverlay();
  const today = todayIn(session?.user.timeZone ?? 'America/Sao_Paulo');
  const [kind, setKind] = useState<Kind>('paid_outside');
  const [method, setMethod] = useState<Method | ''>('pix');
  const [settledOn, setSettledOn] = useState<string | null>(today);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  if (!can('finance.receivable.resolve')) return <p>{t('finance.noAccess.body')}</p>;
  const valid = reason.trim().length >= 3 && !!settledOn && (kind !== 'paid_outside' || method !== '');

  const submit = async () => {
    if (!valid || busy || !settledOn) return;
    setBusy(true);
    setError(null);
    try {
      await call((api) =>
        api.POST('/finance/receivables/{chargeId}/resolve', {
          params: { path: { chargeId } },
          body: { kind, settledOn, reason: reason.trim(), ...(kind === 'paid_outside' && method ? { method } : {}), ...(allUnits ? { allUnits: 'true' as const } : {}) },
        }),
      );
      overlay.closeAfterSave();
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };

  return (
    <form
      className="stack"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <Field label={t('finance.resolve.kind')}>
        <RadioCardGroup<Kind>
          value={kind}
          onValueChange={setKind}
          options={KINDS.map((k) => ({ value: k, title: t(`finance.resolution.${k}` as MessageKey), description: t(`finance.resolve.${k}Hint` as MessageKey) }))}
        />
      </Field>
      {kind === 'paid_outside' && (
        <Field label={t('finance.resolve.method')} error={fieldMessage(t, error, 'method')} required>
          <Select<Method> value={method} onValueChange={setMethod} options={METHODS.map((m) => ({ value: m, label: t(`finance.method.${m}` as MessageKey) }))} />
        </Field>
      )}
      <Field label={kind === 'paid_outside' ? t('finance.resolve.receivedOn') : t('finance.resolve.decidedOn')} error={fieldMessage(t, error, 'settledOn')} required>
        <DatePicker value={settledOn} onValueChange={setSettledOn} max={today} />
      </Field>
      <Field label={t('finance.resolve.reason')} hint={t('finance.resolve.reasonHint')} error={fieldMessage(t, error, 'reason')} required>
        <Textarea autoGrow value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} />
      </Field>
      <ActionError error={error} />
      <div className="fin-actions">
        <Button variant="ghost" type="button" onClick={() => overlay.close()}>
          {t('common.cancel')}
        </Button>
        <Button type="submit" loading={busy} disabled={!valid}>
          {t('finance.resolve.confirm')}
        </Button>
      </div>
    </form>
  );
}
