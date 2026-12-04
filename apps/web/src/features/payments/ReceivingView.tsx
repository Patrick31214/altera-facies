'use client';

import { Button, Card, DataTable, EmptyState, Field, MoneyInput, NumberInput, Pill, Select, TextInput, TopBar, useToast } from '@af/ui';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { RouteSheet } from '@/components/overlay/RouteOverlay';
import { ClinicTopActions } from '@/components/shell/ClinicShell';
import type { MessageKey } from '@/i18n';
import { useApi } from '@/lib/api/client';
import { useApp } from '@/lib/app-context';
import { ActionError, WithOverlay, fieldError, useFmt, usePaged } from '../founder/shared';
import { CopyField } from '../founder/CopyField';
import { ReasonModal } from '../founder/ReasonModal';
import { Notice } from '../network/Notice';
import { ACCOUNT_STATUS, CHARGE_STATUS } from '../billing/status';
import { EMPTY_PAGARME_FORM, PAGARME_ERROR_PATH, pagarmeRequest, type PagarmeForm } from './pagarme';
import type { Charge, ChargePage, DisputeList, OrgPayoutPage, ReceivingAccounts } from '../billing/types';
import { ChargeDisputes, DisputesCard, PayoutsCard } from './DisputesPayouts';
import '../billing/billing.css';
import '../founder/countries/countries.css';

