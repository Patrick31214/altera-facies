'use client';

import { Field, Select, TextInput } from '@af/ui';
import { useId, useState } from 'react';
import { ErrorText, fieldErrors } from '@/components/ErrorText';
import { RouteSheet, useOverlay } from '@/components/overlay/RouteOverlay';
import { LOCALES, type Locale } from '@/i18n/types';
import { useApi } from '@/lib/api/client';
import { useT } from '@/lib/app-context';
import { OverlayFooter } from './OverlayFooter';
import type { TimeZoneGroup } from './timezones';

export interface ProfileData {
  readonly displayName: string;
  readonly email: string;
  readonly locale: Locale;
  readonly timeZone: string;
}

/** "Editar perfil" (/conta/perfil): name, language and time zone. The e-mail is read-only. */
export function ProfileOverlay({
  mode,
  profile,
  timeZones,
}: {
  mode: 'intercepted' | 'page';
  profile: ProfileData;
  timeZones: readonly TimeZoneGroup[];
}) {
  const t = useT();
  const formId = useId();
  const [busy, setBusy] = useState(false);
  return (
    <RouteSheet
      mode={mode}
      parentHref="/conta"
      eyebrow={t('account.title')}
      title={t('account.profile.editTitle')}
      description={t('account.profile.editDescription')}
      footer={<OverlayFooter formId={formId} busy={busy} />}
    >
      <ProfileForm formId={formId} profile={profile} timeZones={timeZones} onBusy={setBusy} />
    </RouteSheet>
  );
}

function ProfileForm({
  formId,
  profile,
  timeZones,
  onBusy,
}: {
  formId: string;
  profile: ProfileData;
  timeZones: readonly TimeZoneGroup[];
  onBusy: (busy: boolean) => void;
}) {
  const t = useT();
  const { call } = useApi();
  const overlay = useOverlay();
  const [name, setName] = useState(profile.displayName);
  const [locale, setLocale] = useState<Locale>(profile.locale);
  const [timeZone, setTimeZone] = useState(profile.timeZone);
  const [error, setError] = useState<unknown>(null);
  const known = timeZones.some((g) => g.options.some((o) => o.value === profile.timeZone));
  const groups = known
    ? timeZones
    : [
        { label: t('account.tz.current'), options: [{ value: profile.timeZone, label: profile.timeZone }] },
        ...timeZones,
      ];

  const submit = async () => {
    const body: { displayName?: string; locale?: Locale; timeZone?: string } = {};
    if (name.trim() !== profile.displayName) body.displayName = name.trim();
    if (locale !== profile.locale) body.locale = locale;
    if (timeZone !== profile.timeZone) body.timeZone = timeZone;
    onBusy(true);
    setError(null);
    try {
      if (Object.keys(body).length) await call((api) => api.PATCH('/account/profile', { body }));
      overlay.closeAfterSave();
    } catch (e) {
      setError(e);
      onBusy(false);
    }
  };

  const fields = fieldErrors(error);
  return (
    <form
      id={formId}
      className="stack stack--lg"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <Field
        label={t('account.profile.name')}
        hint={t('account.profile.nameHint')}
        error={fields.displayName}
      >
        <TextInput
          value={name}
          onChange={(e) => setName(e.target.value)}
          autoComplete="name"
          minLength={2}
          maxLength={120}
          required
        />
      </Field>
      <Field label={t('account.profile.email')} hint={t('account.profile.emailHint')}>
        <TextInput value={profile.email} readOnly type="email" />
      </Field>
      <Field
        label={t('account.profile.language')}
        hint={t('account.profile.languageHint')}
        error={fields.locale}
      >
        <Select<Locale>
          value={locale}
          onValueChange={setLocale}
          options={LOCALES.map((l) => ({ value: l, label: t(`account.lang.${l}`) }))}
        />
      </Field>
      <Field
        label={t('account.profile.timeZone')}
        hint={t('account.profile.timeZoneHint')}
        error={fields.timeZone}
      >
        <Select value={timeZone} onValueChange={setTimeZone} groups={groups} />
      </Field>
      <ErrorText error={error} />
    </form>
  );
}
