'use client';

import { ApiError } from '@af/sdk';
import { Button, Card, EmptyState, Field, Icon, Modal, Pill, Select, Sheet, TextInput, Textarea, useToast } from '@af/ui';
import { CaretRight, DownloadSimple, FileText, Paperclip, PencilSimple, ShieldCheck, Trash, X } from '@af/ui/icons';
import { useRef, useState } from 'react';
import { formatDate, formatDayTime } from '@/lib/format';
import { preparePhoto } from '@/lib/image';
import { useParamOverlay } from '@/lib/overlay';
import { errorText, usePatient, usePortal } from '@/lib/portal';
import {
  KIND_PARAM,
  REQUEST_KINDS,
  REQUEST_SECTIONS,
  appliedFieldsText,
  canCancel,
  downloadFile,
  exportDownloadable,
  formatBytes,
  kindFromParam,
  normalizeCode,
  statusTone,
  type PrivacyConsent,
  type PrivacyRequest,
  type RequestKind,
  type RequestSection,
} from '@/lib/privacy';

const KIND_ICON = { export: DownloadSimple, correction: PencilSimple, deletion: Trash } as const;

/**
 * The patient's privacy self-service (LGPD): what they authorised (and withdrawing the optional
 * authorisations, `?retirar=<id>`), their rights as three actions (`?pedir=copia|correcao|exclusao`)
 * and their requests with the clinic's answer (`?pedido=<id>`, also the target of notifications),
 * including the data copy, downloaded after a code sent to a verified contact.
 */
export function PrivacyScreen({ consents: firstConsents, requests: firstRequests, exportTtlDays }: { consents: readonly PrivacyConsent[]; requests: readonly PrivacyRequest[]; exportTtlDays: number }) {
  const { t, locale } = usePortal();
  const patient = usePatient();
  const [consents, setConsents] = useState<PrivacyConsent[]>([...firstConsents]);
  const [requests, setRequests] = useState<PrivacyRequest[]>([...firstRequests]);
  const revoke = useParamOverlay('retirar');
  const ask = useParamOverlay('pedir');
  const detail = useParamOverlay('pedido');
  const tz = patient.clinic.timeZone;
  const upsert = (r: PrivacyRequest) => setRequests((prev) => [r, ...prev.filter((x) => x.id !== r.id)].sort((a, b) => b.createdAt.localeCompare(a.createdAt)));
  const kind = kindFromParam(ask.value);
  const consentToRevoke = consents.find((c) => c.id === revoke.value && c.revocable) ?? null;
  const openRequest = requests.find((r) => r.id === detail.value) ?? null;

  return (
    <>
      <Card padding="md" title={t('privacy.consents')} icon={<Icon icon={ShieldCheck} />}>
        <p className="muted small">{t('privacy.consentsHint')}</p>
        {consents.length === 0 ? (
          <p className="muted small">{t('privacy.noConsents')}</p>
        ) : (
          <ul className="portal-list">
            {consents.map((c) => (
              <li key={c.id} className="portal-row">
                <span className="portal-row__text">
                  <span className="portal-row__title">
                    {c.label}
                    <Pill size="sm" tone={c.revokedAt ? 'line' : 'ok'}>
                      {c.revokedAt ? t('privacy.consent.withdrawn') : t('privacy.consent.active')}
                    </Pill>
                  </span>
                  <span className="portal-row__meta">
                    {t('privacy.consent.granted', { date: formatDate(c.grantedAt, locale, tz), version: c.textVersion })} · {t(`privacy.consent.method.${c.method}`)}
                  </span>
                  {c.revokedAt && <span className="portal-row__meta">{t('privacy.consent.revokedAt', { date: formatDate(c.revokedAt, locale, tz) })}</span>}
                  {!c.revokedAt && !c.revocable && <span className="portal-row__meta">{t('privacy.consent.required')}</span>}
                </span>
                {c.revocable && (
                  <Button size="sm" variant="ghost" onClick={() => revoke.open(c.id)}>
                    {t('privacy.consent.revoke')}
                  </Button>
                )}
              </li>
            ))}
          </ul>
        )}
      </Card>

      <Card padding="md" title={t('privacy.rights')}>
        <ul className="portal-list">
          {REQUEST_KINDS.map((k) => (
            <li key={k}>
              <button type="button" className="portal-tile privacy-action" onClick={() => ask.open(KIND_PARAM[k])}>
                <Icon icon={KIND_ICON[k]} size={20} />
                <span className="portal-tile__text">
                  <span className="portal-tile__title">{t(`privacy.new.${k}`)}</span>
                  <span className="portal-tile__meta">{t(`privacy.new.${k}Hint`)}</span>
                </span>
                <Icon icon={CaretRight} size={16} />
              </button>
            </li>
          ))}
        </ul>
      </Card>

      <Card padding="md" title={t('privacy.requests')} icon={<Icon icon={FileText} />}>
        {requests.length === 0 ? (
          <EmptyState description={t('privacy.noRequests')} />
        ) : (
          <ul className="portal-list">
            {requests.map((r) => (
              <li key={r.id}>
                <button type="button" className="portal-row" onClick={() => detail.open(r.id)}>
                  <Icon icon={KIND_ICON[r.kind]} size={20} />
                  <span className="portal-row__text">
                    <span className="portal-row__title">
                      {t(`privacy.kind.${r.kind}`)}
                      <Pill size="sm" tone={statusTone(r.status)}>
                        {t(`privacy.status.${r.status}`)}
                      </Pill>
                    </span>
                    <span className="portal-row__meta">
                      {t('privacy.sentAt', { date: formatDate(r.createdAt, locale, tz) })}
                      {r.deadline !== 'done' ? ` · ${t('privacy.due', { date: formatDate(r.dueAt, locale, tz) })}` : ''}
                    </span>
                  </span>
                  <Icon icon={CaretRight} size={16} />
                </button>
              </li>
            ))}
          </ul>
        )}
      </Card>

      {consentToRevoke && (
        <RevokeConsent
          consent={consentToRevoke}
          onClose={revoke.close}
          onDone={(c) => setConsents((prev) => prev.map((x) => (x.id === c.id ? c : x)))}
        />
      )}
      {kind && (
        <RequestForm
          kind={kind}
          exportTtlDays={exportTtlDays}
          onClose={ask.close}
          onCreated={(r) => {
            upsert(r);
            // Replace the form's URL with the new request's, so "back" returns to the list.
            window.history.replaceState(null, '', `${window.location.pathname}?pedido=${r.id}`);
          }}
        />
      )}
      {openRequest && <RequestSheet request={openRequest} onClose={detail.close} onChanged={upsert} />}
      {detail.value && !openRequest && (
        <Sheet open size="md" onOpenChange={(o) => !o && detail.close()} title={t('privacy.requests')} closeLabel={t('common.close')}>
          <EmptyState description={t('errors.notFound')} />
        </Sheet>
      )}
    </>
  );
}

