'use client';

import { Button, Checkbox, Field, Icon, IconButton, MoneyInput, NumberInput, Pill, SegmentedControl, Select, TextInput } from '@af/ui';
import { Plus, Trash } from '@af/ui/icons';
import { useState } from 'react';
import { RouteSheet } from '@/components/overlay/RouteOverlay';
import { useApi } from '@/lib/api/client';
import { useApp } from '@/lib/app-context';
import { WithOverlay, fieldError, useFmt } from '../founder/shared';
import { KIND_PATH, PartnerError, ruleChips, type CommissionRule, type PartnerKind, type Program } from './shared';
import './partners.css';

// ── Commission rules and the program ──────────────────────────────────────────────
type RuleDraft = { id: string | null; name: string; kind: 'percent' | 'fixed'; rate: number | null; amount: number | null; currency: string; duration: 'one_off' | 'recurring'; months: number | null; appliesTo: 'affiliate' | 'partner' | 'any'; isDefault: boolean; tiers: { minSales: number | null; value: number | null }[] };

const draftOf = (r: CommissionRule | null): RuleDraft =>
  r
    ? {
        id: r.id,
        name: r.name,
        kind: r.kind,
        rate: r.percentBp !== null ? r.percentBp / 100 : null,
        amount: r.amountCents,
        currency: r.currency ?? 'BRL',
        duration: r.duration,
        months: r.recurringMonths,
        appliesTo: r.appliesTo,
        isDefault: r.isDefault,
        tiers: r.tiers.map((x) => ({ minSales: x.minSales, value: r.kind === 'percent' ? (x.percentBp ?? 0) / 100 : (x.amountCents ?? null) })),
      }
    : { id: null, name: '', kind: 'percent', rate: 20, amount: null, currency: 'BRL', duration: 'recurring', months: 12, appliesTo: 'any', isDefault: false, tiers: [] };

