'use client';

import { Button, Checkbox, EmptyState, Field, Pill, Select, Skeleton, TextInput, Textarea, useToast } from '@af/ui';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { useCallback, useEffect, useState } from 'react';
import { RouteSheet, useOverlay } from '@/components/overlay/RouteOverlay';
import { useApi } from '@/lib/api/client';
import { useApp } from '@/lib/app-context';
import { useFmt } from '../founder/shared';
import { failure } from '../patients/errors';
import {
  ADDRESS_FIELDS,
  BASES,
  DELETION_BASES,
  correctionChanges,
  deadlineTone,
  downloadFile,
  draftFrom,
  formatBytes,
  rejectionBases,
  statusTone,
  valueText,
  type CorrectionDraft,
  type LegalBasis,
  type RequestDetail,
} from './lib';
import './lgpd.css';

/**
 * One privacy request over the queue (`/privacidade/pedidos/<id>`, the target of the deadline
 * notifications): what the patient asked (with the attachment), the deadline and escalations, the
 * assignee, the data file of an export, and the decision. Accepting a correction applies only the
 * changed fields through the patient actions (before and after are kept with the request);
 * accepting a deletion ends the optional consents and archives the record when chosen (nothing is
 * erased); rejecting needs a legal basis. The patient is notified either way.
 */
export function RequestSheet({ mode, requestId }: { mode: 'intercepted' | 'page'; requestId: string }) {
  const { t } = useApp();
  const params = useSearchParams();
  const qs = params.toString();
  return (
    <RouteSheet mode={mode} parentHref={`/privacidade${qs ? `?${qs}` : ''}`} size="lg" eyebrow={t('lgpd.request.eyebrow')} title={t('lgpd.title')}>
      <RequestBody requestId={requestId} />
    </RouteSheet>
  );
}

type Mode = 'view' | 'accept' | 'reject';

