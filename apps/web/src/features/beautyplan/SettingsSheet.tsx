'use client';

import { Button, Checkbox, Field, NumberInput, RadioCardGroup, Skeleton, TextInput, Textarea, ToggleRow } from '@af/ui';
import { useEffect, useState } from 'react';
import { RouteSheet, useOverlay } from '@/components/overlay/RouteOverlay';
import { useApi } from '@/lib/api/client';
import { useApp } from '@/lib/app-context';
import { ActionError } from '../founder/shared';
import { useUpload } from '../network/useUpload';
import { PLAN_METHODS, type PlanMethod, type PlanSettings } from './types';
import './beautyplan.css';

/**
 * The plans' presentation and payment defaults (`/beauty-plans/configuracoes`): the logo and
 * accent colour the patient sees, how long a plan is valid, the payment methods, the card's
 * maximum instalments (never above the country's), the cash discount, payment per step and the
 * closing note. Saved for this unit or as the organization's default.
 */
export function SettingsSheet({ mode }: { mode: 'intercepted' | 'page' }) {
  const { t } = useApp();
  return (
    <RouteSheet mode={mode} parentHref="/beauty-plans" size="lg" title={t('beautyPlan.settings.title')} description={t('beautyPlan.settings.hint')}>
      <SettingsBody />
    </RouteSheet>
  );
}

const HEX = /^#[0-9A-Fa-f]{6}$/;

