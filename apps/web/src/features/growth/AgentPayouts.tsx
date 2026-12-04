'use client';

import { Button, Card, DataTable, EmptyState, Field, MoneyInput, Pill, Select, TextInput, useToast } from '@af/ui';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { RouteSheet } from '@/components/overlay/RouteOverlay';
import type { MessageKey } from '@/i18n';
import { useApi } from '@/lib/api/client';
import { useApp } from '@/lib/app-context';
import { ActionError, WithOverlay, fieldError, useFmt } from '../founder/shared';
import { ReasonModal } from '../founder/ReasonModal';
import type { Agent, AgentPayout, AgentPayoutDetails } from '../founder/types';
import { Notice } from '../network/Notice';
import { useCountryDetail } from '../network/useCountries';
import './growth.css';

const PIX_TYPES = ['cpf', 'cnpj', 'email', 'phone', 'random'] as const;
type PixType = (typeof PIX_TYPES)[number];

export const PAYOUT_TONE: Record<string, 'ok' | 'warn' | 'err' | 'line' | 'toxin'> = {
  pending_approval: 'warn',
  approved: 'toxin',
  processing: 'toxin',
  paid: 'ok',
  failed: 'err',
  canceled: 'line',
};

/**
 * Where an agent's payouts go: country, legal name, tax id and (in Brazil) the Pix key. The agent
 * saves their own (with step-up); the Founder's side saves with a reason. Identifiers are never
 * shown back except the Pix key's hint.
 */
function PayoutDetailsForm({ details, side, onSaved }: { details: AgentPayoutDetails; side: 'own' | 'founder'; onSaved: () => void }) {
  const { t } = useApp();
  const { call } = useApi();
  const [country, setCountry] = useState(details.countryCode);
  const detail = useCountryDetail(/^[A-Z]{2}$/.test(country) ? country : null);
  const types = detail?.taxIdTypes ?? [];
  const [legalName, setLegalName] = useState(details.legalName ?? '');
  const [taxType, setTaxType] = useState(details.taxIdType ?? '');
  const [taxValue, setTaxValue] = useState(details.taxId ?? '');
  const [pixType, setPixType] = useState<PixType>((details.pixKeyType) ?? 'cpf');
  const [pixKey, setPixKey] = useState('');
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const br = country === 'BR';
  const type = types.some((x) => x.id === taxType) ? taxType : (types[0]?.id ?? taxType);
  const valid = /^[A-Z]{2}$/.test(country) && legalName.trim().length >= 2 && taxValue.trim().length >= 3 && !!type;
  const body = () => ({
    countryCode: country,
    legalName: legalName.trim(),
    taxId: { type, value: taxValue.trim() },
    ...(br && pixKey.trim() ? { pixKey: { type: pixType, key: pixKey.trim() } } : {}),
    // Outside Brazil a Pix key no longer applies.
    ...(!br && details.pixKeyHint ? { pixKey: null } : {}),
  });
  const save = async (reason?: string) => {
    setBusy(true);
    setError(null);
    try {
      if (side === 'own') await call((api) => api.PUT('/founder/agents/me/payout-details', { body: body() }));
      else await call((api) => api.PUT('/founder/agents/{agentId}/payout-details', { params: { path: { agentId: details.agentId } }, body: { ...body(), reason: reason ?? '' } }));
      setPixKey('');
      onSaved();
    } catch (e) {
      setError(e);
      throw e;
    } finally {
      setBusy(false);
    }
  };
  return (
    <form
      className="stack"
      aria-label={t('growth.payouts.details')}
      onSubmit={(e) => {
        e.preventDefault();
        if (!valid) return;
        if (side === 'founder') setConfirming(true);
        else void save().catch(() => undefined);
      }}
    >
      <div className="founder-fields">
        <Field label={t('growth.payouts.country')} required hint={t('growth.payouts.countryHint')} error={fieldError(t, error, 'countryCode')}>
          <TextInput value={country} maxLength={2} autoCapitalize="characters" onChange={(e) => setCountry(e.target.value.toUpperCase())} />
        </Field>
        <Field label={t('partners.portal.legalName')} required error={fieldError(t, error, 'legalName')}>
          <TextInput value={legalName} maxLength={200} autoComplete="name" onChange={(e) => setLegalName(e.target.value)} />
        </Field>
      </div>
      <div className="founder-fields">
        <Field label={t('partners.portal.taxIdType')} error={fieldError(t, error, 'taxId.type')}>
          <Select value={type} onValueChange={setTaxType} options={types.map((x) => ({ value: x.id, label: x.abbreviation }))} />
        </Field>
        <Field label={t('partners.portal.taxId')} required error={fieldError(t, error, 'taxId.value')}>
          <TextInput value={taxValue} maxLength={40} autoComplete="off" onChange={(e) => setTaxValue(e.target.value)} />
        </Field>
      </div>
      {br ? (
        <div className="founder-fields">
          <Field label={t('partners.portal.pixType')}>
            <Select value={pixType} onValueChange={(v) => setPixType(v)} options={PIX_TYPES.map((p) => ({ value: p, label: t(`partners.portal.pix.${p}`) }))} />
          </Field>
          <Field
            label={t('partners.portal.pixKey')}
            hint={details.pixKeyHint ? t('growth.payouts.pixKeep', { hint: details.pixKeyHint }) : t('growth.payouts.pixHint')}
            error={fieldError(t, error, 'pixKey.key', 'pixKey.type')}
          >
            <TextInput value={pixKey} maxLength={140} autoComplete="off" onChange={(e) => setPixKey(e.target.value)} />
          </Field>
        </div>
      ) : (
        <p className="muted small">{t('growth.payouts.stripeHint')}</p>
      )}
      <ActionError error={error} />
      <div className="growth-actions">
        <Button type="submit" loading={busy} disabled={!valid}>
          {t('growth.payouts.saveDetails')}
        </Button>
      </div>
      {side === 'founder' && (
        <ReasonModal
          open={confirming}
          onOpenChange={setConfirming}
          title={t('growth.payouts.founderSaveTitle', { name: details.name })}
          description={t('growth.payouts.founderSaveBody')}
          confirmLabel={t('growth.payouts.saveDetails')}
          onConfirm={(reason) => save(reason)}
        />
      )}
    </form>
  );
}

