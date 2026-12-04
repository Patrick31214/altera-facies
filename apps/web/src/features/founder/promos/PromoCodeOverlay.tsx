'use client';

import { Button, Checkbox, DatePicker, Eyebrow, Field, Icon, MoneyInput, NumberInput, Pill, SegmentedControl, TextInput, ToggleRow, type IsoDate } from '@af/ui';
import { ArrowCounterClockwise, Trash } from '@af/ui/icons';
import { useState } from 'react';
import { RouteSheet } from '@/components/overlay/RouteOverlay';
import { useApi } from '@/lib/api/client';
import { useApp } from '@/lib/app-context';
import { endOfDayIso, isoToDate, startOfDayIso } from '../format';
import { ActionError, WithOverlay, fieldError, useFmt } from '../shared';
import { useBenefit } from '../PlanStatusPill';
import { ReasonModal } from '../ReasonModal';
import type { Plan, PromoCode } from '../types';

interface CodeDraft {
  code: string;
  description: string;
  discountKind: 'percent' | 'fixed';
  /** Percent as typed (30 = 30%); sent as basis points. */
  percent: number | null;
  amountOffCents: number | null;
  forever: boolean;
  durationCycles: number | null;
  maxRedemptions: number | null;
  perCustomerLimit: number | null;
  validFrom: IsoDate | null;
  validUntil: IsoDate | null;
  firstPurchaseOnly: boolean;
  planIds: string[];
  status: 'active' | 'paused' | 'archived';
}

function draftOf(c: PromoCode | null): CodeDraft {
  return {
    code: c?.code ?? '',
    description: c?.description ?? '',
    discountKind: c?.discountKind ?? 'percent',
    percent: c && c.percentBp !== null ? c.percentBp / 100 : null,
    amountOffCents: c?.amountOffCents ?? null,
    forever: c ? c.durationCycles === null : false,
    durationCycles: c ? c.durationCycles : 3,
    maxRedemptions: c?.maxRedemptions ?? null,
    perCustomerLimit: c?.perCustomerLimit ?? 1,
    validFrom: isoToDate(c?.validFrom ?? null),
    validUntil: isoToDate(c?.validUntil ?? null),
    firstPurchaseOnly: c?.firstPurchaseOnly ?? false,
    planIds: c ? [...c.planIds] : [],
    status: c?.status ?? 'active',
  };
}

function common(d: CodeDraft) {
  return {
    description: d.description.trim() || null,
    discountKind: d.discountKind,
    percentBp: d.discountKind === 'percent' && d.percent !== null ? Math.round(d.percent * 100) : null,
    amountOffCents: d.discountKind === 'fixed' ? d.amountOffCents : null,
    durationCycles: d.forever ? null : d.durationCycles,
    maxRedemptions: d.maxRedemptions,
    perCustomerLimit: d.perCustomerLimit ?? 1,
    validFrom: startOfDayIso(d.validFrom),
    validUntil: endOfDayIso(d.validUntil),
    firstPurchaseOnly: d.firstPurchaseOnly,
    planIds: d.planIds,
  };
}

