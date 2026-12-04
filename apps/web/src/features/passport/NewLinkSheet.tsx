'use client';

import { ApiError } from '@af/sdk';
import { Button, Checkbox, EmptyState, Field, Select, Skeleton, TextInput, Textarea, useToast } from '@af/ui';
import { useEffect, useMemo, useState } from 'react';
import { RouteSheet, useOverlay } from '@/components/overlay/RouteOverlay';
import { useApi } from '@/lib/api/client';
import { useApp } from '@/lib/app-context';
import { useFmt } from '../founder/shared';
import { failure } from '../patients/errors';
import {
  DEFAULT_SECTIONS,
  SECTIONS,
  SHARING_CONSENT_VERSION,
  accessCodeValid,
  validityLabel,
  validityOptions,
  type CreatedLink,
  type PassportData,
  type PassportSection,
} from './lib';
import './passport.css';

/**
 * "Criar link do Passport" over the patient record (`/pacientes/<id>/passaporte/novo`): staff
 * share on the patient's behalf only with the patient's sharing consent on file (recorded here
 * when the patient agrees at the clinic and the person may record consents) and with a reason;
 * the patient sees the link and every opening in the portal.
 */
export function NewLinkSheet({ mode, patientId }: { mode: 'intercepted' | 'page'; patientId: string }) {
  const { t } = useApp();
  return (
    <RouteSheet mode={mode} parentHref={`/pacientes/${patientId}?aba=passaporte`} size="md" title={t('passport.new.title')} description={t('passport.new.hint')}>
      <NewLinkForm patientId={patientId} />
    </RouteSheet>
  );
}

