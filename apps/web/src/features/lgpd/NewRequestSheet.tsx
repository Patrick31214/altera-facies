'use client';

import { ApiError } from '@af/sdk';
import { Button, Field, RadioCardGroup, Select, Textarea, TextInput } from '@af/ui';
import { useState } from 'react';
import { RouteSheet, useOverlay } from '@/components/overlay/RouteOverlay';
import { useApi } from '@/lib/api/client';
import { useApp } from '@/lib/app-context';
import { failure } from '../patients/errors';
import { KINDS, SECTIONS, type RequestKind, type RequestSection } from './lib';
import './lgpd.css';

/**
 * "Registrar pedido de privacidade" over the patient record (`/pacientes/<id>/privacidade/novo`):
 * a request the patient made at the desk, by e-mail or by phone, registered with how it arrived.
 * It enters the same queue (and the same deadline) as a portal request, and the patient follows it
 * in the portal. A data copy is prepared by the system at once.
 */
export function NewRequestSheet({ mode, patientId }: { mode: 'intercepted' | 'page'; patientId: string }) {
  const { t } = useApp();
  return (
    <RouteSheet mode={mode} parentHref={`/pacientes/${patientId}`} size="md" title={t('lgpd.new.title')} description={t('lgpd.new.hint')}>
      <NewRequestForm patientId={patientId} />
    </RouteSheet>
  );
}

type Errors = { section?: string; details?: string; reason?: string; form?: string };

function NewRequestForm({ patientId }: { patientId: string }) {
  const { t } = useApp();
  const { call } = useApi();
  const overlay = useOverlay();
  const [kind, setKind] = useState<RequestKind>('export');
  const [section, setSection] = useState<RequestSection | ''>('');
  const [details, setDetails] = useState('');
  const [reason, setReason] = useState('');
  const [errors, setErrors] = useState<Errors>({});
  const [busy, setBusy] = useState(false);

  const submit = async () => {
    const next: Errors = {};
    if (kind === 'correction' && !section) next.section = t('lgpd.new.sectionRequired');
    if (kind === 'correction' && details.trim().length < 5) next.details = t('lgpd.new.detailsRequired');
    if (reason.trim().length < 3) next.reason = t('lgpd.new.reasonRequired');
    setErrors(next);
    if (Object.keys(next).length) return;
    setBusy(true);
    try {
      await call((api) =>
        api.POST('/patients/{patientId}/lgpd/requests', {
          params: { path: { patientId } },
          body: {
            kind,
            ...(kind === 'correction' && section ? { section } : {}),
            ...(details.trim() ? { details: details.trim() } : {}),
            reason: reason.trim(),
          },
        }),
      );
      overlay.closeAfterSave(t('lgpd.new.created'));
    } catch (e) {
      if (e instanceof ApiError && e.code === 'conflict') setErrors({ form: t('lgpd.new.tooMany') });
      else if (e instanceof ApiError && e.fields.section) setErrors({ section: t('lgpd.new.sectionRequired') });
      else if (e instanceof ApiError && e.fields.details) setErrors({ details: t('lgpd.new.detailsRequired') });
      else if (e instanceof ApiError && e.fields.reason) setErrors({ reason: t('lgpd.new.reasonRequired') });
      else setErrors({ form: failure(t, e) ?? t('common.errorGeneric') });
    } finally {
      setBusy(false);
    }
  };

  return (
    <form
      className="lgpd-form"
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <Field label={t('lgpd.new.kind')} required>
        <RadioCardGroup
          value={kind}
          onValueChange={(v) => {
            setKind(v);
            if (v !== 'correction') setSection('');
          }}
          options={KINDS.map((k) => ({ value: k, title: t(`lgpd.kind.${k}`), description: t(`lgpd.new.kindHint.${k}`) }))}
        />
      </Field>
      {kind === 'correction' && (
        <Field label={t('lgpd.new.section')} error={errors.section} required>
          <Select value={section} placeholder={t('lgpd.new.sectionPlaceholder')} onValueChange={(v) => setSection(v)} options={SECTIONS.map((s) => ({ value: s, label: t(`lgpd.section.${s}`) }))} />
        </Field>
      )}
      <Field label={t('lgpd.new.details')} error={errors.details} required={kind === 'correction'} optional={kind !== 'correction'}>
        <Textarea value={details} maxLength={4000} rows={4} onChange={(e) => setDetails(e.target.value)} />
      </Field>
      <Field label={t('lgpd.new.reason')} hint={t('lgpd.new.reasonHint')} error={errors.reason} required>
        <TextInput value={reason} maxLength={500} onChange={(e) => setReason(e.target.value)} />
      </Field>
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
          {t('lgpd.new.submit')}
        </Button>
      </div>
    </form>
  );
}
