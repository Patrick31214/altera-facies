'use client';

import { unwrap } from '@af/sdk';
import { Button, Field, Select, TextInput } from '@af/ui';
import { useSearchParams } from 'next/navigation';
import { useState } from 'react';
import { RouteSheet } from '@/components/overlay/RouteOverlay';
import { useApi } from '@/lib/api/client';
import { useApp } from '@/lib/app-context';
import { WithOverlay, fieldError, usePaged } from '../../founder/shared';
import { useCountryDetail } from '../../network/useCountries';
import { LedgerTable, PayoutTable } from '../PartnerOverlays';
import { PartnerError, type LedgerPage, type Portal } from '../shared';

/** /parceiro/ganhos — the full commission statement (keyset pages). */
export function PortalLedgerOverlay({ mode, first }: { mode: 'intercepted' | 'page'; first: LedgerPage }) {
  const { t } = useApp();
  const { api } = useApi();
  const paged = usePaged(first, (cursor) => unwrap(api.GET('/partner/ledger', { params: { query: { cursor, limit: 50 } } })));
  return (
    <RouteSheet mode={mode} parentHref="/parceiro" size="lg" eyebrow={t('partners.portal.title')} title={t('partners.portal.earnings')}>
      <LedgerTable rows={paged.rows} nextCursor={paged.nextCursor} onLoadMore={() => void paged.loadMore()} loadingMore={paged.loadingMore} />
    </RouteSheet>
  );
}

/** /parceiro/repasses — every payout; ?repasse=<id> (notifications) puts that one first. */
export function PortalPayoutsOverlay({ mode, data }: { mode: 'intercepted' | 'page'; data: Portal }) {
  const { t } = useApp();
  const { call } = useApi();
  const params = useSearchParams();
  const focus = params.get('repasse');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const rows = focus ? [...data.payouts].sort((a, b) => Number(b.id === focus) - Number(a.id === focus)) : data.payouts;
  return (
    <RouteSheet mode={mode} parentHref="/parceiro" size="lg" eyebrow={t('partners.portal.title')} title={t('partners.portal.payouts')}>
      <div className="stack">
        <PayoutTable rows={rows} />
        {data.countryCode !== 'BR' && (
          <section className="founder-section" aria-labelledby="pt-stripe-h">
            <h3 id="pt-stripe-h" className="af-eyebrow">
              {t('partners.portal.stripe')}
            </h3>
            {data.payoutAccount && <p className="small">{t('partners.portal.stripeStatus', { status: data.payoutAccount.status })}</p>}
            <div>
              <Button
                loading={busy}
                onClick={() =>
                  void (async () => {
                    setBusy(true);
                    setError(null);
                    try {
                      const r = await call((api) => api.POST('/partner/payout-account', { body: {} }));
                      window.location.assign(r.url);
                    } catch (e) {
                      setError(e);
                    } finally {
                      setBusy(false);
                    }
                  })()
                }
              >
                {t('partners.portal.stripeConnect')}
              </Button>
            </div>
          </section>
        )}
        <PartnerError error={error} />
      </div>
    </RouteSheet>
  );
}

const PIX_TYPES = ['cpf', 'cnpj', 'email', 'phone', 'random'] as const;

/** /parceiro/dados-fiscais — tax data and the Pix key (changing where money goes asks for re-authentication). */
export function PortalTaxOverlay({ mode, data }: { mode: 'intercepted' | 'page'; data: Portal }) {
  const { t } = useApp();
  const { call } = useApi();
  const country = useCountryDetail(data.countryCode);
  const types = country?.taxIdTypes ?? [];
  const [legalName, setLegalName] = useState(data.tax.legalName ?? '');
  const [taxType, setTaxType] = useState(data.tax.taxIdType ?? (data.countryCode === 'BR' ? 'br.cpf' : `${data.countryCode.toLowerCase()}.tax_id`));
  const [taxValue, setTaxValue] = useState(data.tax.taxId ?? '');
  const [pixType, setPixType] = useState<(typeof PIX_TYPES)[number]>((data.tax.pixKeyType as (typeof PIX_TYPES)[number] | null) ?? 'cpf');
  const [pixKey, setPixKey] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const formId = 'partner-tax';
  const br = data.countryCode === 'BR';
  const valid = legalName.trim().length >= 2 && taxValue.trim().length >= 3 && (!br || !!data.tax.pixKeyHint || pixKey.trim().length >= 3);
  return (
    <RouteSheet
      mode={mode}
      parentHref="/parceiro"
      size="md"
      eyebrow={t('partners.portal.title')}
      title={t('partners.portal.tax')}
      footer={
        <WithOverlay>
          {(overlay) => (
            <>
              <Button variant="ghost" onClick={() => overlay.close()}>
                {t('common.cancel')}
              </Button>
              <Button type="submit" form={formId} loading={busy} disabled={!valid}>
                {t('common.save')}
              </Button>
            </>
          )}
        </WithOverlay>
      }
    >
      <WithOverlay>
        {(overlay) => (
          <form
            id={formId}
            className="stack"
            onSubmit={(e) => {
              e.preventDefault();
              if (!valid) return;
              void (async () => {
                setBusy(true);
                setError(null);
                try {
                  await call((api) =>
                    api.PUT('/partner/tax', {
                      body: { legalName: legalName.trim(), taxId: { type: taxType, value: taxValue.trim() }, ...(br && pixKey.trim() ? { pixKey: { type: pixType, key: pixKey.trim() } } : {}) },
                    }),
                  );
                  overlay.closeAfterSave();
                } catch (err) {
                  setError(err);
                } finally {
                  setBusy(false);
                }
              })();
            }}
          >
            <Field label={t('partners.portal.legalName')} required>
              <TextInput value={legalName} maxLength={200} autoComplete="name" onChange={(e) => setLegalName(e.target.value)} />
            </Field>
            <div className="founder-fields">
              <Field label={t('partners.portal.taxIdType')} error={fieldError(t, error, 'taxId.type')}>
                <Select value={types.some((x) => x.id === taxType) ? taxType : (types[0]?.id ?? '')} onValueChange={setTaxType} options={types.map((x) => ({ value: x.id, label: x.abbreviation }))} />
              </Field>
              <Field label={t('partners.portal.taxId')} required error={fieldError(t, error, 'taxId.value')}>
                <TextInput value={taxValue} maxLength={40} onChange={(e) => setTaxValue(e.target.value)} />
              </Field>
            </div>
            {br && (
              <div className="founder-fields">
                <Field label={t('partners.portal.pixType')}>
                  <Select value={pixType} onValueChange={(v) => setPixType(v)} options={PIX_TYPES.map((p) => ({ value: p, label: t(`partners.portal.pix.${p}`) }))} />
                </Field>
                <Field label={t('partners.portal.pixKey')} hint={data.tax.pixKeyHint ?? undefined} required={!data.tax.pixKeyHint} error={fieldError(t, error, 'pixKey.key')}>
                  <TextInput value={pixKey} maxLength={140} autoComplete="off" onChange={(e) => setPixKey(e.target.value)} />
                </Field>
              </div>
            )}
            <PartnerError error={error} />
          </form>
        )}
      </WithOverlay>
    </RouteSheet>
  );
}