function MethodPill({ details }: { details: Pick<AgentPayoutDetails, 'method' | 'pixKeyHint' | 'payoutAccount'> }) {
  const { t } = useApp();
  if (details.method === 'pix') return <Pill tone="ok">{t('growth.payouts.method.pix', { hint: details.pixKeyHint ?? '' })}</Pill>;
  if (details.method === 'stripe') return <Pill tone={details.payoutAccount?.payoutsEnabled ? 'ok' : 'warn'}>{details.payoutAccount?.payoutsEnabled ? t('growth.payouts.method.stripe') : t('growth.payouts.method.stripePending')}</Pill>;
  return <Pill tone="err">{t('growth.payouts.method.none')}</Pill>;
}

function PayoutsTable({ payouts, focus }: { payouts: readonly AgentPayout[]; focus: string | null }) {
  const { t } = useApp();
  const fmt = useFmt();
  useEffect(() => {
    if (focus) document.getElementById(`repasse-${focus}`)?.scrollIntoView({ block: 'center' });
  }, [focus]);
  if (!payouts.length) return <EmptyState size="compact" description={t('growth.payouts.none')} />;
  return (
    <DataTable<AgentPayout>
      caption={t('growth.payouts.history')}
      rows={payouts}
      rowKey={(p) => p.id}
      columns={[
        {
          key: 'when',
          header: t('growth.payouts.col.requested'),
          cell: (p) => (
            <span id={`repasse-${p.id}`} className="founder-cell-stack growth-queue-row" data-highlight={focus === p.id ? 'true' : undefined}>
              <strong>{fmt.dateMedium(p.requestedAt)}</strong>
              <span className="muted small">{t('growth.payouts.commissions', { n: p.commissions })}</span>
            </span>
          ),
        },
        { key: 'amount', header: t('payments.col.amount'), numeric: true, cell: (p) => fmt.money(p.amountCents, p.currency) },
        { key: 'dest', header: t('growth.payouts.col.destination'), hideOnMobile: true, cell: (p) => p.destinationHint ?? '—' },
        {
          key: 'status',
          header: t('payments.col.status'),
          cell: (p) => (
            <span className="founder-cell-stack">
              <Pill size="sm" tone={PAYOUT_TONE[p.status] ?? 'line'}>
                {t(`payments.payout.${p.status}` as MessageKey)}
              </Pill>
              {p.failureReason && <span className="muted small">{p.failureReason}</span>}
              {p.paidAt && <span className="muted small">{fmt.dateMedium(p.paidAt)}</span>}
            </span>
          ),
        },
      ]}
    />
  );
}

