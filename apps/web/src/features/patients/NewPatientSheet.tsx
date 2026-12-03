'use client';

import { ApiError } from '@af/sdk';
import { Button, Checkbox, Field, Select, TextInput, useToast } from '@af/ui';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useEffect, useState, type FormEvent } from 'react';
import { RouteSheet, useOverlay } from '@/components/overlay/RouteOverlay';
import { useApi } from '@/lib/api/client';
import { useApp } from '@/lib/app-context';
import { fieldMessage } from './errors';
import { patientHref } from './types';

type DocType = { id: string; abbreviation: string; taxId: boolean };
const SEXES = ['female', 'male', 'intersex', 'unknown'] as const;

/**
 * New patient (sheet over the list, `/pacientes/novo`): the minimum to open a record — name,
 * birth date, phone or e-mail and one document — checked against the country's rules on the
 * server. A document already registered points to the existing record instead of duplicating it.
 */
export function NewPatientSheet({ mode }: { mode: 'intercepted' | 'page' }) {
  const { t } = useApp();
  const params = useSearchParams();
  return (
    <RouteSheet
      mode={mode}
      parentHref={`/pacientes${params.toString() ? `?${params.toString()}` : ''}`}
      size="md"
      title={t('patients.new.title')}
      description={t('patients.new.description')}
    >
      <NewPatientForm />
    </RouteSheet>
  );
}

function NewPatientForm() {
  const { t } = useApp();
  const { call } = useApi();
  const overlay = useOverlay();
  const router = useRouter();
  const toast = useToast();
  const [docTypes, setDocTypes] = useState<{ country: string; items: DocType[] } | null>(null);
  const [form, setForm] = useState({
    fullName: '',
    socialName: '',
    birthDate: '',
    sex: '' as '' | (typeof SEXES)[number],
    phone: '',
    whatsapp: true,
    email: '',
    documentType: '',
    document: '',
  });
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const set = <K extends keyof typeof form>(k: K, v: (typeof form)[K]) => setForm((f) => ({ ...f, [k]: v }));

  useEffect(() => {
    call((api) => api.GET('/patient-document-types')).then(
      (r) => {
        setDocTypes(r);
        setForm((f) => ({ ...f, documentType: f.documentType || r.items[0]?.id || '' }));
      },
      () => setDocTypes({ country: 'BR', items: [] }),
    );
  }, [call]);

  const duplicate =
    error instanceof ApiError && error.code === 'already_exists' && typeof error.details?.patientId === 'string'
      ? (error.details.patientId)
      : null;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const created = await call((api) =>
        api.POST('/patients', {
          body: {
            fullName: form.fullName.trim(),
            ...(form.socialName.trim() ? { socialName: form.socialName.trim() } : {}),
            ...(form.birthDate ? { birthDate: form.birthDate } : {}),
            ...(form.sex ? { sex: form.sex } : {}),
            contacts: [
              ...(form.phone.trim() ? [{ kind: 'phone' as const, value: form.phone.trim(), isPrimary: true, whatsapp: form.whatsapp }] : []),
              ...(form.email.trim() ? [{ kind: 'email' as const, value: form.email.trim(), isPrimary: true, whatsapp: false }] : []),
            ],
            documents:
              form.document.trim() && form.documentType && docTypes
                ? [{ country: docTypes.country, type: form.documentType, value: form.document.trim() }]
                : [],
          },
        }),
      );
      toast.success(t('patients.new.created'));
      // The new record replaces the form in the history: "back" returns to the list (law 13).
      router.replace(patientHref(created.id));
    } catch (err) {
      setError(err);
      if (!(err instanceof ApiError) || (err.code !== 'validation_failed' && err.code !== 'already_exists')) {
        toast.error(err instanceof ApiError ? err.message : undefined);
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <form className="patients-form" onSubmit={(e) => void submit(e)} noValidate>
      <Field label={t('patients.field.fullName')} required error={fieldMessage(t, error, 'fullName')}>
        <TextInput autoComplete="off" value={form.fullName} onChange={(e) => set('fullName', e.target.value)} maxLength={160} />
      </Field>
      <Field label={t('patients.field.socialName')} optional hint={t('patients.field.socialNameHint')}>
        <TextInput autoComplete="off" value={form.socialName} onChange={(e) => set('socialName', e.target.value)} maxLength={160} />
      </Field>
      <div className="patients-form__row">
        <Field label={t('patients.field.birthDate')} optional error={fieldMessage(t, error, 'birthDate')}>
          <TextInput type="date" value={form.birthDate} max={new Date().toISOString().slice(0, 10)} onChange={(e) => set('birthDate', e.target.value)} />
        </Field>
        <Field label={t('patients.field.sex')} optional>
          <Select
            value={form.sex}
            placeholder={t('patients.field.choose')}
            onValueChange={(v) => set('sex', v)}
            options={SEXES.map((s) => ({ value: s, label: t(`patients.sex.${s}`) }))}
          />
        </Field>
      </div>
      <Field label={t('patients.field.phone')} optional error={fieldMessage(t, error, 'contacts.phone')}>
        <TextInput type="tel" inputMode="tel" autoComplete="off" value={form.phone} onChange={(e) => set('phone', e.target.value)} maxLength={40} />
      </Field>
      <Checkbox checked={form.whatsapp} onCheckedChange={(v) => set('whatsapp', v)} label={t('patients.field.whatsapp')} />
      <Field label={t('patients.field.email')} optional error={fieldMessage(t, error, 'contacts.email')}>
        <TextInput type="email" inputMode="email" autoComplete="off" value={form.email} onChange={(e) => set('email', e.target.value)} maxLength={254} />
      </Field>
      {docTypes && docTypes.items.length > 0 && (
        <div className="patients-form__row">
          <Field label={t('patients.field.documentType')}>
            <Select
              value={form.documentType}
              onValueChange={(v) => set('documentType', v)}
              options={docTypes.items.map((d) => ({ value: d.id, label: d.abbreviation }))}
            />
          </Field>
          <Field
            label={t('patients.field.document')}
            optional
            error={fieldMessage(t, error, `documents.${form.documentType}`) ?? (duplicate ? t('patients.new.duplicate') : undefined)}
          >
            <TextInput autoComplete="off" value={form.document} onChange={(e) => set('document', e.target.value)} maxLength={40} />
          </Field>
        </div>
      )}
      {duplicate && (
        <p className="patients-note">
          <Link href={patientHref(duplicate)} replace>
            {t('patients.new.openExisting')}
          </Link>
        </p>
      )}
      <div className="patients-form__actions">
        <Button type="button" variant="ghost" onClick={() => overlay.close()}>
          {t('common.cancel')}
        </Button>
        <Button type="submit" loading={busy} disabled={form.fullName.trim().length < 2}>
          {t('patients.new.submit')}
        </Button>
      </div>
    </form>
  );
}