function RevokeConsent({ consent, onClose, onDone }: { consent: PrivacyConsent; onClose: () => void; onDone: (c: PrivacyConsent) => void }) {
  const { t, call } = usePortal();
  const patient = usePatient();
  const toast = useToast();
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    setBusy(true);
    try {
      const out = await call((api, idem) =>
        api.POST('/portal/patients/{patientId}/privacy/consents/{consentId}/revoke', { params: { path: { patientId: patient.patientId, consentId: consent.id } }, body: { reason: reason.trim() || null }, headers: idem }),
      );
      onDone(out.consent);
      toast.success(out.passportLinksRevoked > 0 ? t('privacy.consent.revokedLinks', { n: out.passportLinksRevoked }) : t('privacy.consent.revoked'));
      onClose();
    } catch (error) {
      toast.error(errorText(t, error));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal
      open
      role="alertdialog"
      size="sm"
      onOpenChange={(o) => !o && onClose()}
      title={t('privacy.consent.revokeTitle')}
      description={consent.label}
      closeLabel={t('common.close')}
      footer={
        <div className="row row--end">
          <Button variant="ghost" onClick={onClose}>
            {t('common.cancel')}
          </Button>
          <Button variant="danger" loading={busy} onClick={() => void submit()}>
            {t('privacy.consent.revoke')}
          </Button>
        </div>
      }
    >
      <div className="stack">
        <p className="small">{t('privacy.consent.revokeBody')}</p>
        {consent.purpose === 'passport_sharing' && <p className="small">{t('privacy.consent.revokePassport')}</p>}
        <Field label={t('privacy.consent.reason')}>
          <Textarea value={reason} maxLength={500} rows={2} onChange={(e) => setReason(e.target.value)} />
        </Field>
      </div>
    </Modal>
  );
}