function SettingsBody() {
  const { t, selection, can } = useApp();
  const { call } = useApi();
  const overlay = useOverlay();
  const logo = useUpload('clinic_asset');
  const [scope, setScope] = useState<'clinic' | 'organization'>(selection.clinicId ? 'clinic' : 'organization');
  const clinicId = scope === 'clinic' ? selection.clinicId : null;
  const [s, setS] = useState<PlanSettings | null>(null);
  const [logoId, setLogoId] = useState<string | null>(null);
  const [accent, setAccent] = useState('');
  const [validity, setValidity] = useState<number | null>(30);
  const [methods, setMethods] = useState<PlanMethod[]>([]);
  const [maxInst, setMaxInst] = useState<number | null>(1);
  const [cashPct, setCashPct] = useState<number | null>(0);
  const [perStep, setPerStep] = useState(false);
  const [closing, setClosing] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [attempted, setAttempted] = useState(false);

  useEffect(() => {
    let live = true;
    call((api) => api.GET('/beauty-plans/settings', { params: { query: clinicId ? { clinicId } : {} } })).then(
      (v) => {
        if (!live) return;
        setS(v);
        setLogoId(v.logoObjectId);
        setAccent(v.accentColor ?? '');
        setValidity(v.defaultValidityDays);
        setMethods([...v.paymentMethods]);
        setMaxInst(v.maxInstallments);
        setCashPct(v.cashDiscountBps / 100);
        setPerStep(v.allowPerStep);
        setClosing(v.closingNote ?? '');
      },
      (e: unknown) => live && setError(e),
    );
    return () => {
      live = false;
    };
  }, [call, clinicId]);

  if (!s) return error ? <ActionError error={error} /> : <Skeleton height={420} />;

  const countryMax = s.country.maxInstallments;
  const bad = {
    accent: accent !== '' && !HEX.test(accent),
    validity: !validity || validity < 1 || validity > 180,
    methods: methods.length === 0,
    maxInst: methods.includes('card') && (!maxInst || maxInst < 1 || maxInst > countryMax),
    cash: (cashPct ?? 0) < 0 || (cashPct ?? 0) > 50,
  };

  const save = async () => {
    setAttempted(true);
    if (Object.values(bad).some(Boolean) || busy) return;
    setBusy(true);
    setError(null);
    try {
      await call((api) =>
        api.PUT('/beauty-plans/settings', {
          body: {
            clinicId,
            logoObjectId: logoId,
            accentColor: accent || null,
            defaultValidityDays: validity!,
            paymentMethods: methods,
            maxInstallments: methods.includes('card') ? maxInst! : 1,
            cashDiscountBps: Math.round((cashPct ?? 0) * 100),
            allowPerStep: perStep,
            closingNote: closing.trim() || null,
          },
        }),
      );
      overlay.closeAfterSave();
    } catch (e) {
      setError(e);
      setBusy(false);
    }
  };

  return (
    <form
      className="bp-form"
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      {selection.clinicId && (
        <Field label={t('beautyPlan.settings.scope')}>
          <RadioCardGroup
            value={scope}
            onValueChange={(v) => setScope(v)}
            options={[
              { value: 'clinic', title: t('beautyPlan.settings.scopeClinic'), description: t('beautyPlan.settings.scopeClinicHint') },
              { value: 'organization', title: t('beautyPlan.settings.scopeOrg'), description: t('beautyPlan.settings.scopeOrgHint') },
            ]}
          />
        </Field>
      )}
      {!s.saved && <p className="muted small">{t('beautyPlan.settings.defaults')}</p>}

      <fieldset className="bp-fieldset">
        <legend>{t('beautyPlan.settings.presentation')}</legend>
        <div className="bp-row">
          {s.branding.logoUrl && logoId === s.logoObjectId ? (
            // eslint-disable-next-line @next/next/no-img-element -- a short-lived signed URL of the clinic's own logo
            <img className="bp-view__logo" src={s.branding.logoUrl} alt={t('beautyPlan.settings.logoAlt')} width={40} height={40} />
          ) : (
            <span className="bp-view__initial" aria-hidden>
              {s.branding.clinicName.charAt(0).toUpperCase() || '·'}
            </span>
          )}
          <span className="small">{logoId ? (logoId === s.logoObjectId ? t('beautyPlan.settings.logoSaved') : t('beautyPlan.settings.logoNew')) : t('beautyPlan.settings.noLogo')}</span>
        </div>
        {can('files.clinic_asset.upload') && (
          <Field label={t('beautyPlan.settings.logo')} hint={t('beautyPlan.settings.logoHint')} optional>
            <input
              type="file"
              accept="image/png,image/jpeg,image/webp"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) void logo.upload(f).then((r) => r && setLogoId(r.objectId));
              }}
            />
          </Field>
        )}
        {logo.state.status === 'uploading' && <p className="muted small">{t('beautyPlan.settings.uploading', { pct: Math.round(logo.state.progress * 100) })}</p>}
        {logo.state.status === 'error' && <ActionError error={logo.state.error} />}
        {logoId && (
          <Button type="button" size="sm" variant="quiet" onClick={() => setLogoId(null)}>
            {t('beautyPlan.settings.removeLogo')}
          </Button>
        )}
        <Field label={t('beautyPlan.settings.accent')} hint={t('beautyPlan.settings.accentHint')} error={attempted && bad.accent ? t('beautyPlan.err.color') : undefined} optional>
          <TextInput value={accent} onChange={(e) => setAccent(e.target.value.trim())} maxLength={7} placeholder="#C98A22" />
        </Field>
        <Field label={t('beautyPlan.editor.closingNote')} hint={t('beautyPlan.settings.closingHint')} optional>
          <Textarea value={closing} onChange={(e) => setClosing(e.target.value)} maxLength={2000} rows={2} />
        </Field>
      </fieldset>

      <fieldset className="bp-fieldset">
        <legend>{t('beautyPlan.editor.payment')}</legend>
        <Field label={t('beautyPlan.settings.validity')} error={attempted && bad.validity ? t('beautyPlan.err.validity') : undefined} required>
          <NumberInput value={validity} onValueChange={setValidity} min={1} max={180} decimals={0} inputMode="numeric" unit={t('beautyPlan.settings.days')} />
        </Field>
        <div className="bp-row" role="group" aria-label={t('beautyPlan.editor.methods')}>
          {PLAN_METHODS.map((m) => (
            <Checkbox key={m} label={t(`beautyPlan.method.${m}`)} checked={methods.includes(m)} onCheckedChange={(on) => setMethods(on ? [...methods, m] : methods.filter((x) => x !== m))} />
          ))}
        </div>
        {attempted && bad.methods && (
          <p className="bp-alert small" role="alert">
            {t('beautyPlan.err.methods')}
          </p>
        )}
        {methods.includes('card') && (
          <Field label={t('beautyPlan.editor.maxInstallments')} hint={t('beautyPlan.editor.maxInstallmentsHint', { max: countryMax })} error={attempted && bad.maxInst ? t('beautyPlan.err.installmentsMax', { max: countryMax }) : undefined} required>
            <NumberInput value={maxInst} onValueChange={setMaxInst} min={1} max={countryMax} decimals={0} inputMode="numeric" unit="×" />
          </Field>
        )}
        <Field label={t('beautyPlan.editor.cashDiscount')} hint={t('beautyPlan.editor.cashDiscountHint')} error={attempted && bad.cash ? t('beautyPlan.err.cashDiscount') : undefined} optional>
          <NumberInput value={cashPct} onValueChange={setCashPct} min={0} max={50} decimals={2} inputMode="decimal" unit="%" />
        </Field>
        <ToggleRow label={t('beautyPlan.editor.perStep')} description={t('beautyPlan.editor.perStepHint')} checked={perStep} onCheckedChange={setPerStep} />
      </fieldset>

      <ActionError error={error} />
      <div className="bp-row bp-row--between">
        <Button type="button" variant="ghost" onClick={() => overlay.close()}>
          {t('common.cancel')}
        </Button>
        <Button type="submit" loading={busy}>
          {t('common.save')}
        </Button>
      </div>
    </form>
  );
}
