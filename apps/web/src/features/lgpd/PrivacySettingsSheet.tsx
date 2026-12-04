'use client';

import { ApiError } from '@af/sdk';
import { Button, EmptyState, Field, NumberInput, Skeleton, TextInput, Textarea, ToggleRow } from '@af/ui';
import { useSearchParams } from 'next/navigation';
import { useEffect, useState } from 'react';
import { RouteSheet, useOverlay } from '@/components/overlay/RouteOverlay';
import { useApi } from '@/lib/api/client';
import { useApp } from '@/lib/app-context';
import { settingsProblem, type PassportSettings } from '../passport/lib';
import { failure } from '../patients/errors';
import type { LgpdSettings } from './lib';
import './lgpd.css';

/**
 * Privacy settings over the queue (`/privacidade/configuracoes`): the data protection officer and
 * the rules shown to patients in the portal (LGPD settings), and the Beauty Passport share-link
 * rules (days, converted to hours for the server). Each part appears only to whoever may change it.
 */
export function PrivacySettingsSheet({ mode }: { mode: 'intercepted' | 'page' }) {
  const { t } = useApp();
  const params = useSearchParams();
  const qs = params.toString();
  return (
    <RouteSheet mode={mode} parentHref={`/privacidade${qs ? `?${qs}` : ''}`} size="md" title={t('lgpd.settings.title')} description={t('lgpd.settings.hint')}>
      <SettingsForm />
    </RouteSheet>
  );
}

interface LgpdDraft {
  dpoName: string;
  dpoEmail: string;
  dpoPhone: string;
  dpoNotes: string;
  privacyPolicyUrl: string;
  responseDays: number | null;
  exportTtlDays: number | null;
}
interface PassportDraft {
  patientLinksEnabled: boolean;
  maxDays: number | null;
  defaultDays: number | null;
}

const lgpdDraft = (s: LgpdSettings): LgpdDraft => ({
  dpoName: s.dpoName ?? '',
  dpoEmail: s.dpoEmail ?? '',
  dpoPhone: s.dpoPhone ?? '',
  dpoNotes: s.dpoNotes ?? '',
  privacyPolicyUrl: s.privacyPolicyUrl ?? '',
  responseDays: s.responseDays,
  exportTtlDays: s.exportTtlDays,
});
const passportDraft = (s: PassportSettings): PassportDraft => ({
  patientLinksEnabled: s.patientLinksEnabled,
  maxDays: Math.max(1, Math.round(s.maxLinkHours / 24)),
  defaultDays: Math.max(1, Math.round(s.defaultLinkHours / 24)),
});

type Errors = Partial<Record<keyof LgpdDraft | 'maxDays' | 'defaultDays' | 'form', string>>;