const TITLE = { export: 'privacy.form.exportTitle', correction: 'privacy.form.correctionTitle', deletion: 'privacy.form.deletionTitle' } as const;

function RequestForm({ kind, exportTtlDays, onClose, onCreated }: { kind: RequestKind; exportTtlDays: number; onClose: () => void; onCreated: (r: PrivacyRequest) => void }) {
  const { t, call } = usePortal();
  const patient = usePatient();
  const toast = useToast();
  const [section, setSection] = useState<RequestSection | ''>('');
  const [details, setDetails] = useState('');
  const [attachment, setAttachment] = useState<{ id: string; name: string } | null>(null);
  const [uploading, setUploading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [errors, setErrors] = useState<{ section?: string; details?: string; attachment?: string; form?: string }>({});
  const fileRef = useRef<HTMLInputElement>(null);

  const upload = async (file: File) => {
    setUploading(true);
    setErrors((e) => ({ ...e, attachment: undefined }));
    try {
      const body = file.type.startsWith('image/') ? await preparePhoto(file) : file;
      const out = await call((api, idem) =>
        api.POST('/portal/patients/{patientId}/privacy/attachments', {
          params: { path: { patientId: patient.patientId } },
          // Raw bytes: the SDK would otherwise serialise the body as JSON.
          body: body as unknown as never,
          bodySerializer: (raw: unknown) => raw as BodyInit,
          headers: { 'Content-Type': body.type || 'application/octet-stream', ...idem },
        }),
      );
      setAttachment({ id: out.attachmentId, name: file.name });
    } catch (error) {
      setErrors((e) => ({ ...e, attachment: error instanceof ApiError && error.code === 'file_rejected' ? t('privacy.form.attachmentRejected') : errorText(t, error) }));
    } finally {
      setUploading(false);
      if (fileRef.current) fileRef.current.value = '';
    }
  };

  const submit = async () => {
    const next: typeof errors = {};
    if (kind === 'correction' && !section) next.section = t('privacy.form.sectionRequired');
    if (kind === 'correction' && details.trim().length < 5) next.details = t('privacy.form.detailsRequired');
    setErrors(next);
    if (Object.keys(next).length) return;
    setBusy(true);
    try {
      const r = await call((api, idem) =>
        api.POST('/portal/patients/{patientId}/privacy/requests', {
          params: { path: { patientId: patient.patientId } },
          body: { kind, section: kind === 'correction' ? (section as RequestSection) : null, details: details.trim() || null, attachmentId: kind === 'export' ? null : (attachment?.id ?? null) },
          headers: idem,
        }),
      );
      toast.success(t('privacy.form.sent'));
      onCreated(r);
    } catch (error) {
      if (error instanceof ApiError && error.code === 'conflict') setErrors({ form: t('privacy.form.tooMany') });
      else setErrors({ form: errorText(t, error) });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Sheet
      open
      size="md"
      onOpenChange={(o) => !o && onClose()}
      title={t(TITLE[kind])}
      closeLabel={t('common.close')}
      footer={
        <div className="row row--end">
          <Button variant="ghost" onClick={onClose}>
            {t('common.cancel')}
          </Button>
          <Button variant="primary" loading={busy} disabled={uploading} onClick={() => void submit()}>
            {t('privacy.form.send')}
          </Button>
        </div>
      }
    >
      <form
        className="stack"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        {kind === 'export' && <p className="small">{t('privacy.form.exportBody', { days: exportTtlDays })}</p>}
        {kind === 'deletion' && <p className="small">{t('privacy.form.deletionBody')}</p>}
        {kind === 'correction' && (
          <Field label={t('privacy.form.section')} error={errors.section}>
            <Select value={section} onValueChange={(v) => setSection(v)} options={REQUEST_SECTIONS.map((s) => ({ value: s, label: t(`privacy.section.${s}`) }))} />
          </Field>
        )}
        {kind !== 'export' && (
          <>
            <Field label={kind === 'correction' ? t('privacy.form.details') : t('privacy.form.deletionDetails')} error={errors.details}>
              <Textarea value={details} maxLength={4000} rows={4} onChange={(e) => setDetails(e.target.value)} />
            </Field>
            <Field label={t('privacy.form.attachment')} hint={uploading ? t('privacy.form.uploading') : t('privacy.form.attachmentHint')} error={errors.attachment}>
              {attachment ? (
                <span className="row">
                  <Icon icon={Paperclip} size={18} />
                  <span className="privacy-file">{attachment.name}</span>
                  <Button size="sm" variant="quiet" leadingIcon={<Icon icon={X} size={16} />} onClick={() => setAttachment(null)}>
                    {t('privacy.form.attachmentRemove')}
                  </Button>
                </span>
              ) : (
                <input
                  ref={fileRef}
                  type="file"
                  className="privacy-file-input"
                  accept="image/*,application/pdf"
                  disabled={uploading}
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    if (file) void upload(file);
                  }}
                />
              )}
            </Field>
          </>
        )}
        {errors.form && (
          <p className="af-error-text" role="alert">
            {errors.form}
          </p>
        )}
      </form>
    </Sheet>
  );
}

