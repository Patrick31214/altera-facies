'use client';

import { ApiError } from '@af/sdk';
import { Button, Checkbox, Field, Select, Skeleton, Textarea, TextInput, useToast } from '@af/ui';
import { useSearchParams } from 'next/navigation';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { RouteSheet, useOverlay } from '@/components/overlay/RouteOverlay';
import { useApi } from '@/lib/api/client';
import { useApp } from '@/lib/app-context';
import { ReasonModal } from '../founder/ReasonModal';
import { failure, fieldMessage } from './errors';
import type { Patient } from './types';

const SEXES = ['female', 'male', 'intersex', 'unknown'] as const;
const STATUSES = ['active', 'inactive', 'deceased'] as const;
const LOCALES = ['pt-BR', 'en', 'es'] as const;

/**
 * Correct a patient's details (sheet over the record, `/pacientes/<id>/editar`): LGPD's right to
 * correction. Only changed fields are sent; the audit keeps which fields changed, never the values.
 * Contacts are added and removed here too (a removal asks for the reason).
 */
export function EditPatientSheet({ mode, patientId }: { mode: 'intercepted' | 'page'; patientId: string }) {
  const { t } = useApp();
  const params = useSearchParams();
  return (
    <RouteSheet
      mode={mode}
      parentHref={`/pacientes/${patientId}${params.toString() ? `?${params.toString()}` : ''}`}
      size="md"
      title={t('patients.edit.title')}
      description={t('patients.edit.description')}
    >
      <EditForm patientId={patientId} />
    </RouteSheet>
  );
}

type Form = {
  fullName: string;
  socialName: string;
  birthDate: string;
  sex: string;
  gender: string;
  occupation: string;
  notes: string;
  status: (typeof STATUSES)[number];
  preferredLocale: (typeof LOCALES)[number];
};

const formOf = (p: Patient): Form => ({
  fullName: p.fullName,
  socialName: p.socialName ?? '',
  birthDate: p.birthDate ?? '',
  sex: p.sex ?? '',
  gender: p.gender ?? '',
  occupation: p.occupation ?? '',
  notes: p.notes ?? '',
  status: p.status,
  preferredLocale: p.preferredLocale,
});