/** /financeiro/recebimentos — the clinic's receiving accounts (patients pay the clinic directly) and its charges. */
export function ReceivingView({ accounts, charges, disputes, payouts }: { accounts: ReceivingAccounts; charges: ChargePage | null; disputes: DisputeList | null; payouts: OrgPayoutPage | null }) {
  const { t, can, selection } = useApp();
  const { call } = useApi();
  const router = useRouter();
  const fmt = useFmt();
  const target = selection.orgId ? { kind: 'organization' as const, orgId: selection.orgId } : undefined;
  const manage = can('payments.account.manage', target);
  const charge = can('payments.charge.create', target);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [disconnect, setDisconnect] = useState<string | null>(null);
  const active = accounts.accounts.some((a) => a.status === 'active' && a.chargesEnabled);

  const connect = async (provider: string) => {
    if (provider === 'pagarme') {
      router.push('/financeiro/recebimentos/conectar/pagarme', { scroll: false });
      return;
    }
    setBusy(provider);
    setError(null);
    try {
      const r = await call((api) => api.POST('/org/payments/accounts', { body: { provider: provider as 'stripe' } }));
      // The provider's own page collects the clinic's data and documents (KYC).
      if (r.nextUrl) window.location.assign(r.nextUrl);
      else router.refresh();
    } catch (e) {
      setError(e);
    } finally {
      setBusy(null);
    }
  };
  const act = async (key: string, fn: () => Promise<unknown>) => {
    setBusy(key);
    setError(null);
    try {
      await fn();
      router.refresh();
    } catch (e) {
      setError(e);
    } finally {
      setBusy(null);
    }
  };
  const paged = usePaged<Charge>(charges ?? { items: [], nextCursor: null }, (cursor) => call((api) => api.GET('/org/payments/charges', { params: { query: { cursor, limit: 25 } } })));
  const connected = new Set(accounts.accounts.filter((a) => a.status !== 'disconnected').map((a) => a.provider));

  return (
    <div className="page">
      <TopBar title={t('payments.title')} subtitle={t('payments.subtitle')} actions={<ClinicTopActions />} />
      {!active && <Notice tone="warn" title={t('payments.needAccountTitle')}>{t('payments.needAccountBody')}</Notice>}
      <Card eyebrow={t('payments.accounts')}>
        <div className="stack">
          {accounts.accounts.length === 0 && <p className="muted small">{t('payments.noAccounts')}</p>}
          {accounts.accounts.map((a) => (
            <div key={a.id} className="billing-open">
              <div className="stack stack--xs">
                <span>
                  <strong>{a.providerName}</strong> {a.isDefault && <Pill tone="ink">{t('payments.default')}</Pill>} <Pill tone={ACCOUNT_STATUS[a.status]?.tone ?? 'line'}>{t(ACCOUNT_STATUS[a.status]?.label ?? 'payments.account.pending')}</Pill>
                </span>
                {a.requirements.length > 0 && a.status !== 'active' && <span className="muted small">{t('payments.requirements', { n: a.requirements.length })}</span>}
                {a.lastSyncedAt && <span className="muted small">{t('payments.synced', { date: fmt.dateTime(a.lastSyncedAt) })}</span>}
              </div>
              {manage && a.status !== 'disconnected' && (
                <div className="billing-actions">
                  {(a.status === 'onboarding' || a.status === 'restricted') && a.onboarding !== 'oauth' && (
                    <Button size="sm" loading={busy === `link:${a.id}`} onClick={() => void act(`link:${a.id}`, async () => window.location.assign((await call((api) => api.POST('/org/payments/accounts/{accountId}/onboarding-link', { params: { path: { accountId: a.id } }, body: {} }))).url))}>
                      {t('payments.continueOnboarding')}
                    </Button>
                  )}
                  <Button size="sm" variant="ghost" loading={busy === `refresh:${a.id}`} onClick={() => void act(`refresh:${a.id}`, () => call((api) => api.POST('/org/payments/accounts/{accountId}/refresh', { params: { path: { accountId: a.id } }, body: {} })))}>
                    {t('payments.refresh')}
                  </Button>
                  {!a.isDefault && a.status === 'active' && (
                    <Button size="sm" variant="ghost" loading={busy === `default:${a.id}`} onClick={() => void act(`default:${a.id}`, () => call((api) => api.POST('/org/payments/accounts/{accountId}/default', { params: { path: { accountId: a.id } }, body: {} })))}>
                      {t('payments.makeDefault')}
                    </Button>
                  )}
                  <Button size="sm" variant="ghost" onClick={() => setDisconnect(a.id)}>
                    {t('payments.disconnect')}
                  </Button>
                </div>
              )}
            </div>
          ))}
          {manage && (
            <div className="billing-actions" aria-label={t('payments.connectWith')}>
              {accounts.available
                .filter((p) => !connected.has(p.provider))
                .map((p) => (
                  <Button key={p.provider} variant="ghost" size="sm" disabled={!p.configured} loading={busy === p.provider} onClick={() => void connect(p.provider)}>
                    {t('payments.connect', { provider: p.name })}
                  </Button>
                ))}
            </div>
          )}
          {manage && accounts.available.some((p) => !p.configured && !connected.has(p.provider)) && (
            <p className="muted small">
              {t('payments.notConfiguredHere', {
                providers: accounts.available
                  .filter((p) => !p.configured && !connected.has(p.provider))
                  .map((p) => p.name)
                  .join(', '),
              })}
            </p>
          )}
          <ActionError error={error} />
        </div>
      </Card>

      <Card
        eyebrow={t('payments.charges')}
        id="cobrancas"
        actions={
          charge && active ? (
            <Button href="/financeiro/recebimentos/cobrancas/nova" size="sm">
              {t('payments.newCharge')}
            </Button>
          ) : undefined
        }
      >
        {paged.rows.length === 0 ? (
          <EmptyState description={t('payments.noCharges')} />
        ) : (
          <DataTable<Charge>
            caption={t('payments.charges')}
            rows={paged.rows}
            rowKey={(c) => c.id}
            nextCursor={paged.nextCursor}
            loadingMore={paged.loadingMore}
            onLoadMore={() => void paged.loadMore()}
            columns={[
              {
                key: 'd',
                header: t('payments.col.description'),
                cell: (c) => (
                  <Link href={`/financeiro/recebimentos/cobrancas/${c.id}`} scroll={false}>
                    {c.description}
                  </Link>
                ),
              },
              { key: 'p', header: t('payments.col.payer'), hideOnMobile: true, cell: (c) => c.payerName ?? '—' },
              { key: 'a', header: t('payments.col.amount'), numeric: true, cell: (c) => fmt.money(c.amountCents, c.currency) },
              { key: 's', header: t('payments.col.status'), cell: (c) => <Pill tone={CHARGE_STATUS[c.status]?.tone ?? 'line'}>{t(CHARGE_STATUS[c.status]?.label ?? 'payments.status.pending')}</Pill> },
              { key: 'w', header: t('payments.col.created'), hideOnMobile: true, cell: (c) => fmt.dateMedium(c.createdAt) },
            ]}
          />
        )}
      </Card>
      {/* Each list is loaded only for who may read it (the server answers 403 otherwise). */}
      {disputes && <DisputesCard disputes={disputes} />}
      {payouts && <PayoutsCard payouts={payouts} />}
      <ReasonModal
        open={disconnect !== null}
        onOpenChange={(o) => !o && setDisconnect(null)}
        danger
        title={t('payments.disconnectTitle')}
        description={t('payments.disconnectBody')}
        confirmLabel={t('payments.disconnect')}
        onConfirm={async (reason) => {
          await call((api) => api.POST('/org/payments/accounts/{accountId}/disconnect', { params: { path: { accountId: disconnect as string } }, body: { reason } }));
          router.refresh();
        }}
      />
    </div>
  );
}