function RequestSheet({ request: r, onClose, onChanged }: { request: PrivacyRequest; onClose: () => void; onChanged: (r: PrivacyRequest) => void }) {
  const { t, locale, call } = usePortal();
  const patient = usePatient();
  const toast = useToast();
  const cancel = useParamOverlay('cancelar');
  const [busy, setBusy] = useState(false);
  const [challenge, setChallenge] = useState<{ challengeId: string; hint: string } | null>(null);
  const [code, setCode] = useState('');
  const [codeError, setCodeError] = useState<string | null>(null);
  const tz = patient.clinic.timeZone;
  const path = { patientId: patient.patientId, requestId: r.id };
  const e = r.export;

  const askCode = async () => {
    setBusy(true);
    setCodeError(null);
    try {
      const out = await call((api, idem) => api.POST('/portal/patients/{patientId}/privacy/requests/{requestId}/export/code', { params: { path }, body: {}, headers: idem }));
      setChallenge({ challengeId: out.challengeId, hint: out.hint });
      setCode('');
    } catch (error) {
      setCodeError(error instanceof ApiError && error.code === 'invalid_state' ? t('privacy.export.noContact') : errorText(t, error));
    } finally {
      setBusy(false);
    }
  };

  const download = async () => {
    if (!challenge) return;
    setBusy(true);
    setCodeError(null);
    try {
      const out = await call((api, idem) =>
        api.POST('/portal/patients/{patientId}/privacy/requests/{requestId}/export/download', { params: { path }, body: { challengeId: challenge.challengeId, code: normalizeCode(code) }, headers: idem }),
      );
      await downloadFile(out.url, out.fileName);
      toast.success(t('privacy.export.started'));
      setChallenge(null);
      if (e) onChanged({ ...r, export: { ...e, downloads: e.downloads + 1, lastDownloadedAt: new Date().toISOString() } });
    } catch (error) {
      // A wrong code uses up the challenge: the patient asks for a new one.
      if (error instanceof ApiError && error.code === 'otp_invalid') {
        setChallenge(null);
        setCodeError(t('privacy.export.codeWrong'));
      } else setCodeError(errorText(t, error));
    } finally {
      setBusy(false);
    }
  };

  const doCancel = async () => {
    setBusy(true);
    try {
      const out = await call((api, idem) => api.POST('/portal/patients/{patientId}/privacy/requests/{requestId}/cancel', { params: { path }, body: {}, headers: idem }));
      onChanged(out);
      toast.success(t('privacy.request.cancelled'));
      cancel.close();
    } catch (error) {
      toast.error(errorText(t, error));
    } finally {
      setBusy(false);
    }
  };

  const applied = appliedFieldsText(t, r.appliedFields);

  return (
    <>
      <Sheet
        open
        size="md"
        onOpenChange={(o) => !o && onClose()}
        title={t('privacy.request.title', { kind: t(`privacy.kind.${r.kind}`) })}
        headerAside={
          <Pill tone={statusTone(r.status)} dot>
            {t(`privacy.status.${r.status}`)}
          </Pill>
        }
        closeLabel={t('common.close')}
        footer={
          canCancel(r) ? (
            <Button variant="ghost" fullWidth onClick={() => cancel.open()}>
              {t('privacy.request.cancel')}
            </Button>
          ) : undefined
        }
      >
        <div className="stack">
          <p className="muted small">
            {t('privacy.sentAt', { date: formatDayTime(r.createdAt, locale, tz) })}
            {r.source === 'staff' ? ` · ${t('privacy.byClinic')}` : ''}
          </p>
          {r.deadline === 'overdue' ? (
            <p className="small af-error-text">{t('privacy.dueLate', { date: formatDate(r.dueAt, locale, tz) })}</p>
          ) : r.deadline !== 'done' ? (
            <p className="small">{t('privacy.due', { date: formatDate(r.dueAt, locale, tz) })}</p>
          ) : null}

          {(r.section || r.details || r.hasAttachment) && (
            <section className="stack privacy-block">
              <h3 className="portal-eyebrow">{t('privacy.request.details')}</h3>
              {r.section && <p className="small">{t(`privacy.section.${r.section}`)}</p>}
              {r.details && <p className="privacy-text">{r.details}</p>}
              {r.hasAttachment && (
                <p className="muted small">
                  <Icon icon={Paperclip} size={14} /> {t('privacy.request.attachment')}
                </p>
              )}
            </section>
          )}

          {r.kind === 'export' && e && (
            <section className="stack privacy-block">
              <h3 className="portal-eyebrow">{t('privacy.kind.export')}</h3>
              {e.status === 'ready' && e.expiresAt && exportDownloadable(e, new Date()) ? (
                <>
                  <p className="small">{t('privacy.export.ready', { date: formatDayTime(e.expiresAt, locale, tz) })}</p>
                  {e.byteSize !== null && <p className="muted small">{t('privacy.export.size', { size: formatBytes(e.byteSize, locale), files: e.fileCount ?? 0 })}</p>}
                  {e.downloads > 0 && <p className="muted small">{t('privacy.export.downloads', { n: e.downloads })}</p>}
                  {challenge ? (
                    <form
                      className="stack"
                      noValidate
                      onSubmit={(ev) => {
                        ev.preventDefault();
                        void download();
                      }}
                    >
                      <p className="small">{t('privacy.export.codeSent', { hint: challenge.hint })}</p>
                      <Field label={t('privacy.export.code')} error={codeError ?? undefined}>
                        <TextInput value={code} onChange={(ev) => setCode(ev.target.value)} inputMode="numeric" autoComplete="one-time-code" maxLength={12} />
                      </Field>
                      <div className="row">
                        <Button type="submit" variant="primary" loading={busy} leadingIcon={<Icon icon={DownloadSimple} size={18} />}>
                          {t('privacy.export.confirm')}
                        </Button>
                        <Button variant="quiet" disabled={busy} onClick={() => void askCode()}>
                          {t('privacy.export.resend')}
                        </Button>
                      </div>
                    </form>
                  ) : (
                    <>
                      <Button variant="nacre" loading={busy} leadingIcon={<Icon icon={DownloadSimple} size={18} />} onClick={() => void askCode()}>
                        {t('privacy.export.download')}
                      </Button>
                      {codeError && <p className="af-error-text">{codeError}</p>}
                    </>
                  )}
                </>
              ) : e.status === 'ready' ? (
                <p className="small">{t('privacy.export.expired')}</p>
              ) : (
                <p className="small">{t(`privacy.export.${e.status}`, { date: '' })}</p>
              )}
            </section>
          )}

          <section className="stack privacy-block">
            <h3 className="portal-eyebrow">{t('privacy.request.response')}</h3>
            {r.decision ? (
              <>
                <p className="privacy-text">{r.decision}</p>
                {r.decidedAt && <p className="muted small">{t('privacy.decidedAt', { date: formatDayTime(r.decidedAt, locale, tz) })}</p>}
                {r.legalBasis && <p className="muted small">{t('privacy.request.basis', { basis: t(`privacy.basis.${r.legalBasis}`) })}</p>}
                {applied && <p className="small">{t('privacy.request.applied', { fields: applied })}</p>}
              </>
            ) : (
              <p className="muted small">{r.kind === 'export' && r.status === 'completed' ? t('privacy.status.completed') : t('privacy.request.waiting')}</p>
            )}
          </section>
        </div>
      </Sheet>
      {cancel.value && canCancel(r) && (
        <Modal
          open
          role="alertdialog"
          size="sm"
          onOpenChange={(o) => !o && cancel.close()}
          title={t('privacy.request.cancelTitle')}
          description={t('privacy.request.cancelBody')}
          closeLabel={t('common.close')}
          footer={
            <div className="row row--end">
              <Button variant="ghost" onClick={cancel.close}>
                {t('privacy.request.keep')}
              </Button>
              <Button variant="danger" loading={busy} onClick={() => void doCancel()}>
                {t('privacy.request.cancel')}
              </Button>
            </div>
          }
        />
      )}
    </>
  );
}