/** /founder/agentes/meus-ganhos — the agent's own commissions, payouts and payout details. */
export function MyEarningsOverlay({ mode, data, focus, returnedFromStripe }: { mode: 'intercepted' | 'page'; data: AgentPayoutDetails; focus: string | null; returnedFromStripe: boolean }) {
  const { t } = useApp();
  const { call } = useApi();
  const fmt = useFmt();
  const router = useRouter();
  const [connecting, setConnecting] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const connect = async () => {
    setConnecting(true);
    setError(null);
    try {
      const r = await call((api) => api.POST('/founder/agents/me/payout-account', { body: {} }));
      // Stripe's own page collects the identity and bank details (KYC), then returns here.
      window.location.assign(r.url);
    } catch (e) {
      setError(e);
      setConnecting(false);
    }
  };
  return (
    <RouteSheet mode={mode} parentHref="/founder/agentes/leads" size="lg" eyebrow={t('growth.payouts.eyebrow')} title={t('growth.payouts.mine')} headerAside={<MethodPill details={data} />}>
      <WithOverlay>
        {(overlay) => (
          <div className="stack stack--lg">
            {returnedFromStripe && <Notice tone="ok">{t('growth.payouts.stripeReturned')}</Notice>}
            {data.method === 'none' && <Notice tone="warn" title={t('growth.payouts.needDetailsTitle')}>{t('growth.payouts.needDetailsBody')}</Notice>}
            <Card eyebrow={t('growth.agents.balance')} variant="flat" padding="none">
              {data.balances.length === 0 ? (
                <p className="muted small">{t('growth.agents.noCommission')}</p>
              ) : (
                <ul className="growth-history">
                  {data.balances.map((b) => (
                    <li key={b.currency}>
                      <span className="growth-toolbar">
                        <strong>{fmt.money(b.availableCents, b.currency)}</strong>
                        <span className="muted small">{t('growth.agents.accrued', { amount: fmt.money(b.accruedCents, b.currency) })}</span>
                      </span>
                    </li>
                  ))}
                </ul>
              )}
              <p className="muted small">{t('growth.payouts.howPaid')}</p>
            </Card>
            <Card eyebrow={t('growth.payouts.history')} variant="flat" padding="none">
              <PayoutsTable payouts={data.payouts} focus={focus} />
            </Card>
            <Card eyebrow={t('growth.payouts.details')} variant="flat" padding="none">
              <PayoutDetailsForm details={data} side="own" onSaved={() => overlay.closeAfterSave()} />
              {data.countryCode !== 'BR' && data.legalName && (
                <div className="growth-toolbar">
                  <span className="muted small">{data.payoutAccount ? (data.payoutAccount.payoutsEnabled ? t('growth.payouts.stripeReady') : t('growth.payouts.stripeContinue')) : t('growth.payouts.stripeStart')}</span>
                  {!data.payoutAccount?.payoutsEnabled && (
                    <Button size="sm" variant="nacre" loading={connecting} onClick={() => void connect()}>
                      {data.payoutAccount ? t('growth.payouts.stripeContinueCta') : t('growth.payouts.stripeStartCta')}
                    </Button>
                  )}
                  {data.payoutAccount && (
                    <Button size="sm" variant="ghost" onClick={() => router.refresh()}>
                      {t('payments.refresh')}
                    </Button>
                  )}
                </div>
              )}
              <ActionError error={error} />
            </Card>
          </div>
        )}
      </WithOverlay>
    </RouteSheet>
  );
}

/**
 * The Founder's side of an agent's payouts, inside the agent's sheet: the payout method, the
 * details form (saved with a reason) and commission adjustments (credit or debit, with a reason).
 */