/** /financeiro/recebimentos/conectar — where Mercado Pago (OAuth) sends the clinic back. */
export function OauthReturn() {
  const { t } = useApp();
  const { call } = useApi();
  const router = useRouter();
  const toast = useToast();
  const search = useSearchParams();
  const [error, setError] = useState<unknown>(null);
  const started = useRef(false);
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    const code = search.get('code');
    const state = search.get('state');
    if (!code || !state) {
      router.replace('/financeiro/recebimentos');
      return;
    }
    call((api) => api.POST('/org/payments/accounts/oauth', { body: { code, state } }))
      .then(() => {
        toast.success(t('payments.connected'));
        router.replace('/financeiro/recebimentos');
      })
      .catch((e: unknown) => setError(e));
  }, [call, router, search, t, toast]);
  return (
    <div className="page">
      <TopBar title={t('payments.connecting')} />
      {error ? <ActionError error={error} /> : <p className="muted">{t('payments.connectingBody')}</p>}
      {error ? <Button href="/financeiro/recebimentos">{t('payments.back')}</Button> : null}
    </div>
  );
}

/** /financeiro/recebimentos/conectar/pagarme — Pagar.me needs the bank account and the legal representative. */
export function PagarmeConnectOverlay({ mode }: { mode: 'intercepted' | 'page' }) {
  const { t } = useApp();
  const { call } = useApi();
  const router = useRouter();
  const [f, setF] = useState<PagarmeForm>(EMPTY_PAGARME_FORM);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF((s) => ({ ...s, [k]: e.target.value }));
  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      const r = await call((api) => api.POST('/org/payments/accounts', { body: pagarmeRequest(f) }));
      if (r.nextUrl) window.location.assign(r.nextUrl);
      else router.push('/financeiro/recebimentos');
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };
  const field = (k: keyof typeof f, label: MessageKey, props: Record<string, unknown> = {}) => (
    <Field label={t(label)} required error={fieldError(t, error, PAGARME_ERROR_PATH[k])}>
      <TextInput value={String(f[k] ?? '')} onChange={set(k)} {...props} />
    </Field>
  );
  return (
    <RouteSheet
      mode={mode}
      parentHref="/financeiro/recebimentos"
      size="lg"
      eyebrow={t('payments.accounts')}
      title={t('payments.connect', { provider: 'Pagar.me' })}
      description={t('payments.pagarmeBody')}
      footer={
        <Button loading={busy} onClick={() => void submit()}>
          {t('payments.continue')}
        </Button>
      }
    >
      <form className="stack" onSubmit={(e) => (e.preventDefault(), void submit())}>
        {field('email', 'payments.f.email', { type: 'email' })}
        <h3 className="af-eyebrow">{t('payments.f.bank')}</h3>
        <div className="founder-fields">
          {field('holderName', 'payments.f.holderName')}
          {field('holderDocument', 'payments.f.holderDocument')}
          {field('bank', 'payments.f.bankCode', { inputMode: 'numeric', maxLength: 3 })}
          {field('branchNumber', 'payments.f.branch', { inputMode: 'numeric' })}
          {field('accountNumber', 'payments.f.account', { inputMode: 'numeric' })}
          {field('accountCheckDigit', 'payments.f.accountDigit', { maxLength: 2 })}
          <Field label={t('payments.f.accountType')}>
            <Select value={f.type} onValueChange={(v) => setF((s) => ({ ...s, type: v === 'savings' ? 'savings' : 'checking' }))} options={[{ value: 'checking', label: t('payments.f.checking') }, { value: 'savings', label: t('payments.f.savings') }]} />
          </Field>
        </div>
        <h3 className="af-eyebrow">{t('payments.f.representative')}</h3>
        <div className="founder-fields">
          {field('repName', 'payments.f.repName')}
          {field('repDocument', 'payments.f.repDocument')}
          {field('repEmail', 'payments.f.email', { type: 'email' })}
          {field('repBirthdate', 'payments.f.birthdate', { placeholder: 'DD/MM/AAAA' })}
          {field('repOccupation', 'payments.f.occupation')}
          {field('repPhone', 'payments.f.phone', { type: 'tel' })}
          <Field label={t('payments.f.monthlyIncome')} required error={fieldError(t, error, PAGARME_ERROR_PATH.repIncome)}>
            <MoneyInput value={f.repIncome} onValueChange={(v) => setF((s) => ({ ...s, repIncome: v }))} />
          </Field>
          <Field label={t('payments.f.annualRevenue')} required error={fieldError(t, error, PAGARME_ERROR_PATH.revenue)}>
            <MoneyInput value={f.revenue} onValueChange={(v) => setF((s) => ({ ...s, revenue: v }))} />
          </Field>
        </div>
        <ActionError error={error} />
      </form>
    </RouteSheet>
  );
}