function RequestBody({ requestId }: { requestId: string }) {
  const { t, can, session } = useApp();
  const { call } = useApi();
  const fmt = useFmt();
  const toast = useToast();
  const overlay = useOverlay();
  const [detail, setDetail] = useState<RequestDetail | null>(null);
  const [missing, setMissing] = useState(false);
  const [assignees, setAssignees] = useState<{ id: string; name: string }[] | null>(null);
  const [mode, setMode] = useState<Mode>('view');
  const [response, setResponse] = useState('');
  const [basis, setBasis] = useState<LegalBasis | ''>('');
  const [draft, setDraft] = useState<CorrectionDraft>(draftFrom(null));
  const [deletion, setDeletion] = useState({ revokeConsents: true, archivePatient: false });
  const [country, setCountry] = useState<string | null>(null);
  const [errors, setErrors] = useState<{ response?: string; basis?: string; form?: string }>({});
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(
    () =>
      call((api) => api.GET('/lgpd/requests/{requestId}', { params: { path: { requestId } } })).then(
        (d) => {
          setDetail(d);
          setDraft(draftFrom(d.current));
        },
        () => setMissing(true),
      ),
    [call, requestId],
  );
  useEffect(() => {
    void load();
  }, [load]);

  const r = detail?.request;
  // Who may take the request (loaded once the person can decide it).
  useEffect(() => {
    if (!detail?.canDecide) return;
    let live = true;
    call((api) => api.GET('/lgpd/requests/{requestId}/assignees', { params: { path: { requestId } } })).then(
      (a) => live && setAssignees(a.items),
      () => live && setAssignees([]),
    );
    return () => {
      live = false;
    };
  }, [call, detail?.canDecide, requestId]);
  // The patient's country completes an address typed from scratch.
  const patientId = r?.patient.id;
  const needsCountry = r?.kind === 'correction' && r.section === 'address' && !(detail?.current?.address as { country?: string } | null)?.country;
  useEffect(() => {
    if (!needsCountry || !patientId) return;
    let live = true;
    call((api) => api.GET('/patients/{patientId}', { params: { path: { patientId } } })).then(
      (p) => live && setCountry(p.country),
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [call, needsCountry, patientId]);

  if (missing) return <EmptyState size="compact" title={t('common.notFoundTitle')} description={t('common.notFoundBody')} />;
  if (!detail || !r) return <Skeleton height={320} />;

  const run = async (name: string, fn: () => Promise<unknown>, done?: () => void) => {
    setBusy(name);
    setErrors({});
    try {
      await fn();
      done?.();
    } catch (e) {
      setErrors({ form: failure(t, e) ?? t('common.errorGeneric') });
    } finally {
      setBusy(null);
    }
  };

  const assign = (userId: string | null) =>
    run('assign', async () => {
      await call((api) => api.POST('/lgpd/requests/{requestId}/assign', { params: { path: { requestId } }, body: { userId } }));
      toast.success(t('lgpd.request.assigned'));
      await load();
    });

  const download = () =>
    run('download', async () => {
      const out = await call((api) => api.POST('/lgpd/requests/{requestId}/export/download', { params: { path: { requestId } }, body: {} }));
      await downloadFile(out.url, out.fileName);
      toast.success(t('lgpd.export.started'));
      await load();
    });

  const accept = () => {
    const next: typeof errors = {};
    if (response.trim().length < 3) next.response = t('lgpd.request.responseRequired');
    if (r.kind === 'deletion' && !basis) next.basis = t('lgpd.request.legalBasisRequired');
    setErrors(next);
    if (Object.keys(next).length) return;
    const fallbackCountry = (detail.current?.address as { country?: string } | null)?.country ?? country ?? '';
    const changes = r.kind === 'correction' ? correctionChanges(detail.current, draft, fallbackCountry) : null;
    void run(
      'accept',
      () =>
        call((api) =>
          api.POST('/lgpd/requests/{requestId}/accept', {
            params: { path: { requestId } },
            body: {
              response: response.trim(),
              ...(changes ? { changes } : {}),
              ...(r.kind === 'deletion' ? { legalBasis: basis as LegalBasis, deletion } : {}),
            },
          }),
        ),
      () => overlay.closeAfterSave(t('lgpd.request.accepted')),
    );
  };

  const reject = () => {
    const next: typeof errors = {};
    if (response.trim().length < 10) next.response = t('lgpd.request.rejectResponseHint');
    if (!basis) next.basis = t('lgpd.request.legalBasisRequired');
    setErrors(next);
    if (Object.keys(next).length) return;
    void run(
      'reject',
      () => call((api) => api.POST('/lgpd/requests/{requestId}/reject', { params: { path: { requestId } }, body: { response: response.trim(), legalBasis: basis as LegalBasis } })),
      () => overlay.closeAfterSave(t('lgpd.request.rejected')),
    );
  };

  const e = r.export;
  const structured = r.kind === 'correction' && ['identity', 'contact', 'address'].includes(r.section ?? '');
  const me = session?.user.id ?? null;
  const basisOptions = (mode === 'reject' ? rejectionBases(r.kind) : r.kind === 'deletion' ? [...DELETION_BASES] : [...BASES]).map((b) => ({ value: b, label: t(`lgpd.basis.${b}`) }));

  return (
    <div className="lgpd-sheet">
      <header className="lgpd-sheet__head">
        <h3 className="lgpd-sheet__title">{t('lgpd.request.title', { kind: t(`lgpd.kind.${r.kind}`), patient: r.patient.name })}</h3>
        <div className="lgpd-pills">
          <Pill tone={statusTone(r.status)} dot>
            {t(`lgpd.status.${r.status}`)}
          </Pill>
          <Pill tone={deadlineTone(r.deadline)}>{r.deadline === 'done' ? t('lgpd.deadline.done') : t(`lgpd.deadline.${r.deadline}`, { date: fmt.date(r.dueAt) })}</Pill>
          {r.escalationLevel > 0 && <Pill tone="warn">{t('lgpd.request.escalation', { n: r.escalationLevel })}</Pill>}
        </div>
        <p className="muted small">
          {t('lgpd.request.received', { date: fmt.dateTime(r.createdAt) })} · {t(`lgpd.source.${r.source}`)}
          {r.requestedBy ? ` · ${t('lgpd.request.by', { name: r.requestedBy })}` : ''}
        </p>
        {r.staffReason && <p className="muted small">{t('lgpd.request.staffReason', { reason: r.staffReason })}</p>}
        {can('patients.patient.read') && (
          <Link className="small" href={`/pacientes/${r.patient.id}`}>
            {t('lgpd.request.openRecord')} · {r.patient.name} (AF-{String(r.patient.recordNumber).padStart(4, '0')})
          </Link>
        )}
      </header>

      <section className="lgpd-block">
        <h4>{t('lgpd.request.details')}</h4>
        {r.section && <p className="small">{t(`lgpd.section.${r.section}`)}</p>}
        <p className="lgpd-text">{r.details ?? t('lgpd.request.noDetails')}</p>
        {detail.attachmentUrl && (
          <a className="small" href={detail.attachmentUrl} target="_blank" rel="noopener noreferrer">
            {t('lgpd.request.attachment')}
          </a>
        )}
      </section>

      {detail.canDecide && (
        <section className="lgpd-block">
          <h4>{t('lgpd.request.assign')}</h4>
          <div className="lgpd-inline">
            <Select
              aria-label={t('lgpd.request.assign')}
              value={r.assignedTo?.id ?? ''}
              placeholder={t('lgpd.unassigned')}
              disabled={busy === 'assign' || !assignees}
              onValueChange={(v) => void assign(v || null)}
              options={(assignees ?? []).map((u) => ({ value: u.id, label: u.name }))}
            />
            {me && r.assignedTo?.id !== me && assignees?.some((u) => u.id === me) && (
              <Button size="sm" variant="ghost" loading={busy === 'assign'} onClick={() => void assign(me)}>
                {t('lgpd.request.assignMe')}
              </Button>
            )}
          </div>
        </section>
      )}
      {!detail.canDecide && r.assignedTo && <p className="small">{t('lgpd.request.assign')}: {r.assignedTo.name}</p>}

      {r.kind === 'export' && (
        <section className="lgpd-block">
          <h4>{t('lgpd.export.title')}</h4>
          {!e ? (
            <p className="muted small">{t('lgpd.export.queued')}</p>
          ) : (
            <>
              <p className="small">{e.status === 'ready' && e.expiresAt ? t('lgpd.export.ready', { date: fmt.dateTime(e.expiresAt) }) : t(`lgpd.export.${e.status === 'ready' ? 'expired' : e.status}`, { date: '' })}</p>
              {e.byteSize !== null && <p className="muted small">{t('lgpd.export.size', { size: formatBytes(e.byteSize, fmt.locale), files: e.fileCount ?? 0 })}</p>}
              <p className="muted small">{t('lgpd.export.downloads', { n: e.downloads })}</p>
              {e.status === 'ready' && can('lgpd.export.download') && (
                <Button variant="nacre" loading={busy === 'download'} onClick={() => void download()}>
                  {t('lgpd.export.download')}
                </Button>
              )}
            </>
          )}
          <p className="muted small">{t('lgpd.request.exportAutomatic')}</p>
        </section>
      )}

      {r.decision && (
        <section className="lgpd-block">
          <h4>{t('lgpd.request.decision')}</h4>
          <p className="lgpd-text">{r.decision}</p>
          {r.decidedAt && <p className="muted small">{t('lgpd.request.decidedAt', { date: fmt.dateTime(r.decidedAt) })}</p>}
          {r.legalBasis && <p className="muted small">{t('lgpd.request.basis', { basis: t(`lgpd.basis.${r.legalBasis}`) })}</p>}
          {detail.applied && Object.keys(detail.applied.after).length > 0 && (
            <table className="lgpd-diff">
              <caption className="small">{t('lgpd.request.applied')}</caption>
              <thead>
                <tr>
                  <th scope="col" />
                  <th scope="col">{t('lgpd.request.before')}</th>
                  <th scope="col">{t('lgpd.request.after')}</th>
                </tr>
              </thead>
              <tbody>
                {Object.keys(detail.applied.after).map((k) => (
                  <tr key={k}>
                    <th scope="row">{k}</th>
                    <td>{valueText(detail.applied!.before[k])}</td>
                    <td>{valueText(detail.applied!.after[k])}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </section>
      )}

      {r.kind !== 'export' && !detail.canDecide && !r.decision && <p className="muted small">{t('lgpd.request.notDecidable')}</p>}

      {detail.canDecide && mode === 'view' && (
        <div className="lgpd-inline">
          <Button variant="primary" onClick={() => setMode('accept')}>
            {t('lgpd.request.accept')}
          </Button>
          <Button variant="ghost" onClick={() => setMode('reject')}>
            {t('lgpd.request.reject')}
          </Button>
        </div>
      )}

      {detail.canDecide && mode !== 'view' && (
        <form
          className="lgpd-block lgpd-decide"
          noValidate
          onSubmit={(ev) => {
            ev.preventDefault();
            if (mode === 'accept') accept();
            else reject();
          }}
        >
          <h4>{mode === 'accept' ? t('lgpd.request.acceptTitle') : t('lgpd.request.rejectTitle')}</h4>

          {mode === 'accept' && r.kind === 'correction' && (
            <>
              {structured && detail.current ? (
                <CorrectionFields section={r.section!} current={detail.current} draft={draft} onChange={setDraft} />
              ) : structured ? (
                <p className="muted small">{t('lgpd.correction.noAccess')}</p>
              ) : (
                <p className="muted small">{t('lgpd.correction.outsideRecord')}</p>
              )}
            </>
          )}

          {mode === 'accept' && r.kind === 'deletion' && (
            <>
              <p className="muted small">{t('lgpd.deletion.hint')}</p>
              <Checkbox label={t('lgpd.deletion.revokeConsents')} checked={deletion.revokeConsents} onCheckedChange={(v) => setDeletion((d) => ({ ...d, revokeConsents: v }))} />
              <Checkbox label={t('lgpd.deletion.archivePatient')} checked={deletion.archivePatient} onCheckedChange={(v) => setDeletion((d) => ({ ...d, archivePatient: v }))} />
            </>
          )}

          {(mode === 'reject' || r.kind === 'deletion') && (
            <Field label={t('lgpd.request.legalBasis')} error={errors.basis} required>
              <Select value={basis} onValueChange={(v) => setBasis(v)} options={basisOptions} />
            </Field>
          )}

          <Field label={t('lgpd.request.response')} hint={mode === 'reject' ? t('lgpd.request.rejectResponseHint') : t('lgpd.request.responseHint')} error={errors.response} required>
            <Textarea value={response} maxLength={2000} rows={4} onChange={(ev) => setResponse(ev.target.value)} />
          </Field>

          {errors.form && (
            <p className="af-error-text" role="alert">
              {errors.form}
            </p>
          )}
          <div className="lgpd-inline">
            <Button variant="ghost" onClick={() => setMode('view')}>
              {t('common.cancel')}
            </Button>
            <Button type="submit" variant={mode === 'reject' ? 'danger' : 'primary'} loading={busy === 'accept' || busy === 'reject'}>
              {mode === 'accept' ? t('lgpd.request.accept') : t('lgpd.request.reject')}
            </Button>
          </div>
        </form>
      )}
      {mode === 'view' && errors.form && (
        <p className="af-error-text" role="alert">
          {errors.form}
        </p>
      )}
    </div>
  );
}

function CorrectionFields({ section, current, draft, onChange }: { section: string; current: NonNullable<RequestDetail['current']>; draft: CorrectionDraft; onChange: (d: CorrectionDraft) => void }) {
  const { t } = useApp();
  const set = (patch: Partial<CorrectionDraft>) => onChange({ ...draft, ...patch });
  return (
    <div className="lgpd-fields">
      <p className="muted small">{t('lgpd.correction.hint')}</p>
      {section === 'identity' && (
        <>
          <Field label={t('lgpd.correction.fullName')}>
            <TextInput value={draft.fullName} maxLength={160} onChange={(e) => set({ fullName: e.target.value })} />
          </Field>
          <Field label={t('lgpd.correction.socialName')}>
            <TextInput value={draft.socialName} maxLength={160} onChange={(e) => set({ socialName: e.target.value })} />
          </Field>
          <Field label={t('lgpd.correction.birthDate')}>
            <TextInput type="date" value={draft.birthDate} onChange={(e) => set({ birthDate: e.target.value })} />
          </Field>
        </>
      )}
      {section === 'address' &&
        ADDRESS_FIELDS.map((k) => (
          <Field key={k} label={t(`lgpd.correction.${k}`)}>
            <TextInput value={draft.address[k]} maxLength={k === 'postalCode' ? 20 : 200} onChange={(e) => set({ address: { ...draft.address, [k]: e.target.value } })} />
          </Field>
        ))}
      {section === 'contact' && (
        <>
          <p className="small">{t('lgpd.correction.contacts')}</p>
          <ul className="lgpd-contacts">
            {current.contacts.map((c) => {
              const removed = draft.removeContactIds.includes(c.id);
              return (
                <li key={c.id} className={removed ? 'lgpd-contacts__removed' : undefined}>
                  <span>{c.value}</span>
                  <Button size="sm" variant="quiet" onClick={() => set({ removeContactIds: removed ? draft.removeContactIds.filter((x) => x !== c.id) : [...draft.removeContactIds, c.id] })}>
                    {removed ? t('lgpd.correction.undoRemove') : t('lgpd.correction.removeContact')}
                  </Button>
                </li>
              );
            })}
          </ul>
          <Field label={t('lgpd.correction.addPhone')}>
            <TextInput type="tel" value={draft.addPhone} maxLength={40} onChange={(e) => set({ addPhone: e.target.value })} />
          </Field>
          <Field label={t('lgpd.correction.addEmail')}>
            <TextInput type="email" value={draft.addEmail} maxLength={254} onChange={(e) => set({ addEmail: e.target.value })} />
          </Field>
        </>
      )}
    </div>
  );
}