export function AgentMoneyCards({ agent }: { agent: Agent }) {
  const { t, can } = useApp();
  const { call } = useApi();
  const toast = useToast();
  const router = useRouter();
  const fmt = useFmt();
  const P = { kind: 'platform' } as const;
  const managePayout = can('platform.agent_payout.manage', P);
  const manageAgent = can('platform.agent.manage', P);
  const [details, setDetails] = useState<AgentPayoutDetails | null>(null);
  const [loadError, setLoadError] = useState<unknown>(null);
  const [version, setVersion] = useState(0);
  useEffect(() => {
    if (!managePayout) return;
    let alive = true;
    call((api) => api.GET('/founder/agents/{agentId}/payout-details', { params: { path: { agentId: agent.id } } })).then(
      (d) => alive && setDetails(d),
      (e: unknown) => alive && setLoadError(e),
    );
    return () => {
      alive = false;
    };
  }, [agent.id, call, managePayout, version]);

  const currencies = [...new Set([...agent.stats.commission.map((c) => c.currency), ...(details?.balances.map((b) => b.currency) ?? [])])];
  const [currency, setCurrency] = useState(currencies[0] ?? 'BRL');
  const [direction, setDirection] = useState<'credit' | 'debit'>('credit');
  const [amount, setAmount] = useState<number | null>(null);
  const [adjusting, setAdjusting] = useState(false);

  return (
    <>
      {managePayout && (
        <Card eyebrow={t('growth.payouts.details')} variant="flat" padding="none" actions={details ? <MethodPill details={details} /> : undefined}>
          {details ? (
            <PayoutDetailsForm
              key={version}
              details={details}
              side="founder"
              onSaved={() => {
                toast.success(t('common.saved'));
                setVersion((v) => v + 1);
              }}
            />
          ) : (
            <ActionError error={loadError} />
          )}
          {details?.updatedAt && <p className="muted small">{t('growth.payouts.updatedAt', { date: fmt.dateTime(details.updatedAt) })}</p>}
        </Card>
      )}
      {manageAgent && (
        <Card eyebrow={t('growth.payouts.adjust')} variant="flat" padding="none">
          <form
            className="stack"
            aria-label={t('growth.payouts.adjust')}
            onSubmit={(e) => {
              e.preventDefault();
              if ((amount ?? 0) > 0) setAdjusting(true);
            }}
          >
            <p className="muted small">{t('growth.payouts.adjustBody')}</p>
            <div className="founder-fields">
              <Field label={t('growth.payouts.adjustDirection')}>
                <Select
                  value={direction}
                  onValueChange={(v) => setDirection(v)}
                  options={[
                    { value: 'credit', label: t('growth.payouts.credit') },
                    { value: 'debit', label: t('growth.payouts.debit') },
                  ]}
                />
              </Field>
              <Field label={t('growth.payouts.currency')}>
                <TextInput value={currency} maxLength={3} autoCapitalize="characters" onChange={(e) => setCurrency(e.target.value.toUpperCase())} />
              </Field>
              <Field label={t('payments.col.amount')} required>
                <MoneyInput currency={/^[A-Z]{3}$/.test(currency) ? currency : 'BRL'} value={amount} onValueChange={setAmount} />
              </Field>
            </div>
            <div className="growth-actions">
              <Button type="submit" variant="ghost" disabled={!(amount && amount > 0) || !/^[A-Z]{3}$/.test(currency)}>
                {t('growth.payouts.adjustCta')}
              </Button>
            </div>
          </form>
          <ReasonModal
            open={adjusting}
            onOpenChange={setAdjusting}
            danger={direction === 'debit'}
            title={t(direction === 'credit' ? 'growth.payouts.adjustCreditTitle' : 'growth.payouts.adjustDebitTitle', { amount: fmt.money(amount ?? 0, currency), name: agent.name })}
            description={t('growth.payouts.adjustReason')}
            confirmLabel={t('growth.payouts.adjustCta')}
            onConfirm={async (reason) => {
              const cents = amount ?? 0;
              await call((api) => api.POST('/founder/agents/{agentId}/commissions/adjust', { params: { path: { agentId: agent.id } }, body: { amountCents: direction === 'credit' ? cents : -cents, currency, reason } }));
              setAmount(null);
              toast.success(t('common.saved'));
              setVersion((v) => v + 1);
              router.refresh();
            }}
          />
        </Card>
      )}
    </>
  );
}