/** Create or edit a promo code (/founder/promocoes/codigos/novo, /founder/promocoes/codigos/[id], /founder/planos/codigos/novo). */
export function PromoCodeOverlay({
  mode,
  parentHref,
  code,
  plans,
}: {
  mode: 'intercepted' | 'page';
  parentHref: string;
  code: PromoCode | null;
  plans: readonly Plan[];
}) {
  const { t, can } = useApp();
  const { call } = useApi();
  const fmt = useFmt();
  const benefit = useBenefit();
  const [d, setD] = useState<CodeDraft>(() => draftOf(code));
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const manage = can('platform.promo.manage', { kind: 'platform' });
  const ro = !manage || !!code?.deleted;
  const formId = 'founder-promo-code';
  const eligible = plans.filter((p) => !p.deleted);
  const valid =
    (code !== null || /^[A-Z0-9][A-Z0-9_-]{2,39}$/.test(d.code.trim().toUpperCase())) &&
    (d.discountKind === 'percent' ? (d.percent ?? 0) > 0 : (d.amountOffCents ?? 0) > 0) &&
    (d.forever || (d.durationCycles ?? 0) >= 1);

  const save = async (closeAfterSave: (m?: string) => void) => {
    setBusy(true);
    setError(null);
    try {
      if (code) {
        await call((api) =>
          api.PATCH('/founder/promo-codes/{promoCodeId}', { params: { path: { promoCodeId: code.id } }, body: { ...common(d), status: d.status } }),
        );
        closeAfterSave();
      } else {
        const created = await call((api) => api.POST('/founder/promo-codes', { body: { ...common(d), code: d.code.trim().toUpperCase() } }));
        closeAfterSave(t('founder.promo.codeCreated', { code: created.code }));
      }
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };

  const set = <K extends keyof CodeDraft>(k: K, v: CodeDraft[K]) => setD((s) => ({ ...s, [k]: v }));

  return (
    <RouteSheet
      mode={mode}
      parentHref={parentHref}
      size="lg"
      eyebrow={t('founder.promo.codeEyebrow')}
      title={code ? code.code : t('founder.promo.newCode')}
      description={code ? benefit(code) : t('founder.promo.newCodeBody')}
      headerAside={code?.deleted ? <Pill tone="line">{t('founder.plan.status.deleted')}</Pill> : undefined}
      footer={
        <WithOverlay>
          {(overlay) =>
            !manage ? (
              <Button variant="ghost" onClick={() => overlay.close()}>
                {t('common.close')}
              </Button>
            ) : code?.deleted ? (
              <Button
                leadingIcon={<Icon icon={ArrowCounterClockwise} />}
                loading={busy}
                onClick={() =>
                  void (async () => {
                    setBusy(true);
                    setError(null);
                    try {
                      await call((api) => api.POST('/founder/promo-codes/{promoCodeId}/restore', { params: { path: { promoCodeId: code.id } }, body: {} }));
                      overlay.closeAfterSave(t('founder.promo.codeRestored'));
                    } catch (e) {
                      setError(e);
                    } finally {
                      setBusy(false);
                    }
                  })()
                }
              >
                {t('common.restore')}
              </Button>
            ) : (
              <>
                {code && (
                  <Button variant="ghost" leadingIcon={<Icon icon={Trash} />} onClick={() => setDeleting(true)}>
                    {t('common.delete')}
                  </Button>
                )}
                <Button variant="ghost" onClick={() => overlay.close()}>
                  {t('common.cancel')}
                </Button>
                <Button type="submit" form={formId} loading={busy} disabled={!valid}>
                  {code ? t('common.save') : t('founder.promo.createCode')}
                </Button>
              </>
            )
          }
        </WithOverlay>
      }
    >
      <WithOverlay>
        {(overlay) => (
          <form
            id={formId}
            className="founder-editor"
            onSubmit={(e) => {
              e.preventDefault();
              if (valid && !ro) void save((m) => overlay.closeAfterSave(m));
            }}
          >
            {code && (
              <p className="muted small">
                {t('founder.promo.usage', {
                  used: fmt.int(code.redemptionsCount),
                  max: code.maxRedemptions === null ? t('founder.promo.noMax') : fmt.int(code.maxRedemptions),
                  links: fmt.int(code.linksCount),
                })}
              </p>
            )}
            <div className="founder-fields founder-fields--wide">
              <Field label={t('founder.promo.codeLabel')} hint={code ? undefined : t('founder.promo.codeHint')} required error={fieldError(t, error, 'code')}>
                <TextInput
                  value={d.code}
                  disabled={!!code || ro}
                  maxLength={40}
                  spellCheck={false}
                  className="founder-code"
                  onChange={(e) => set('code', e.target.value.toUpperCase().replace(/\s/g, ''))}
                />
              </Field>
              <Field label={t('founder.promo.description')} optional error={fieldError(t, error, 'description')}>
                <TextInput value={d.description} maxLength={300} disabled={ro} onChange={(e) => set('description', e.target.value)} />
              </Field>
            </div>

            <section className="founder-section" aria-labelledby="founder-discount-h">
              <h3 id="founder-discount-h" className="af-eyebrow">
                {t('founder.promo.discount')}
              </h3>
              <SegmentedControl
                aria-label={t('founder.promo.discountKind')}
                value={d.discountKind}
                disabled={ro}
                onValueChange={(v) => set('discountKind', v)}
                options={[
                  { value: 'percent', label: t('founder.promo.percent') },
                  { value: 'fixed', label: t('founder.promo.fixed') },
                ]}
              />
              <div className="founder-fields">
                {d.discountKind === 'percent' ? (
                  <Field label={t('founder.promo.percentLabel')} required error={fieldError(t, error, 'percentBp')}>
                    <NumberInput value={d.percent} min={0.01} max={100} decimals={2} unit="%" disabled={ro} onValueChange={(v) => set('percent', v)} />
                  </Field>
                ) : (
                  <Field label={t('founder.promo.amountLabel')} required error={fieldError(t, error, 'amountOffCents')}>
                    <MoneyInput value={d.amountOffCents} maxCents={100_000_000} disabled={ro} onValueChange={(v) => set('amountOffCents', v)} />
                  </Field>
                )}
                <div className="stack">
                  <Eyebrow>{t('founder.promo.duration')}</Eyebrow>
                  <SegmentedControl
                    aria-label={t('founder.promo.duration')}
                    value={d.forever ? 'forever' : 'cycles'}
                    disabled={ro}
                    onValueChange={(v) => set('forever', v === 'forever')}
                    options={[
                      { value: 'cycles', label: t('founder.promo.durationCycles') },
                      { value: 'forever', label: t('founder.promo.durationForever') },
                    ]}
                  />
                </div>
                {!d.forever && (
                  <Field label={t('founder.promo.cycles')} hint={t('founder.promo.cyclesHint')} required error={fieldError(t, error, 'durationCycles')}>
                    <NumberInput value={d.durationCycles} min={1} max={120} disabled={ro} onValueChange={(v) => set('durationCycles', v)} />
                  </Field>
                )}
              </div>
            </section>

            <section className="founder-section" aria-labelledby="founder-limits-code-h">
              <h3 id="founder-limits-code-h" className="af-eyebrow">
                {t('founder.promo.rules')}
              </h3>
              <div className="founder-fields">
                <Field label={t('founder.promo.maxRedemptions')} hint={t('founder.promo.emptyNoLimit')} error={fieldError(t, error, 'maxRedemptions')}>
                  <NumberInput value={d.maxRedemptions} min={1} max={10_000_000} placeholder={t('founder.promo.noMax')} disabled={ro} onValueChange={(v) => set('maxRedemptions', v)} />
                </Field>
                <Field label={t('founder.promo.perCustomer')} error={fieldError(t, error, 'perCustomerLimit')}>
                  <NumberInput value={d.perCustomerLimit} min={1} max={100} disabled={ro} onValueChange={(v) => set('perCustomerLimit', v)} />
                </Field>
                <Field label={t('founder.promo.validFrom')} optional error={fieldError(t, error, 'validFrom')}>
                  <DatePicker value={d.validFrom} disabled={ro} onValueChange={(v) => set('validFrom', v)} />
                </Field>
                <Field label={t('founder.promo.validUntil')} optional error={fieldError(t, error, 'validUntil')}>
                  <DatePicker value={d.validUntil} min={d.validFrom ?? undefined} disabled={ro} onValueChange={(v) => set('validUntil', v)} />
                </Field>
              </div>
              <ToggleRow
                label={t('founder.promo.firstPurchase')}
                description={t('founder.promo.firstPurchaseHint')}
                checked={d.firstPurchaseOnly}
                disabled={ro}
                onCheckedChange={(v) => set('firstPurchaseOnly', v)}
              />
              {code && (
                <div className="stack">
                  <Eyebrow>{t('founder.promo.status')}</Eyebrow>
                  <SegmentedControl
                    aria-label={t('founder.promo.status')}
                    value={d.status}
                    disabled={ro}
                    onValueChange={(v) => set('status', v)}
                    options={[
                      { value: 'active', label: t('founder.promo.status.active') },
                      { value: 'paused', label: t('founder.promo.status.paused') },
                      { value: 'archived', label: t('founder.promo.status.archived') },
                    ]}
                  />
                </div>
              )}
            </section>

            <fieldset className="founder-section founder-fieldset" disabled={ro}>
              <legend className="af-eyebrow">{t('founder.promo.eligiblePlans')}</legend>
              <p className="muted small">{d.planIds.length === 0 ? t('founder.promo.allPlans') : t('founder.promo.somePlans', { count: d.planIds.length })}</p>
              <div className="founder-fields founder-fields--wide">
                {eligible.map((p) => (
                  <Checkbox
                    key={p.id}
                    label={p.name}
                    description={t('founder.plan.perMonth', { price: fmt.money(p.priceMonthlyCents) })}
                    checked={d.planIds.includes(p.id)}
                    disabled={ro}
                    onCheckedChange={(on) => set('planIds', on ? [...d.planIds, p.id] : d.planIds.filter((x) => x !== p.id))}
                  />
                ))}
              </div>
              {fieldError(t, error, 'planIds') && <p className="af-error-text">{fieldError(t, error, 'planIds')}</p>}
            </fieldset>

            <ActionError error={error} />
            {code && (
              <ReasonModal
                open={deleting}
                onOpenChange={setDeleting}
                danger
                title={t('founder.promo.deleteTitle', { code: code.code })}
                description={t('common.trashNote')}
                confirmLabel={t('common.delete')}
                onConfirm={async (reason) => {
                  await call((api) => api.POST('/founder/promo-codes/{promoCodeId}/delete', { params: { path: { promoCodeId: code.id } }, body: { reason } }));
                  overlay.closeAfterSave(t('founder.promo.codeDeleted'));
                }}
              />
            )}
          </form>
        )}
      </WithOverlay>
    </RouteSheet>
  );
}
