'use client';

import { Button, Checkbox, EmptyState, Field, NumberInput, SearchField, Select, Textarea, TextInput } from '@af/ui';
import { Plus, Trash, WarningCircle } from '@phosphor-icons/react';
import { ApiError, type paths } from '@af/sdk';
import { useEffect, useMemo, useState } from 'react';
import { RouteSheet, useOverlay } from '@/components/overlay/RouteOverlay';
import { useApi } from '@/lib/api/client';
import { useApp } from '@/lib/app-context';
import type { MessageKey } from '@/i18n';
import { regionLabel, totalsOf, type Dictation, type Draft } from './VoiceClinic';
import { REGION_IDS } from './regions';
import './voice.css';

type Application = Draft['applications'][number];
type Alert = paths['/patients/{patientId}/alerts']['get']['responses']['200']['content']['application/json']['items'][number];
const KINDS = ['toxin', 'filler', 'biostimulator', 'hyaluronidase', 'other'] as const;
const SIDES = ['midline', 'bilateral', 'left', 'right'] as const;

const emptyDraft = (d: Dictation): Draft => ({
  patientId: d.patientId,
  sessionId: d.sessionId,
  transcript: d.transcript,
  applications: [],
  intercurrences: null,
  returnDate: null,
  returnInDays: null,
  notes: null,
  unparsedFragments: [],
  warnings: [],
});

const newApplication = (): Application => ({ id: crypto.randomUUID(), productKind: 'toxin', productName: null, region: { id: 'glabella', side: 'midline' }, quantity: { value: 0, unit: 'U' }, lot: null, depth: null, technique: null });

/**
 * "Revisar e confirmar" (screen 8): the professional checks and fixes every field of the draft; then
 * the record is saved as a DRAFT record (never signed here). A draft the AI structured is confirmed
 * through its AI proposal (`records.create`), run as the confirming person.
 */
export function ReviewSheet({ mode, dictationId, parentHref }: { mode: 'intercepted' | 'page'; dictationId: string; parentHref: string }) {
  const { t } = useApp();
  const { call } = useApi();
  const [dictation, setDictation] = useState<Dictation | null | undefined>(undefined);
  useEffect(() => {
    void call((api) => api.GET('/voice/dictations/{dictationId}', { params: { path: { dictationId } } })).then(setDictation, () => setDictation(null));
  }, [call, dictationId]);
  if (dictation === undefined) return null;
  return (
    <RouteSheet mode={mode} parentHref={parentHref} size="lg" eyebrow={t('voice.title')} title={t('voice.reviewTitle')} description={t('voice.reviewHint')}>
      {dictation ? <ReviewForm dictation={dictation} /> : <EmptyState title={t('voice.notFound')} />}
    </RouteSheet>
  );
}

