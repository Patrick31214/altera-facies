'use client';

import { Button, Checkbox, EmptyState, Field, Select, Textarea, TextInput } from '@af/ui';
import type { paths } from '@af/sdk';
import { ApiError } from '@af/sdk';
import { useEffect, useState } from 'react';
import { RouteSheet, useOverlay } from '@/components/overlay/RouteOverlay';
import { useApi } from '@/lib/api/client';
import { useApp } from '@/lib/app-context';
import type { MessageKey } from '@/i18n';
import './emergency.css';

type Contact = paths['/emergency/contacts']['get']['responses']['200']['content']['application/json']['items'][number];
type Kind = Contact['kind'];
const KINDS: Kind[] = ['emergency_service', 'hospital', 'specialist', 'other'];
const PARENT = '/emergencia/gestao?tab=contatos';

export interface ContactPrefill {
  readonly name?: string;
  readonly phone?: string;
  readonly role?: string;
  readonly kind?: string;
}

/** A referral contact (new or existing): the hospital, the public emergency service, a specialist. */
export function ContactSheet({ mode, contactId, prefill }: { mode: 'intercepted' | 'page'; contactId: string | null; prefill?: ContactPrefill }) {
  const { t } = useApp();
  const { call } = useApi();
  const [contact, setContact] = useState<Contact | null | undefined>(contactId ? undefined : null);
  useEffect(() => {
    if (!contactId) return;
    void call((api) => api.GET('/emergency/contacts', { params: { query: {} } })).then(
      async (r) => {
        const found = r.items.find((c) => c.id === contactId) ?? (await call((api) => api.GET('/emergency/contacts', { params: { query: { archived: 'true' } } }))).items.find((c) => c.id === contactId);
        setContact(found ?? null);
      },
      () => setContact(null),
    );
  }, [call, contactId]);
  if (contact === undefined) return null;
  if (contactId && !contact)
    return (
      <RouteSheet mode={mode} parentHref={PARENT} title={t('emergency.contact.notFound')}>
        <EmptyState title={t('emergency.contact.notFound')} />
      </RouteSheet>
    );
  return (
    <RouteSheet mode={mode} parentHref={PARENT} title={contact ? contact.name : t('emergency.manage.newContact')}>
      <ContactForm contact={contact} prefill={prefill} />
    </RouteSheet>
  );
}

function ContactForm({ contact, prefill }: { contact: Contact | null; prefill?: ContactPrefill }) {
  const { t } = useApp();
  const { call } = useApi();
  const overlay = useOverlay();
  const [kind, setKind] = useState<Kind>(contact?.kind ?? (KINDS.includes(prefill?.kind as Kind) ? (prefill!.kind as Kind) : 'hospital'));
  const [name, setName] = useState(contact?.name ?? prefill?.name ?? '');
  const [role, setRole] = useState(contact?.role ?? prefill?.role ?? '');
  const [phone, setPhone] = useState(contact?.phone ?? prefill?.phone ?? '');
  const [isPrimary, setPrimary] = useState(contact?.isPrimary ?? false);
  const [notes, setNotes] = useState(contact?.notes ?? '');
  const [reason, setReason] = useState('');
  const [archiving, setArchiving] = useState(false);
  const [fields, setFields] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
      overlay.closeAfterSave();
    } catch (e) {
      if (e instanceof ApiError) {
        setFields(e.fields);
        setError(e.message);
      } else setError(t('common.errorGeneric'));
    } finally {
      setBusy(false);
    }
  };
  const body = { kind, name: name.trim(), role: role.trim(), phone: phone.trim(), isPrimary, notes: notes.trim() || null };
  const save = () =>
    run(() =>
      contact
        ? call((api) => api.PATCH('/emergency/contacts/{contactId}', { params: { path: { contactId: contact.id } }, body }))
        : call((api) => api.POST('/emergency/contacts', { body })),
    );
  return (
    <form
      className="em-manage"
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      {error && <p className="af-field__error" role="alert">{error}</p>}
      <Field label={t('emergency.contact.kind')}>
        <Select value={kind} onValueChange={(v) => setKind(v)} options={KINDS.map((k) => ({ value: k, label: t(`emergency.contact.kind.${k}` as MessageKey) }))} />
      </Field>
      <Field label={t('emergency.contact.name')} error={fields.name}>
        <TextInput value={name} onChange={(e) => setName(e.target.value)} maxLength={160} required />
      </Field>
      <Field label={t('emergency.contact.role')} error={fields.role}>
        <TextInput value={role} onChange={(e) => setRole(e.target.value)} maxLength={160} required />
      </Field>
      <Field label={t('emergency.contact.phone')} hint={t('emergency.contact.phoneHint')} error={fields.phone ? t('emergency.contact.phoneInvalid') : undefined}>
        <TextInput value={phone} onChange={(e) => setPhone(e.target.value)} inputMode="tel" autoComplete="tel" maxLength={40} required />
      </Field>
      <Checkbox checked={isPrimary} onCheckedChange={setPrimary} label={t('emergency.contact.primary')} description={t('emergency.contact.primaryHint')} />
      <Field label={t('emergency.contact.notes')} optional>
        <Textarea value={notes} onChange={(e) => setNotes(e.target.value)} rows={2} maxLength={1000} />
      </Field>
      {archiving && contact && (
        <Field label={t('common.reason')} hint={t('common.reasonHint')}>
          <TextInput value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} />
        </Field>
      )}
      <div className="em-row__actions">
        {contact && !contact.archived && !archiving && (
          <Button type="button" variant="quiet" onClick={() => setArchiving(true)}>
            {t('emergency.contact.archive')}
          </Button>
        )}
        {contact && archiving && (
          <Button type="button" variant="danger" loading={busy} disabled={reason.trim().length < 3} onClick={() => void run(() => call((api) => api.POST('/emergency/contacts/{contactId}/archive', { params: { path: { contactId: contact.id } }, body: { reason } })))}>
            {t('emergency.contact.archive')}
          </Button>
        )}
        {contact?.archived && (
          <Button type="button" variant="ghost" loading={busy} onClick={() => void run(() => call((api) => api.POST('/emergency/contacts/{contactId}/restore', { params: { path: { contactId: contact.id } }, body: {} })))}>
            {t('common.restore')}
          </Button>
        )}
        <Button type="submit" loading={busy} disabled={name.trim().length < 2 || !role.trim() || phone.trim().length < 3}>
          {t('common.save')}
        </Button>
      </div>
    </form>
  );
}
