'use client';

import { ApiError } from '@af/sdk';
import { Button, Checkbox, Field, Icon, Select, Sheet, TextInput, useToast } from '@af/ui';
import { Copy, ShareNetwork } from '@af/ui/icons';
import { useMemo, useState } from 'react';
import { formatDayTime } from '@/lib/format';
import { DEFAULT_SECTIONS, SECTIONS, accessCodeValid, validityLabel, validityOptions, type CreatedLink, type PassportLink, type PassportSection, type PassportSettings } from '@/lib/passport';
import { errorText, usePatient, usePortal } from '@/lib/portal';

/**
 * "Compartilhar passaporte" (`?compartilhar=1`, law 11): the patient chooses what to show, for how
 * long (under the clinic's maximum), for whom and whether a code protects it, and authorises the
 * sharing (recorded as the passport_sharing consent). Then the link, a QR code and the phone's
 * share sheet; closing returns to the list, which already shows the new link.
 */
export function ShareSheet({ settings, onClose, onCreated }: { settings: PassportSettings; onClose: () => void; onCreated: (link: PassportLink) => void }) {
  const { t, locale, call } = usePortal();
  const patient = usePatient();
  const toast = useToast();
  const options = useMemo(() => validityOptions(settings.maxLinkHours, settings.defaultLinkHours), [settings]);
  const [sections, setSections] = useState<PassportSection[]>([...DEFAULT_SECTIONS]);
  const [hours, setHours] = useState(String(options.includes(settings.defaultLinkHours) ? settings.defaultLinkHours : options[options.length - 1]));
  const [recipient, setRecipient] = useState('');
  const [useCode, setUseCode] = useState(false);
  const [code, setCode] = useState('');
  const [consent, setConsent] = useState(false);
  const [errors, setErrors] = useState<{ sections?: string; code?: string; consent?: string; form?: string }>({});
  const [busy, setBusy] = useState(false);
  const [created, setCreated] = useState<CreatedLink | null>(null);
  const tz = patient.clinic.timeZone;

  const toggle = (s: PassportSection, on: boolean) => setSections((prev) => (on ? SECTIONS.filter((x) => x === s || prev.includes(x)) : prev.filter((x) => x !== s)));

  const submit = async () => {
    const next: typeof errors = {};
    if (sections.length === 0) next.sections = t('passport.new.atLeastOne');
    if (useCode && !accessCodeValid(code)) next.code = t('passport.new.codeInvalid');
    if (!consent) next.consent = t('passport.new.consentRequired');
    setErrors(next);
    if (Object.keys(next).length) return;
    setBusy(true);
    try {
      const result = await call((api, idem) =>
        api.POST('/portal/patients/{patientId}/passport/links', {
          params: { path: { patientId: patient.patientId } },
          headers: idem,
          body: { sections, hours: Number(hours), recipientLabel: recipient.trim() || null, accessCode: useCode ? code.trim() : null },
        }),
      );
      setCreated(result);
      onCreated(result.link);
      toast.success(t('passport.new.created'));
    } catch (error) {
      if (error instanceof ApiError && error.code === 'invalid_state') setErrors({ form: t('passport.new.disabled') });
      else if (error instanceof ApiError && error.code === 'conflict') setErrors({ form: t('passport.new.tooMany') });
      else if (error instanceof ApiError && error.code === 'validation_failed' && (error.details.fields as Record<string, unknown> | undefined)?.accessCode) setErrors({ code: t('passport.new.codeInvalid') });
      else setErrors({ form: errorText(t, error) });
    } finally {
      setBusy(false);
    }
  };

  const copy = async () => {
    if (!created) return;
    try {
      await navigator.clipboard.writeText(created.url);
      toast.success(t('passport.new.copied'));
    } catch {
      toast.error(t('errors.generic'));
    }
  };

  const share = async () => {
    if (!created) return;
    try {
      await navigator.share({ title: t('passport.title'), text: t('passport.new.shareText', { date: formatDayTime(created.link.expiresAt, locale, tz) }), url: created.url });
    } catch {
      // The patient closed the phone's share sheet: nothing to do.
    }
  };

  if (created) {
    const canShare = typeof navigator !== 'undefined' && typeof navigator.share === 'function';
    return (
      <Sheet
        open
        size="md"
        onOpenChange={(o) => !o && onClose()}
        title={t('passport.new.ready')}
        description={t('passport.new.readyHint', { date: formatDayTime(created.link.expiresAt, locale, tz) })}
        closeLabel={t('common.close')}
        footer={
          <Button variant="primary" fullWidth onClick={onClose}>
            {t('passport.new.done')}
          </Button>
        }
      >
        <div className="stack">
          <TextInput readOnly value={created.url} aria-label={t('passport.link.title')} onFocus={(e) => e.currentTarget.select()} />
          <div className="row">
            <Button variant="nacre" leadingIcon={<Icon icon={Copy} size={18} />} onClick={() => void copy()}>
              {t('passport.new.copy')}
            </Button>
            {canShare && (
              <Button variant="ghost" leadingIcon={<Icon icon={ShareNetwork} size={18} />} onClick={() => void share()}>
                {t('passport.new.send')}
              </Button>
            )}
          </div>
          {created.link.hasAccessCode && <p className="muted small">{t('passport.new.codeHint')}</p>}
          <p className="portal-eyebrow">{t('passport.new.qr')}</p>
          {/* eslint-disable-next-line @next/next/no-img-element -- QR code generated by the API for this link */}
          <img className="passport-qr" src={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(created.qrSvg)}`} alt={t('passport.new.qr')} width={220} height={220} />
        </div>
      </Sheet>
    );
  }

  return (
    <Sheet
      open
      size="md"
      onOpenChange={(o) => !o && onClose()}
      title={t('passport.new.title')}
      description={t('passport.new.description')}
      closeLabel={t('common.close')}
      footer={
        <div className="row row--end">
          <Button variant="ghost" onClick={onClose}>
            {t('common.cancel')}
          </Button>
          <Button variant="primary" loading={busy} onClick={() => void submit()}>
            {t('passport.new.create')}
          </Button>
        </div>
      }
    >
      <form
        className="stack"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <fieldset className="passport-fieldset">
          <legend className="portal-eyebrow">{t('passport.new.sections')}</legend>
          {SECTIONS.map((s) => (
            <Checkbox key={s} label={t(`passport.section.${s}`)} description={s === 'photos' ? t('passport.new.photosHint') : undefined} checked={sections.includes(s)} onCheckedChange={(on) => toggle(s, on)} />
          ))}
          {errors.sections && <p className="af-error-text">{errors.sections}</p>}
        </fieldset>
        <Field label={t('passport.new.validity')} hint={t('passport.new.validityHint')}>
          <Select value={hours} onValueChange={setHours} options={options.map((h) => ({ value: String(h), label: validityLabel(t, h, settings.defaultLinkHours) }))} />
        </Field>
        <Field label={t('passport.new.recipient')} hint={t('passport.new.recipientHint')}>
          <TextInput value={recipient} maxLength={120} onChange={(e) => setRecipient(e.target.value)} autoComplete="off" />
        </Field>
        <Checkbox label={t('passport.new.useCode')} checked={useCode} onCheckedChange={setUseCode} />
        {useCode && (
          <Field label={t('passport.new.code')} hint={t('passport.new.codeHint')} error={errors.code}>
            <TextInput value={code} maxLength={40} onChange={(e) => setCode(e.target.value)} autoComplete="off" autoCapitalize="characters" spellCheck={false} />
          </Field>
        )}
        <Checkbox label={t('passport.new.consent')} checked={consent} onCheckedChange={setConsent} />
        {errors.consent && <p className="af-error-text">{errors.consent}</p>}
        {errors.form && (
          <p className="af-error-text" role="alert">
            {errors.form}
          </p>
        )}
      </form>
    </Sheet>
  );
}