function EditForm({ patientId }: { patientId: string }) {
  const { t, can } = useApp();
  const { call } = useApi();
  const overlay = useOverlay();
  const toast = useToast();
  const [patient, setPatient] = useState<Patient | null>(null);
  const [form, setForm] = useState<Form | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const [contact, setContact] = useState({ kind: 'phone' as 'phone' | 'email', value: '', whatsapp: true, isPrimary: false });
  const [contactError, setContactError] = useState<unknown>(null);
  const [removing, setRemoving] = useState<string | null>(null);

  const load = useCallback(
    () =>
      call((api) => api.GET('/patients/{patientId}', { params: { path: { patientId } } })).then((p) => {
        setPatient(p);
        setForm((f) => f ?? formOf(p));
      }),
    [call, patientId],
  );
  useEffect(() => void load().catch(() => overlay.close()), [load, overlay]);

  if (!patient || !form) return <Skeleton height={360} />;
  const set = <K extends keyof Form>(k: K, v: Form[K]) => setForm({ ...form, [k]: v });

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const before = formOf(patient);
    const body: Record<string, unknown> = {};
    const text = (k: keyof Form) => (form[k]).trim() || null;
    if (form.fullName.trim() !== before.fullName) body.fullName = form.fullName.trim();
    for (const k of ['socialName', 'gender', 'occupation', 'notes'] as const) if (text(k) !== (before[k] || null)) body[k] = text(k);
    if (form.birthDate !== before.birthDate) body.birthDate = form.birthDate || null;
    if (form.sex !== before.sex) body.sex = form.sex || null;
    if (form.status !== before.status) body.status = form.status;
    if (form.preferredLocale !== before.preferredLocale) body.preferredLocale = form.preferredLocale;
    if (Object.keys(body).length === 0) return overlay.close();
    setBusy(true);
    setError(null);
    try {
      await call((api) => api.PATCH('/patients/{patientId}', { params: { path: { patientId } }, body }));
      overlay.closeAfterSave();
    } catch (err) {
      setError(err);
      if (!(err instanceof ApiError && err.code === 'validation_failed')) toast.error(failure(t, err));
    } finally {
      setBusy(false);
    }
  };

  const addContact = async () => {
    setContactError(null);
    try {
      await call((api) =>
        api.POST('/patients/{patientId}/contacts', {
          params: { path: { patientId } },
          body: { kind: contact.kind, value: contact.value.trim(), isPrimary: contact.isPrimary, whatsapp: contact.kind === 'phone' && contact.whatsapp },
        }),
      );
      setContact({ ...contact, value: '' });
      toast.success(t('patients.contact.added'));
      await load();
    } catch (err) {
      setContactError(err);
    }
  };

  return (
    <form className="patients-form" onSubmit={(e) => void submit(e)} noValidate>
      <Field label={t('patients.field.fullName')} required error={fieldMessage(t, error, 'fullName')}>
        <TextInput value={form.fullName} onChange={(e) => set('fullName', e.target.value)} maxLength={160} autoComplete="off" />
      </Field>
      <Field label={t('patients.field.socialName')} optional hint={t('patients.field.socialNameHint')}>
        <TextInput value={form.socialName} onChange={(e) => set('socialName', e.target.value)} maxLength={160} autoComplete="off" />
      </Field>
      <div className="patients-form__row">
        <Field label={t('patients.field.birthDate')} optional error={fieldMessage(t, error, 'birthDate')}>
          <TextInput type="date" value={form.birthDate} max={new Date().toISOString().slice(0, 10)} onChange={(e) => set('birthDate', e.target.value)} />
        </Field>
        <Field label={t('patients.field.sex')} optional>
          <Select value={form.sex} placeholder={t('patients.field.choose')} onValueChange={(v) => set('sex', v)} options={SEXES.map((s) => ({ value: s, label: t(`patients.sex.${s}`) }))} />
        </Field>
      </div>
      <div className="patients-form__row">
        <Field label={t('patients.field.gender')} optional>
          <TextInput value={form.gender} onChange={(e) => set('gender', e.target.value)} maxLength={60} autoComplete="off" />
        </Field>
        <Field label={t('patients.field.occupation')} optional>
          <TextInput value={form.occupation} onChange={(e) => set('occupation', e.target.value)} maxLength={120} autoComplete="off" />
        </Field>
      </div>
      <div className="patients-form__row">
        <Field label={t('patients.field.status')}>
          <Select value={form.status} onValueChange={(v) => set('status', v)} options={STATUSES.map((s) => ({ value: s, label: t(`patients.status.${s}`) }))} />
        </Field>
        <Field label={t('patients.field.locale')} hint={t('patients.field.localeHint')}>
          <Select value={form.preferredLocale} onValueChange={(v) => set('preferredLocale', v)} options={LOCALES.map((l) => ({ value: l, label: t(`patients.locale.${l}`) }))} />
        </Field>
      </div>
      <Field label={t('patients.field.notes')} optional hint={t('patients.field.notesHint')}>
        <Textarea value={form.notes} onChange={(e) => set('notes', e.target.value)} maxLength={4000} />
      </Field>

      <fieldset className="patients-fieldset">
        <legend>{t('patients.summary.contacts')}</legend>
        <ul className="patient-list">
          {patient.contacts.map((c) => (
            <li key={c.id} className="patient-list__row">
              <span>{c.display ?? c.hint}</span>
              <span className="muted small">
                {[t(`patients.contact.${c.kind}`), c.whatsapp ? 'WhatsApp' : null, c.isPrimary ? t('patients.contact.primary') : null].filter(Boolean).join(' · ')}
              </span>
              {can('patients.patient.update') && (
                <Button type="button" size="sm" variant="ghost" onClick={() => setRemoving(c.id)}>
                  {t('patients.contact.remove')}
                </Button>
              )}
            </li>
          ))}
        </ul>
        <div className="patients-form__row">
          <Field label={t('patients.contact.kind')}>
            <Select value={contact.kind} onValueChange={(v) => setContact({ ...contact, kind: v })} options={(['phone', 'email'] as const).map((k) => ({ value: k, label: t(`patients.contact.${k}`) }))} />
          </Field>
          <Field label={t('patients.contact.value')} error={fieldMessage(t, contactError, `contacts.${contact.kind}`) ?? (contactError instanceof ApiError && contactError.code !== 'validation_failed' ? failure(t, contactError) : undefined)}>
            <TextInput type={contact.kind === 'email' ? 'email' : 'tel'} value={contact.value} onChange={(e) => setContact({ ...contact, value: e.target.value })} autoComplete="off" />
          </Field>
        </div>
        {contact.kind === 'phone' && <Checkbox checked={contact.whatsapp} onCheckedChange={(v) => setContact({ ...contact, whatsapp: v })} label={t('patients.field.whatsapp')} />}
        <Checkbox checked={contact.isPrimary} onCheckedChange={(v) => setContact({ ...contact, isPrimary: v })} label={t('patients.contact.makePrimary')} />
        <Button type="button" size="sm" variant="ghost" disabled={contact.value.trim().length < 3} onClick={() => void addContact()}>
          {t('patients.contact.add')}
        </Button>
      </fieldset>

      <div className="patients-form__actions">
        <Button type="button" variant="ghost" onClick={() => overlay.close()}>
          {t('common.cancel')}
        </Button>
        <Button type="submit" loading={busy} disabled={form.fullName.trim().length < 2}>
          {t('common.save')}
        </Button>
      </div>
      <ReasonModal
        open={removing !== null}
        onOpenChange={(o) => !o && setRemoving(null)}
        title={t('patients.contact.removeTitle')}
        confirmLabel={t('patients.contact.remove')}
        danger
        onConfirm={async (reason) => {
          const contactId = removing!;
          await call((api) => api.POST('/patients/{patientId}/contacts/{contactId}/remove', { params: { path: { patientId, contactId } }, body: { reason } }));
          setRemoving(null);
          toast.success(t('patients.contact.removed'));
          await load();
        }}
      />
    </form>
  );
}