function ReviewForm({ dictation }: { dictation: Dictation }) {
  const { t, locale } = useApp();
  const { call } = useApi();
  const overlay = useOverlay();
  const fromAi = dictation.draft !== null;
  const [draft, setDraft] = useState<Draft>(() => dictation.draft ?? emptyDraft(dictation));
  const [patient, setPatient] = useState<{ id: string; name: string } | null>(dictation.patientId ? { id: dictation.patientId, name: '' } : null);
  const [q, setQ] = useState('');
  const [found, setFound] = useState<{ id: string; displayName: string }[]>([]);
  const [alerts, setAlerts] = useState<Alert[]>([]);
  const [acknowledged, setAcknowledged] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [fields, setFields] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const fmtNum = new Intl.NumberFormat(locale, { maximumFractionDigits: 2 });
  const totals = useMemo(() => totalsOf(draft), [draft]);

  useEffect(() => {
    if (q.trim().length < 2) return;
    const handle = window.setTimeout(() => {
      void call((api) => api.GET('/patients', { params: { query: { q: q.trim(), limit: 8 } } })).then(
        (r) => setFound(r.items.map((p) => ({ id: p.id, displayName: p.displayName }))),
        () => setFound([]),
      );
    }, 250);
    return () => window.clearTimeout(handle);
  }, [q, call]);

  const setApp = (i: number, patch: Partial<Application>) => setDraft((d) => ({ ...d, applications: d.applications.map((a, j) => (j === i ? { ...a, ...patch } : a)), warnings: d.warnings.filter((w) => w.applicationId !== d.applications[i]?.id) }));
  const warningsOf = (id: string) => draft.warnings.filter((w) => w.applicationId === id);
  const incomplete = draft.applications.some((a) => a.quantity.value <= 0 || !REGION_IDS.has(a.region.id)) || (!patient && !draft.sessionId);

  const confirm = async () => {
    setBusy(true);
    setError(null);
    setFields({});
    const input = {
      ...draft,
      patientId: draft.sessionId ? null : (patient?.id ?? null),
      applications: draft.applications.map((a) => ({ ...a, lot: a.lot?.code?.trim() ? { ...a.lot, code: a.lot.code.trim() } : null })),
      warnings: [],
      acknowledgedAlertIds: acknowledged,
    };
    try {
      let recordId: string;
      if (fromAi) {
        // The AI's draft, as fixed by the person, is confirmed through its proposal (law 8).
        const proposal = await call((api) => api.POST('/ai/proposals', { body: { actionId: 'records.create', input, rationale: 'voice_clinic.dictation' } }));
        const done = await call((api) => api.POST('/ai/proposals/{proposalId}/confirm', { params: { path: { proposalId: proposal.id } }, body: {} }));
        if (done.status !== 'executed') {
          if (done.errorCode === 'acknowledgement_required' && (patient?.id ?? draft.patientId)) {
            const pid = (patient?.id ?? draft.patientId)!;
            setAlerts((await call((api) => api.GET('/patients/{patientId}/alerts', { params: { path: { patientId: pid } } }))).items.filter((a) => a.active));
            setError(t('voice.ackRequired'));
          } else setError(t('voice.confirmFailed', { code: done.errorCode ?? '' }));
          return;
        }
        recordId = (done.result as { recordId: string }).recordId;
      } else {
        const r = await call((api) => api.POST('/records', { body: input }));
        recordId = r.recordId;
      }
      await call((api) => api.PATCH('/voice/dictations/{dictationId}', { params: { path: { dictationId: dictation.id } }, body: { recordId } }));
      overlay.closeAfterSave(t('voice.recordSaved'));
    } catch (e) {
      if (e instanceof ApiError) {
        if (e.code === 'acknowledgement_required') setAlerts(((e.details.alerts as Alert[] | undefined) ?? []).filter(Boolean));
        setFields(e.fields);
        setError(e.message);
      } else setError(t('common.errorGeneric'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="vc-review">
      {error && (
        <p className="vc-error" role="alert">
          <WarningCircle aria-hidden /> {error}
        </p>
      )}
      {!draft.sessionId && (
        <Field label={t('voice.patient')} hint={patient ? undefined : t('voice.patientHint')} error={fields.patientId ? t('voice.patientRequired') : undefined}>
          {patient ? (
            <div className="vc-actions">
              <strong>{patient.name || t('voice.patientLinked')}</strong>
              <Button size="sm" variant="quiet" onClick={() => setPatient(null)}>
                {t('voice.changePatient')}
              </Button>
            </div>
          ) : (
            <>
              <SearchField value={q} onValueChange={setQ} aria-label={t('voice.patient')} placeholder={t('voice.searchPatient')} />
              <ul className="vc-found">
                {(q.trim().length >= 2 ? found : []).map((p) => (
                  <li key={p.id}>
                    <Button size="sm" variant="ghost" onClick={() => setPatient({ id: p.id, name: p.displayName })}>
                      {p.displayName}
                    </Button>
                  </li>
                ))}
              </ul>
            </>
          )}
        </Field>
      )}

      <fieldset className="vc-apps">
        <legend>{t('voice.applications')}</legend>
        {draft.applications.length === 0 && <p className="vc-muted">{t('voice.noApplications')}</p>}
        {draft.applications.map((a, i) => (
          <div key={a.id} className="vc-app" data-warn={warningsOf(a.id).length > 0 || undefined}>
            <div className="vc-app__grid">
              <Field label={t('voice.product')}>
                <Select value={a.productKind} onValueChange={(v) => setApp(i, { productKind: v })} options={KINDS.map((k) => ({ value: k, label: t(`voice.kind.${k}` as MessageKey) }))} />
              </Field>
              <Field label={t('voice.region')}>
                <Select value={REGION_IDS.has(a.region.id) ? a.region.id : ''} onValueChange={(v) => setApp(i, { region: { ...a.region, id: v } })} options={[...REGION_IDS].map((id) => ({ value: id, label: regionLabel({ id, side: 'midline' }, t) }))} />
              </Field>
              <Field label={t('voice.side')}>
                <Select value={a.region.side} onValueChange={(v) => setApp(i, { region: { ...a.region, side: v } })} options={SIDES.map((s) => ({ value: s, label: t(`voice.side.${s}` as MessageKey) }))} />
              </Field>
              <Field label={t('voice.quantity')} error={fields[`applications.${i}.quantity.value`]}>
                <NumberInput value={a.quantity.value || null} onValueChange={(v) => setApp(i, { quantity: { ...a.quantity, value: v ?? 0 } })} min={0} decimals={2} />
              </Field>
              <Field label={t('voice.unit')}>
                <Select value={a.quantity.unit} onValueChange={(v) => setApp(i, { quantity: { ...a.quantity, unit: v } })} options={[{ value: 'U', label: 'U' }, { value: 'ml', label: 'ml' }, { value: 'vial', label: t('voice.unitVial') }]} />
              </Field>
              <Field label={t('voice.lot')} error={fields[`applications.${a.id}.lot`] ? t(`voice.warning.${fields[`applications.${a.id}.lot`]}` as MessageKey) : undefined}>
                <TextInput value={a.lot?.code ?? ''} onChange={(e) => setApp(i, { lot: e.target.value ? { code: e.target.value } : null })} maxLength={80} />
              </Field>
            </div>
            {warningsOf(a.id).map((w) => (
              <p key={w.code} className="vc-warn">
                <WarningCircle aria-hidden /> {t(`voice.warning.${w.code}` as MessageKey)}
                {w.detail ? ` (${w.detail})` : ''}
              </p>
            ))}
            <Button size="sm" variant="quiet" leadingIcon={<Trash aria-hidden />} onClick={() => setDraft((d) => ({ ...d, applications: d.applications.filter((x) => x.id !== a.id), warnings: d.warnings.filter((w) => w.applicationId !== a.id) }))}>
              {t('voice.removeApplication')}
            </Button>
          </div>
        ))}
        <Button size="sm" variant="ghost" leadingIcon={<Plus aria-hidden />} onClick={() => setDraft((d) => ({ ...d, applications: [...d.applications, newApplication()] }))}>
          {t('voice.addApplication')}
        </Button>
      </fieldset>

      <Field label={t('voice.intercurrences')} hint={t('voice.intercurrencesHint')}>
        <TextInput
          value={draft.intercurrences?.join('; ') ?? ''}
          placeholder={draft.intercurrences && draft.intercurrences.length === 0 ? t('voice.none') : ''}
          onChange={(e) => setDraft((d) => ({ ...d, intercurrences: e.target.value.trim() ? e.target.value.split(';').map((x) => x.trim()).filter(Boolean) : [] }))}
        />
      </Field>
      <Field label={t('voice.returnInDays')} optional>
        <NumberInput value={draft.returnInDays ?? null} onValueChange={(v) => setDraft((d) => ({ ...d, returnInDays: v === null ? null : Math.round(v), returnDate: null, warnings: d.warnings.filter((w) => w.code !== 'return_date_missing') }))} min={0} max={730} decimals={0} />
      </Field>
      <Field label={t('voice.notes')} optional>
        <Textarea value={draft.notes ?? ''} onChange={(e) => setDraft((d) => ({ ...d, notes: e.target.value || null }))} rows={3} maxLength={10_000} />
      </Field>
      {draft.unparsedFragments.length > 0 && (
        <p className="vc-muted">
          {t('voice.unparsed')}: {draft.unparsedFragments.join(' · ')}
        </p>
      )}

      {alerts.length > 0 && (
        <fieldset className="vc-alerts">
          <legend>{t('voice.alerts')}</legend>
          {alerts.map((a) => (
            <Checkbox key={a.id} checked={acknowledged.includes(a.id)} onCheckedChange={(on) => setAcknowledged((xs) => (on ? [...xs, a.id] : xs.filter((x) => x !== a.id)))} label={a.description} />
          ))}
        </fieldset>
      )}

      {totals.length > 0 && <p className="vc-effects">{t('voice.effects', { stock: totals.map(([unit, n]) => `−${fmtNum.format(n)} ${unit}`).join(' · ') })}</p>}
      <div className="vc-actions vc-actions--end">
        <Button loading={busy} disabled={incomplete || (draft.applications.length === 0 && !draft.notes?.trim())} onClick={() => void confirm()}>
          {t('voice.confirmSave')}
        </Button>
      </div>
      <p className="vc-disclaimer">{t('voice.draftNotSigned')}</p>
    </div>
  );
}