/** /financeiro/recebimentos/cobrancas/nova — a charge and payment link for a patient. */
export function NewChargeOverlay({ mode, currency, methods }: { mode: 'intercepted' | 'page'; currency: string; methods: readonly string[] }) {
  const { t } = useApp();
  const { call } = useApi();
  const [amount, setAmount] = useState<number | null>(null);
  const [description, setDescription] = useState('');
  const [payer, setPayer] = useState({ name: '', email: '', phone: '', taxId: '' });
  const [installments, setInstallments] = useState<number | null>(1);
  const [days, setDays] = useState<number | null>(7);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const valid = (amount ?? 0) > 0 && description.trim().length >= 2 && payer.name.trim().length >= 2;
  const submit = async (overlay: { closeAfterSave: (m?: string) => void }) => {
    setBusy(true);
    setError(null);
    try {
      const digits = payer.taxId.replace(/\D/g, '');
      await call((api) =>
        api.POST('/org/payments/charges', {
          body: {
            amountCents: amount ?? 0,
            description: description.trim(),
            payer: {
              partyType: 'payer',
              name: payer.name.trim(),
              ...(payer.email.trim() ? { email: payer.email.trim() } : {}),
              ...(payer.phone.trim() ? { phone: payer.phone.trim() } : {}),
              ...(digits ? { taxId: { type: digits.length === 14 ? 'br.cnpj' : 'br.cpf', value: digits } } : {}),
            },
            maxInstallments: installments ?? 1,
            expiresInDays: days ?? 7,
          },
        }),
      );
      overlay.closeAfterSave(t('payments.chargeCreated'));
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <RouteSheet
      mode={mode}
      parentHref="/financeiro/recebimentos#cobrancas"
      size="lg"
      eyebrow={t('payments.charges')}
      title={t('payments.newCharge')}
      description={methods.length ? t('payments.newChargeBody', { methods: methods.map((m) => t(`countries.method.${m}` as MessageKey)).join(' · ') }) : t('payments.newChargeNoAccount')}
      footer={
        <WithOverlay>
          {(overlay) => (
            <>
              <Button variant="ghost" onClick={() => overlay.close()}>
                {t('common.cancel')}
              </Button>
              <Button loading={busy} disabled={!valid} onClick={() => void submit(overlay)}>
                {t('payments.createCharge')}
              </Button>
            </>
          )}
        </WithOverlay>
      }
    >
      <div className="stack">
        <div className="founder-fields">
          <Field label={t('payments.col.amount')} required error={fieldError(t, error, 'amountCents')}>
            <MoneyInput currency={currency} value={amount} onValueChange={setAmount} />
          </Field>
          <Field label={t('payments.col.description')} required error={fieldError(t, error, 'description')}>
            <TextInput value={description} maxLength={500} onChange={(e) => setDescription(e.target.value)} />
          </Field>
          <Field label={t('payments.f.payerName')} required error={fieldError(t, error, 'payer.name')}>
            <TextInput value={payer.name} maxLength={200} onChange={(e) => setPayer((s) => ({ ...s, name: e.target.value }))} />
          </Field>
          <Field label={t('payments.f.email')} optional error={fieldError(t, error, 'payer.email')}>
            <TextInput type="email" value={payer.email} onChange={(e) => setPayer((s) => ({ ...s, email: e.target.value }))} />
          </Field>
          <Field label={t('payments.f.phone')} optional error={fieldError(t, error, 'payer.phone')}>
            <TextInput type="tel" value={payer.phone} onChange={(e) => setPayer((s) => ({ ...s, phone: e.target.value }))} />
          </Field>
          <Field label={t('payments.f.payerTaxId')} optional hint={t('payments.f.payerTaxIdHint')} error={fieldError(t, error, 'payer.taxId.value', 'payer.taxId.type')}>
            <TextInput value={payer.taxId} inputMode="numeric" onChange={(e) => setPayer((s) => ({ ...s, taxId: e.target.value }))} />
          </Field>
          <Field label={t('payments.f.installments')}>
            <NumberInput value={installments} min={1} max={36} onValueChange={setInstallments} />
          </Field>
          <Field label={t('payments.f.expiresIn')}>
            <NumberInput value={days} min={1} max={60} onValueChange={setDays} unit={t('payments.f.days')} />
          </Field>
        </div>
        <ActionError error={error} />
      </div>
    </RouteSheet>
  );
}

/** /financeiro/recebimentos/cobrancas/[chargeId] — status, the payment link, refunds, cancellation. */
export function ChargeOverlay({ mode, charge }: { mode: 'intercepted' | 'page'; charge: Charge & { refunds: { id: string; amountCents: number; status: string; reason: string; createdAt: string }[]; disputes: { id: string; status: string }[] } }) {
  const { t, can, selection } = useApp();
  const { call } = useApi();
  const router = useRouter();
  const fmt = useFmt();
  const target = selection.orgId ? { kind: 'organization' as const, orgId: selection.orgId } : undefined;
  const [refund, setRefund] = useState<number | null>(null);
  const [open, setOpen] = useState<'refund' | 'cancel' | null>(null);
  const [error, setError] = useState<unknown>(null);
  const st = CHARGE_STATUS[charge.status];
  const refundable = charge.amountCents - charge.refundedCents;
  return (
    <RouteSheet
      mode={mode}
      parentHref="/financeiro/recebimentos#cobrancas"
      size="lg"
      eyebrow={t('payments.charges')}
      title={charge.description}
      headerAside={<Pill tone={st?.tone ?? 'line'}>{t(st?.label ?? 'payments.status.pending')}</Pill>}
    >
      <WithOverlay>
        {(overlay) => (
          <div className="stack stack--lg">
            <p className="pay-amount">{fmt.money(charge.amountCents, charge.currency)}</p>
            {['pending', 'requires_action', 'failed'].includes(charge.status) && <CopyField label={t('payments.link')} value={charge.paymentUrl} />}
            <dl className="countries-formats">
              <dt>{t('payments.col.payer')}</dt>
              <dd>{charge.payerName ?? '—'}</dd>
              <dt>{t('payments.provider')}</dt>
              <dd>{charge.provider}</dd>
              <dt>{t('payments.methods')}</dt>
              <dd>{charge.methods.map((m) => t(`countries.method.${m}` as MessageKey)).join(' · ')}</dd>
              {charge.paidAt && (
                <>
                  <dt>{t('payments.paidAt')}</dt>
                  <dd>
                    {fmt.dateTime(charge.paidAt)}
                    {charge.method ? ` · ${t(`countries.method.${charge.method}` as MessageKey)}` : ''}
                    {charge.installments && charge.installments > 1 ? ` · ${charge.installments}x` : ''}
                  </dd>
                </>
              )}
              <dt>{t('payments.expiresAt')}</dt>
              <dd>{fmt.dateMedium(charge.expiresAt)}</dd>
            </dl>
            {charge.refunds.length > 0 && (
              <section aria-labelledby="refunds-h">
                <h3 id="refunds-h" className="af-eyebrow">
                  {t('payments.refunds')}
                </h3>
                <ul className="billing-open">
                  {charge.refunds.map((r) => (
                    <li key={r.id}>
                      <span>
                        {fmt.money(r.amountCents, charge.currency)} · {r.reason}
                      </span>
                      <span className="muted small">{fmt.dateMedium(r.createdAt)}</span>
                    </li>
                  ))}
                </ul>
              </section>
            )}
            {charge.disputes.length > 0 && <Notice tone="danger">{t('payments.disputed')}</Notice>}
            <ChargeDisputes disputes={charge.disputes} />
            <div className="billing-actions">
              {can('payments.charge.refund', target) && ['paid', 'partially_refunded'].includes(charge.status) && (
                <>
                  <MoneyInput aria-label={t('payments.refundAmount')} currency={charge.currency} value={refund} maxCents={refundable} onValueChange={setRefund} />
                  <Button variant="ghost" onClick={() => setOpen('refund')} disabled={(refund ?? refundable) <= 0}>
                    {t('payments.refund')}
                  </Button>
                </>
              )}
              {can('payments.charge.cancel', target) && ['pending', 'requires_action', 'failed'].includes(charge.status) && (
                <Button variant="ghost" onClick={() => setOpen('cancel')}>
                  {t('payments.cancelCharge')}
                </Button>
              )}
              <Button variant="ghost" onClick={() => void call((api) => api.POST('/org/payments/charges/{chargeId}/refresh', { params: { path: { chargeId: charge.id } }, body: {} })).then(() => router.refresh(), setError)}>
                {t('payments.refresh')}
              </Button>
            </div>
            <ActionError error={error} />
            <ReasonModal
              open={open !== null}
              onOpenChange={(o) => !o && setOpen(null)}
              danger
              title={open === 'refund' ? t('payments.refundTitle', { amount: fmt.money(refund ?? refundable, charge.currency) }) : t('payments.cancelCharge')}
              confirmLabel={open === 'refund' ? t('payments.refund') : t('payments.cancelCharge')}
              onConfirm={async (reason) => {
                if (open === 'refund') await call((api) => api.POST('/org/payments/charges/{chargeId}/refunds', { params: { path: { chargeId: charge.id } }, body: { reason, ...(refund ? { amountCents: refund } : {}) } }));
                else await call((api) => api.POST('/org/payments/charges/{chargeId}/cancel', { params: { path: { chargeId: charge.id } }, body: { reason } }));
                overlay.closeAfterSave();
              }}
            />
          </div>
        )}
      </WithOverlay>
    </RouteSheet>
  );
}