function NewLinkForm({ patientId }: { patientId: string }) {
  const { t, can } = useApp();
  const { call } = useApi();
  const fmt = useFmt();
  const toast = useToast();
  const overlay = useOverlay();
  const [data, setData] = useState<PassportData | null>(null);
  const [failed, setFailed] = useState(false);
  const [sections, setSections] = useState<PassportSection[]>([...DEFAULT_SECTIONS]);
  const [hours, setHours] = useState('');
  const [recipient, setRecipient] = useState('');
  const [useCode, setUseCode] = useState(false);
  const [code, setCode] = useState('');
  const [reason, setReason] = useState('');
  const [errors, setErrors] = useState<{ sections?: string; code?: string; reason?: string; form?: string }>({});
  const [busy, setBusy] = useState<'consent' | 'create' | null>(null);
  const [created, setCreated] = useState<CreatedLink | null>(null);

  useEffect(() => {
    let live = true;
    call((api) => api.GET('/patients/{patientId}/passport', { params: { path: { patientId } } })).then(
      (d) => {
        if (!live) return;
        setData(d);
        setHours(String(d.settings.defaultLinkHours));
      },
      () => live && setFailed(true),
    );
    return () => {
      live = false;
    };
  }, [call, patientId]);

  const options = useMemo(() => (data ? validityOptions(data.settings.maxLinkHours, data.settings.defaultLinkHours) : []), [data]);

  if (failed) return <EmptyState size="compact" title={t('passport.loadFailed')} />;
  if (!data) return <Skeleton height={240} />;

  const recordConsent = async () => {
    setBusy('consent');
    try {
      await call((api) => api.POST('/patients/{patientId}/consents', { params: { path: { patientId } }, body: { purpose: 'passport_sharing', textVersion: SHARING_CONSENT_VERSION, method: 'attested' } }));
      setData({ ...data, sharingConsent: true });
      toast.success(t('passport.consent.recorded'));
    } catch (e) {
      setErrors({ form: failure(t, e) ?? t('common.errorGeneric') });
    } finally {
      setBusy(null);
    }
  };

  const submit = async () => {
    const next: typeof errors = {};
    if (sections.length === 0) next.sections = t('passport.new.atLeastOne');
    if (useCode && !accessCodeValid(code)) next.code = t('passport.new.codeInvalid');
    if (reason.trim().length < 5) next.reason = t('passport.new.reasonRequired');
    setErrors(next);
    if (Object.keys(next).length) return;
    setBusy('create');
    try {
      const out = await call((api) =>
        api.POST('/patients/{patientId}/passport/links', {
          params: { path: { patientId } },
          body: { sections, hours: Number(hours), recipientLabel: recipient.trim() || null, accessCode: useCode ? code.trim() : null, reason: reason.trim() },
        }),
      );
      setCreated(out);
      toast.success(t('passport.new.created'));
    } catch (e) {
      if (e instanceof ApiError && e.code === 'conflict') setErrors({ form: t('passport.new.tooMany') });
      else if (e instanceof ApiError && e.code === 'validation_failed' && e.fields.accessCode) setErrors({ code: t('passport.new.codeInvalid') });
      else setErrors({ form: failure(t, e) ?? t('common.errorGeneric') });
    } finally {
      setBusy(null);
    }
  };

  if (created) {
    return (
      <div className="passport-stack">
        <p className="small">{t('passport.new.ready')}</p>
        <TextInput readOnly value={created.url} aria-label={t('passport.new.copy')} onFocus={(e) => e.currentTarget.select()} />
        <p className="muted small">{t('passport.link.expires', { date: fmt.dateTime(created.link.expiresAt) })}</p>
        <div className="patient-actions-row">
          <Button
            variant="nacre"
            onClick={() =>
              void navigator.clipboard.writeText(created.url).then(
                () => toast.success(t('passport.new.copied')),
                () => toast.error(t('common.errorGeneric')),
              )
            }
          >
            {t('passport.new.copy')}
          </Button>
          <Button variant="primary" onClick={() => overlay.closeAfterSave(t('passport.new.created'))}>
            {t('passport.new.done')}
          </Button>
        </div>
        {/* eslint-disable-next-line @next/next/no-img-element -- QR code generated by the API for this link */}
        <img className="passport-qr" src={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(created.qrSvg)}`} alt={t('passport.new.qr')} width={200} height={200} />
      </div>
    );
  }

  if (!data.sharingConsent) {
    const allowed = can('patients.consent.record');
    return (
      <section className="passport-consent" aria-labelledby="passport-consent-title">
        <h3 id="passport-consent-title">{t('passport.consent.title')}</h3>
        <p className="small">{t('passport.consent.body')}</p>
        {allowed ? (
          <Button variant="primary" loading={busy === 'consent'} onClick={() => void recordConsent()}>
            {t('passport.consent.record')}
          </Button>
        ) : (
          <p className="af-error-text">{t('passport.consent.noPermission')}</p>
        )}
        {errors.form && (
          <p className="af-error-text" role="alert">
            {errors.form}
          </p>
        )}
      </section>
    );
  }

  const maxLabel = validityLabel(t, data.settings.maxLinkHours);
  return (
    <form
      className="passport-stack"
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <fieldset className="passport-sections">
        <legend className="small">{t('passport.new.sections')}</legend>
        {SECTIONS.map((s) => (
          <Checkbox
            key={s}
            label={t(`passport.section.${s}`)}
            checked={sections.includes(s)}
            onCheckedChange={(on) => setSections((prev) => (on ? SECTIONS.filter((x) => x === s || prev.includes(x)) : prev.filter((x) => x !== s)))}
          />
        ))}
        {errors.sections && <p className="af-error-text">{errors.sections}</p>}
      </fieldset>
      <Field label={t('passport.new.validity')} hint={t('passport.new.validityHint', { max: maxLabel })}>
        <Select value={hours} onValueChange={setHours} options={options.map((h) => ({ value: String(h), label: validityLabel(t, h, data.settings.defaultLinkHours) }))} />
      </Field>
      <Field label={t('passport.new.recipient')} hint={t('passport.new.recipientHint')}>
        <TextInput value={recipient} maxLength={120} onChange={(e) => setRecipient(e.target.value)} autoComplete="off" />
      </Field>
      <Checkbox label={t('passport.new.useCode')} checked={useCode} onCheckedChange={setUseCode} />
      {useCode && (
        <Field label={t('passport.new.code')} hint={t('passport.new.codeHint')} error={errors.code}>
          <TextInput value={code} maxLength={40} onChange={(e) => setCode(e.target.value)} autoComplete="off" spellCheck={false} />
        </Field>
      )}
      <Field label={t('passport.new.reason')} hint={t('passport.new.reasonHint')} error={errors.reason} required>
        <Textarea value={reason} maxLength={500} rows={2} onChange={(e) => setReason(e.target.value)} />
      </Field>
      {errors.form && (
        <p className="af-error-text" role="alert">
          {errors.form}
        </p>
      )}
      <div className="patient-actions-row">
        <Button variant="ghost" onClick={() => overlay.close()}>
          {t('common.cancel')}
        </Button>
        <Button type="submit" variant="primary" loading={busy === 'create'}>
          {t('passport.new.create')}
        </Button>
      </div>
    </form>
  );
}