function SettingsForm() {
  const { t, can } = useApp();
  const { call } = useApi();
  const overlay = useOverlay();
  const canLgpd = can('lgpd.settings.manage');
  const canPassport = can('passport.settings.manage');
  const [lgpd, setLgpd] = useState<LgpdDraft | null>(null);
  const [passport, setPassport] = useState<PassportDraft | null>(null);
  const [failed, setFailed] = useState(false);
  const [errors, setErrors] = useState<Errors>({});
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let live = true;
    if (canLgpd) {
      call((api) => api.GET('/lgpd/settings')).then(
        (s) => live && setLgpd(lgpdDraft(s)),
        () => live && setFailed(true),
      );
    }
    if (canPassport) {
      call((api) => api.GET('/passport/settings')).then(
        (s) => live && setPassport(passportDraft(s)),
        () => live && setFailed(true),
      );
    }
    return () => {
      live = false;
    };
  }, [call, canLgpd, canPassport]);

  if (!canLgpd && !canPassport) return <EmptyState size="compact" title={t('common.notFoundTitle')} description={t('common.notFoundBody')} />;
  if (failed) return <EmptyState size="compact" title={t('lgpd.loadFailed')} />;
  if ((canLgpd && !lgpd) || (canPassport && !passport)) return <Skeleton height={320} />;

  const validate = (): Errors => {
    const next: Errors = {};
    if (lgpd) {
      if (lgpd.dpoName.trim() && lgpd.dpoName.trim().length < 2) next.dpoName = t('lgpd.settings.dpoNameHint');
      if (lgpd.privacyPolicyUrl.trim() && !/^https:\/\/\S+$/i.test(lgpd.privacyPolicyUrl.trim())) next.privacyPolicyUrl = t('lgpd.settings.policyUrlHint');
      if (!lgpd.responseDays || lgpd.responseDays < 1 || lgpd.responseDays > 15) next.responseDays = t('lgpd.settings.responseDaysHint');
      if (!lgpd.exportTtlDays || lgpd.exportTtlDays < 1 || lgpd.exportTtlDays > 30) next.exportTtlDays = t('lgpd.settings.exportTtlHint');
    }
    if (passport) {
      const problem = settingsProblem(passport.maxDays ?? 0, passport.defaultDays ?? 0);
      if (problem === 'max_range') next.maxDays = t('passport.settings.maxHint');
      else if (problem === 'default_range') next.defaultDays = t('passport.settings.defaultHint');
      else if (problem === 'above_max') next.defaultDays = t('passport.settings.invalid');
    }
    return next;
  };

  const save = async () => {
    const next = validate();
    setErrors(next);
    if (Object.keys(next).length) return;
    setBusy(true);
    try {
      if (lgpd) {
        await call((api) =>
          api.PUT('/lgpd/settings', {
            body: {
              dpoName: lgpd.dpoName.trim() || null,
              dpoEmail: lgpd.dpoEmail.trim() || null,
              dpoPhone: lgpd.dpoPhone.trim() || null,
              dpoNotes: lgpd.dpoNotes.trim() || null,
              privacyPolicyUrl: lgpd.privacyPolicyUrl.trim() || null,
              responseDays: lgpd.responseDays!,
              exportTtlDays: lgpd.exportTtlDays!,
            },
          }),
        );
      }
      if (passport) {
        await call((api) =>
          api.PUT('/passport/settings', {
            body: { patientLinksEnabled: passport.patientLinksEnabled, maxLinkHours: passport.maxDays! * 24, defaultLinkHours: passport.defaultDays! * 24 },
          }),
        );
      }
      overlay.closeAfterSave(t('common.saved'));
    } catch (e) {
      const fields = e instanceof ApiError ? e.fields : {};
      const mapped: Errors = {};
      if (fields.dpoEmail) mapped.dpoEmail = t('lgpd.settings.dpoEmailHint');
      if (fields.privacyPolicyUrl) mapped.privacyPolicyUrl = t('lgpd.settings.policyUrlHint');
      if (fields.dpoName) mapped.dpoName = t('lgpd.settings.dpoNameHint');
      if (fields.defaultLinkHours) mapped.defaultDays = t('passport.settings.invalid');
      setErrors(Object.keys(mapped).length ? mapped : { form: failure(t, e) ?? t('common.errorGeneric') });
    } finally {
      setBusy(false);
    }
  };

  const setL = (patch: Partial<LgpdDraft>) => setLgpd((d) => (d ? { ...d, ...patch } : d));
  const setP = (patch: Partial<PassportDraft>) => setPassport((d) => (d ? { ...d, ...patch } : d));

  return (
    <form
      className="lgpd-form"
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      {lgpd && (
        <section className="lgpd-form__section" aria-labelledby="lgpd-settings-dpo">
          <h3 id="lgpd-settings-dpo">{t('lgpd.settings.dpoTitle')}</h3>
          <Field label={t('lgpd.settings.dpoName')} error={errors.dpoName} optional>
            <TextInput value={lgpd.dpoName} maxLength={160} autoComplete="off" onChange={(e) => setL({ dpoName: e.target.value })} />
          </Field>
          <Field label={t('lgpd.settings.dpoEmail')} error={errors.dpoEmail} optional>
            <TextInput type="email" value={lgpd.dpoEmail} maxLength={254} autoComplete="off" onChange={(e) => setL({ dpoEmail: e.target.value })} />
          </Field>
          <Field label={t('lgpd.settings.dpoPhone')} error={errors.dpoPhone} optional>
            <TextInput type="tel" value={lgpd.dpoPhone} maxLength={40} autoComplete="off" onChange={(e) => setL({ dpoPhone: e.target.value })} />
          </Field>
          <Field label={t('lgpd.settings.dpoNotes')} error={errors.dpoNotes} optional>
            <Textarea value={lgpd.dpoNotes} maxLength={1000} rows={3} onChange={(e) => setL({ dpoNotes: e.target.value })} />
          </Field>
          <Field label={t('lgpd.settings.policyUrl')} hint={t('lgpd.settings.policyUrlHint')} error={errors.privacyPolicyUrl} optional>
            <TextInput type="url" inputMode="url" value={lgpd.privacyPolicyUrl} maxLength={500} placeholder="https://" onChange={(e) => setL({ privacyPolicyUrl: e.target.value })} />
          </Field>
          <Field label={t('lgpd.settings.responseDays')} hint={t('lgpd.settings.responseDaysHint')} error={errors.responseDays} required>
            <NumberInput value={lgpd.responseDays} min={1} max={15} onValueChange={(v) => setL({ responseDays: v })} />
          </Field>
          <Field label={t('lgpd.settings.exportTtlDays')} hint={t('lgpd.settings.exportTtlHint')} error={errors.exportTtlDays} required>
            <NumberInput value={lgpd.exportTtlDays} min={1} max={30} onValueChange={(v) => setL({ exportTtlDays: v })} />
          </Field>
        </section>
      )}

      {passport && (
        <section className="lgpd-form__section" aria-labelledby="lgpd-settings-passport">
          <h3 id="lgpd-settings-passport">{t('passport.settings.title')}</h3>
          <p className="muted small">{t('passport.settings.hint')}</p>
          <ToggleRow checked={passport.patientLinksEnabled} onCheckedChange={(v) => setP({ patientLinksEnabled: v })} label={t('passport.settings.patientLinks')} />
          <Field label={t('passport.settings.maxDays')} hint={t('passport.settings.maxHint')} error={errors.maxDays} required>
            <NumberInput value={passport.maxDays} min={1} max={90} onValueChange={(v) => setP({ maxDays: v })} />
          </Field>
          <Field label={t('passport.settings.defaultDays')} hint={t('passport.settings.defaultHint')} error={errors.defaultDays} required>
            <NumberInput value={passport.defaultDays} min={1} max={90} onValueChange={(v) => setP({ defaultDays: v })} />
          </Field>
        </section>
      )}

      {errors.form && (
        <p className="af-error-text" role="alert">
          {errors.form}
        </p>
      )}
      <div className="lgpd-inline">
        <Button variant="ghost" onClick={() => overlay.close()}>
          {t('common.cancel')}
        </Button>
        <Button type="submit" variant="primary" loading={busy}>
          {t('common.save')}
        </Button>
      </div>
    </form>
  );
}