export function RulesOverlay({ mode, kind, rules, program }: { mode: 'intercepted' | 'page'; kind: PartnerKind; rules: readonly CommissionRule[]; program: Program }) {
  const { t, can } = useApp();
  const { call } = useApi();
  const fmt = useFmt();
  const manage = can('platform.commission.manage', { kind: 'platform' });
  const [draft, setDraft] = useState<RuleDraft | null>(null);
  const [prog, setProg] = useState<{ model: Program['attributionModel']; window: number | null; hold: number | null; min: number | null }>({ model: program.attributionModel, window: program.attributionWindowDays, hold: program.holdDays, min: (program.minPayoutCents.BRL ?? program.defaultMinPayoutCents) });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const set = <K extends keyof RuleDraft>(k: K, v: RuleDraft[K]) => setDraft((d) => (d ? { ...d, [k]: v } : d));
  const ruleValid = !!draft && draft.name.trim().length > 0 && (draft.kind === 'percent' ? (draft.rate ?? 0) > 0 : (draft.amount ?? 0) > 0) && draft.tiers.every((x) => (x.minSales ?? 0) >= 1 && (x.value ?? 0) > 0);
  return (
    <RouteSheet mode={mode} parentHref={KIND_PATH[kind]} size="lg" eyebrow={t('partners.title')} title={t('partners.rules.title')} description={t('partners.rules.body')}>
      <WithOverlay>
        {(overlay) => {
          const run = async (fn: () => Promise<unknown>) => {
            setBusy(true);
            setError(null);
            try {
              await fn();
              overlay.closeAfterSave();
            } catch (e) {
              setError(e);
            } finally {
              setBusy(false);
            }
          };
          return (
            <div className="stack stack--lg">
              <ul className="pt-rules">
                {rules.map((r) => (
                  <li key={r.id} className="pt-rule-row">
                    <div className="founder-cell-stack">
                      <strong>
                        {r.name} {r.isDefault && <Pill tone="ok">{t('partners.rules.default')}</Pill>}
                      </strong>
                      <span className="small">{ruleChips(t, fmt, r).join(' → ')}</span>
                      <span className="muted small">{t('partners.rules.partnersUsing', { count: r.partners })}</span>
                    </div>
                    {manage && (
                      <div className="pt-actions">
                        <Button size="sm" variant="ghost" onClick={() => setDraft(draftOf(r))}>
                          {t('partners.rules.edit')}
                        </Button>
                        <Button size="sm" variant="ghost" loading={busy} onClick={() => void run(() => call((api) => api.POST('/founder/commission-rules/{ruleId}/archive', { params: { path: { ruleId: r.id } }, body: { archived: true } })))}>
                          {t('partners.rules.archive')}
                        </Button>
                      </div>
                    )}
                  </li>
                ))}
              </ul>
              {manage && !draft && (
                <div>
                  <Button leadingIcon={<Icon icon={Plus} />} variant="ghost" onClick={() => setDraft(draftOf(null))}>
                    {t('partners.rules.new')}
                  </Button>
                </div>
              )}
              {manage && draft && (
                <form
                  className="stack pt-rule-form"
                  onSubmit={(e) => {
                    e.preventDefault();
                    if (!ruleValid) return;
                    const body = {
                      name: draft.name.trim(),
                      kind: draft.kind,
                      percentBp: draft.kind === 'percent' ? Math.round((draft.rate ?? 0) * 100) : null,
                      amountCents: draft.kind === 'fixed' ? draft.amount : null,
                      currency: draft.kind === 'fixed' ? draft.currency : null,
                      duration: draft.duration,
                      recurringMonths: draft.duration === 'recurring' ? draft.months : null,
                      tiers: draft.tiers.map((x) => (draft.kind === 'percent' ? { minSales: x.minSales ?? 1, percentBp: Math.round((x.value ?? 0) * 100) } : { minSales: x.minSales ?? 1, amountCents: x.value ?? 1 })),
                      appliesTo: draft.appliesTo,
                      isDefault: draft.isDefault,
                    };
                    void run(() => (draft.id ? call((api) => api.PATCH('/founder/commission-rules/{ruleId}', { params: { path: { ruleId: draft.id! } }, body })) : call((api) => api.POST('/founder/commission-rules', { body }))));
                  }}
                >
                  <div className="founder-fields founder-fields--wide">
                    <Field label={t('partners.rules.name')} required>
                      <TextInput value={draft.name} maxLength={120} onChange={(e) => set('name', e.target.value)} />
                    </Field>
                    <Field label={t('partners.rules.kind')}>
                      <SegmentedControl aria-label={t('partners.rules.kind')} value={draft.kind} onValueChange={(v) => set('kind', v)} options={[{ value: 'percent', label: t('partners.rules.percent') }, { value: 'fixed', label: t('partners.rules.fixed') }]} />
                    </Field>
                    {draft.kind === 'percent' ? (
                      <Field label={t('partners.rules.rate')} required error={fieldError(t, error, 'percentBp')}>
                        <NumberInput value={draft.rate} min={0.01} max={100} decimals={2} onValueChange={(v) => set('rate', v)} />
                      </Field>
                    ) : (
                      <Field label={t('partners.rules.amount')} required error={fieldError(t, error, 'amountCents')}>
                        <MoneyInput currency={draft.currency} value={draft.amount} onValueChange={(v) => set('amount', v)} />
                      </Field>
                    )}
                    <Field label={t('partners.rules.duration')}>
                      <SegmentedControl aria-label={t('partners.rules.duration')} value={draft.duration} onValueChange={(v) => set('duration', v)} options={[{ value: 'recurring', label: t('partners.rules.recurring') }, { value: 'one_off', label: t('partners.rules.oneOff') }]} />
                    </Field>
                    {draft.duration === 'recurring' && (
                      <Field label={t('partners.rules.months')} optional>
                        <NumberInput value={draft.months} min={1} max={120} onValueChange={(v) => set('months', v)} />
                      </Field>
                    )}
                    <Field label={t('partners.rules.appliesTo')}>
                      <Select value={draft.appliesTo} onValueChange={(v) => set('appliesTo', v)} options={[{ value: 'any', label: t('partners.rules.any') }, { value: 'affiliate', label: t('partners.form.affiliate') }, { value: 'partner', label: t('partners.form.partner') }]} />
                    </Field>
                  </div>
                  <fieldset className="pt-tiers">
                    <legend className="af-eyebrow">{t('partners.rules.tiers')}</legend>
                    {draft.tiers.map((tier, i) => (
                      <div key={i} className="pt-tier">
                        <Field label={t('partners.rules.tierSales')}>
                          <NumberInput value={tier.minSales} min={1} max={1_000_000} onValueChange={(v) => set('tiers', draft.tiers.map((x, j) => (j === i ? { ...x, minSales: v } : x)))} />
                        </Field>
                        {draft.kind === 'percent' ? (
                          <Field label={t('partners.rules.rate')}>
                            <NumberInput value={tier.value} min={0.01} max={100} decimals={2} onValueChange={(v) => set('tiers', draft.tiers.map((x, j) => (j === i ? { ...x, value: v } : x)))} />
                          </Field>
                        ) : (
                          <Field label={t('partners.rules.amount')}>
                            <MoneyInput currency={draft.currency} value={tier.value} onValueChange={(v) => set('tiers', draft.tiers.map((x, j) => (j === i ? { ...x, value: v } : x)))} />
                          </Field>
                        )}
                        <IconButton icon={<Icon icon={Trash} />} aria-label={t('partners.rules.removeTier', { n: i + 1 })} onClick={() => set('tiers', draft.tiers.filter((_, j) => j !== i))} />
                      </div>
                    ))}
                    {fieldError(t, error, 'tiers') && <p className="af-error-text">{fieldError(t, error, 'tiers')}</p>}
                    <div>
                      <Button size="sm" variant="ghost" leadingIcon={<Icon icon={Plus} />} disabled={draft.tiers.length >= 10} onClick={() => set('tiers', [...draft.tiers, { minSales: null, value: null }])}>
                        {t('partners.rules.addTier')}
                      </Button>
                    </div>
                  </fieldset>
                  <Checkbox checked={draft.isDefault} onCheckedChange={(v) => set('isDefault', v)} label={t('partners.rules.makeDefault')} />
                  <div className="pt-actions">
                    <Button variant="ghost" onClick={() => setDraft(null)}>
                      {t('common.cancel')}
                    </Button>
                    <Button type="submit" loading={busy} disabled={!ruleValid}>
                      {t('partners.rules.save')}
                    </Button>
                  </div>
                </form>
              )}

              <section className="founder-section" aria-labelledby="pt-program-h">
                <h3 id="pt-program-h" className="af-eyebrow">
                  {t('partners.program.title')}
                </h3>
                <form
                  className="stack"
                  onSubmit={(e) => {
                    e.preventDefault();
                    void run(() =>
                      call((api) =>
                        api.PUT('/founder/partners/program', {
                          body: { attributionModel: prog.model, attributionWindowDays: prog.window ?? 90, holdDays: prog.hold ?? 30, minPayoutCents: { ...program.minPayoutCents, BRL: prog.min ?? 0 } },
                        }),
                      ),
                    );
                  }}
                >
                  <div className="founder-fields founder-fields--wide">
                    <Field label={t('partners.program.model')}>
                      <SegmentedControl
                        aria-label={t('partners.program.model')}
                        disabled={!manage}
                        value={prog.model}
                        onValueChange={(v) => setProg((s) => ({ ...s, model: v }))}
                        options={[{ value: 'first_touch', label: t('partners.program.firstTouch') }, { value: 'last_touch', label: t('partners.program.lastTouch') }]}
                      />
                    </Field>
                    <Field label={t('partners.program.window')}>
                      <NumberInput value={prog.window} min={1} max={730} disabled={!manage} onValueChange={(v) => setProg((s) => ({ ...s, window: v }))} />
                    </Field>
                    <Field label={t('partners.program.hold')}>
                      <NumberInput value={prog.hold} min={0} max={180} disabled={!manage} onValueChange={(v) => setProg((s) => ({ ...s, hold: v }))} />
                    </Field>
                    <Field label={t('partners.program.min')}>
                      <MoneyInput value={prog.min} disabled={!manage} onValueChange={(v) => setProg((s) => ({ ...s, min: v }))} />
                    </Field>
                  </div>
                  {manage && (
                    <div className="pt-actions">
                      <Button type="submit" loading={busy}>
                        {t('partners.program.save')}
                      </Button>
                    </div>
                  )}
                </form>
              </section>
              <PartnerError error={error} />
            </div>
          );
        }}
      </WithOverlay>
    </RouteSheet>
  );
}

// ── Payouts (approval queue and one payout) ───────────────────────────────────────
