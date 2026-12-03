'use client';

import { ApiError } from '@af/sdk';
import { Button, Checkbox, Field, Pill, RadioCardGroup, SegmentedControl, Skeleton, Textarea, TextInput, useToast } from '@af/ui';
import { useSearchParams } from 'next/navigation';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { RouteSheet, useOverlay } from '@/components/overlay/RouteOverlay';
import { useApi } from '@/lib/api/client';
import { useApp } from '@/lib/app-context';
import { useFmt } from '../founder/shared';
import { answerText } from './answerText';
import { failure } from './errors';
import type { AnamnesisDetail, AnamnesisQuestion, Answer, Answers } from './types';

/**
 * The anamnesis form over the patient record (`/pacientes/<id>/anamnese/<responseId>`):
 * a draft is filled and saved as often as needed, then completed (required answers checked on the
 * server, alerts raised on the patient). A completed set never changes: `?corrigir=1` makes a
 * correction — a new version with the reason, the old one kept (LGPD right to correction).
 */
export function AnamnesisSheet({ mode, patientId, responseId }: { mode: 'intercepted' | 'page'; patientId: string; responseId: string }) {
  const { t } = useApp();
  const params = useSearchParams();
  const p = new URLSearchParams(params.toString());
  const correcting = p.get('corrigir') === '1';
  p.delete('corrigir');
  return (
    <RouteSheet
      mode={mode}
      parentHref={`/pacientes/${patientId}${p.toString() ? `?${p.toString()}` : '?aba=anamnese'}`}
      size="lg"
      title={correcting ? t('patients.anamnesis.correctTitle') : t('patients.tab.anamnese')}
      description={t('patients.anamnesis.sheetHint')}
    >
      <AnamnesisForm responseId={responseId} correcting={correcting} />
    </RouteSheet>
  );
}

const isEmpty = (a: Answer | undefined) => !a || a.value === null || a.value === '' || (Array.isArray(a.value) && a.value.length === 0);
const matches = (when: boolean | string, a: Answer | undefined) =>
  !!a && (Array.isArray(a.value) ? a.value.includes(String(when)) : a.value === when);

function AnamnesisForm({ responseId, correcting }: { responseId: string; correcting: boolean }) {
  const { t, can } = useApp();
  const { call } = useApi();
  const overlay = useOverlay();
  const toast = useToast();
  const fmt = useFmt();
  const [detail, setDetail] = useState<AnamnesisDetail | null>(null);
  const [answers, setAnswers] = useState<Answers>({});
  const [missing, setMissing] = useState<Set<string>>(new Set());
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState<'save' | 'complete' | 'correct' | null>(null);
  const [dirty, setDirty] = useState(false);
  const [failed, setFailed] = useState(false);
  const firstMissing = useRef<string | null>(null);

  const load = useCallback(
    () =>
      call((api) => api.GET('/anamnesis/responses/{responseId}', { params: { path: { responseId } } })).then(
        (d) => {
          setDetail(d);
          setAnswers(d.answers);
        },
        () => setFailed(true),
      ),
    [call, responseId],
  );
  useEffect(() => void load(), [load]);

  const editable = detail ? (detail.status === 'draft' && can('anamnesis.response.write')) || (correcting && detail.status === 'completed' && can('anamnesis.response.correct')) : false;
  const total = useMemo(() => detail?.version.sections.reduce((n, s) => n + s.questions.length, 0) ?? 0, [detail]);
  const answered = useMemo(() => detail?.version.sections.reduce((n, s) => n + s.questions.filter((q) => !isEmpty(answers[q.id])).length, 0) ?? 0, [detail, answers]);

  useEffect(() => {
    if (firstMissing.current) {
      document.getElementById(`q-${firstMissing.current}`)?.scrollIntoView({ block: 'center', behavior: 'smooth' });
      firstMissing.current = null;
    }
  }, [missing]);

  if (failed) return <p>{t('patients.anamnesis.notFound')}</p>;
  if (!detail) return <Skeleton height={420} />;

  const setAnswer = (id: string, next: Answer | null) => {
    setDirty(true);
    setMissing((m) => {
      if (!m.has(id)) return m;
      const n = new Set(m);
      n.delete(id);
      return n;
    });
    setAnswers((prev) => {
      const copy = { ...prev };
      if (next === null) delete copy[id];
      else copy[id] = next;
      return copy;
    });
  };

  const onError = (e: unknown) => {
    if (e instanceof ApiError && e.code === 'validation_failed') {
      const ids = Object.keys(e.fields)
        .filter((k) => k.startsWith('answers.'))
        .map((k) => k.slice(8));
      if (ids.length) {
        firstMissing.current = ids[0]!;
        setMissing(new Set(ids));
        toast.error(t('patients.anamnesis.missing', { n: ids.length }));
        return;
      }
    }
    toast.error(failure(t, e));
  };

  const save = async () => {
    setBusy('save');
    try {
      const d = await call((api) => api.PUT('/anamnesis/responses/{responseId}', { params: { path: { responseId } }, body: { answers, expectedUpdatedAt: detail.updatedAt } }));
      setDetail(d);
      setDirty(false);
      toast.success();
    } catch (e) {
      onError(e);
    } finally {
      setBusy(null);
    }
  };

  const complete = async () => {
    setBusy('complete');
    try {
      const r = await call((api) => api.POST('/anamnesis/responses/{responseId}/complete', { params: { path: { responseId } }, body: { answers } }));
      overlay.closeAfterSave(r.alertsRaised > 0 ? t('patients.anamnesis.completedAlerts', { n: r.alertsRaised }) : t('patients.anamnesis.completed'));
    } catch (e) {
      onError(e);
    } finally {
      setBusy(null);
    }
  };

  const correct = async () => {
    setBusy('correct');
    try {
      await call((api) => api.POST('/anamnesis/responses/{responseId}/correct', { params: { path: { responseId } }, body: { answers, reason: reason.trim() } }));
      overlay.closeAfterSave(t('patients.anamnesis.corrected'));
    } catch (e) {
      onError(e);
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="anamnesis">
      <p className="anamnesis__meta">
        <Pill size="sm" tone={detail.status === 'completed' ? 'ok' : detail.status === 'draft' ? 'warn' : 'line'}>
          {t(`patients.anamnesis.status.${detail.status}`)}
        </Pill>
        <span className="muted small">
          {detail.formName} · v{detail.versionNumber} · {t('patients.anamnesis.progress', { n: answered, total })}
        </span>
      </p>
      {detail.status === 'superseded' && <p className="patient-banner">{t('patients.anamnesis.supersededHint')}</p>}
      {detail.version.sections.map((s) => (
        <fieldset key={s.id} className="anamnesis__section">
          <legend>{s.title}</legend>
          {s.questions.map((q) =>
            editable ? (
              <QuestionInput key={q.id} q={q} answer={answers[q.id]} missing={missing.has(q.id)} onChange={(a) => setAnswer(q.id, a)} />
            ) : (
              <div key={q.id} className="patient-answers__row">
                <dt>{q.label}</dt>
                <dd className={isEmpty(answers[q.id]) ? 'muted' : undefined}>{answerText(t, q, answers[q.id], fmt.date) ?? t('patients.anamnesis.unanswered')}</dd>
              </div>
            ),
          )}
        </fieldset>
      ))}
      {editable && detail.status === 'completed' && (
        <Field label={t('patients.anamnesis.reason')} required hint={t('patients.anamnesis.reasonHint')}>
          <Textarea value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} />
        </Field>
      )}
      {editable && (
        <div className="patients-form__actions anamnesis__actions">
          {detail.status === 'draft' ? (
            <>
              <Button variant="ghost" loading={busy === 'save'} disabled={!dirty || busy !== null} onClick={() => void save()}>
                {t('patients.anamnesis.saveDraft')}
              </Button>
              <Button loading={busy === 'complete'} disabled={busy !== null} onClick={() => void complete()}>
                {t('patients.anamnesis.complete')}
              </Button>
            </>
          ) : (
            <Button loading={busy === 'correct'} disabled={reason.trim().length < 3 || !dirty || busy !== null} onClick={() => void correct()}>
              {t('patients.anamnesis.saveCorrection')}
            </Button>
          )}
        </div>
      )}
    </div>
  );
}

/** One question as the right control: yes/no, choices, text, number or date (+ the details question). */
function QuestionInput({ q, answer, missing, onChange }: { q: AnamnesisQuestion; answer: Answer | undefined; missing: boolean; onChange: (a: Answer | null) => void }) {
  const { t } = useApp();
  const error = missing ? t('patients.err.required') : undefined;
  const details = answer?.details ?? '';
  const withValue = (value: Answer['value']) => onChange(value === null || value === '' ? null : { value, ...(details && q.details && matches(q.details.when, { value }) ? { details } : {}) });
  let control;
  switch (q.kind) {
    case 'yes_no':
      control = (
        <SegmentedControl
          size="sm"
          aria-label={q.label}
          options={[
            { value: 'yes', label: t('patients.anamnesis.yes') },
            { value: 'no', label: t('patients.anamnesis.no') },
          ]}
          value={answer?.value === true ? 'yes' : answer?.value === false ? 'no' : undefined}
          onValueChange={(v) => withValue(v === 'yes')}
        />
      );
      break;
    case 'single':
      control = (
        <RadioCardGroup
          aria-label={q.label}
          options={(q.options ?? []).map((o) => ({ value: o.id, title: o.label }))}
          value={typeof answer?.value === 'string' ? answer.value : undefined}
          onValueChange={(v) => withValue(v)}
        />
      );
      break;
    case 'multi': {
      const picked = Array.isArray(answer?.value) ? answer.value : [];
      control = (
        <div className="anamnesis__choices" role="group" aria-label={q.label}>
          {(q.options ?? []).map((o) => (
            <Checkbox
              key={o.id}
              label={o.label}
              checked={picked.includes(o.id)}
              onCheckedChange={(c) => withValue(c ? [...picked, o.id] : picked.filter((x) => x !== o.id))}
            />
          ))}
        </div>
      );
      break;
    }
    case 'long_text':
      control = <Textarea value={typeof answer?.value === 'string' ? answer.value : ''} onChange={(e) => withValue(e.target.value)} maxLength={4000} />;
      break;
    case 'number':
      control = (
        <TextInput
          type="number"
          inputMode="decimal"
          value={typeof answer?.value === 'number' ? String(answer.value) : ''}
          onChange={(e) => withValue(e.target.value === '' ? null : Number(e.target.value))}
        />
      );
      break;
    case 'date':
      control = <TextInput type="date" value={typeof answer?.value === 'string' ? answer.value : ''} onChange={(e) => withValue(e.target.value)} />;
      break;
    default:
      control = <TextInput value={typeof answer?.value === 'string' ? answer.value : ''} onChange={(e) => withValue(e.target.value)} maxLength={4000} />;
  }
  const showDetails = q.details && matches(q.details.when, answer);
  const grouped = q.kind === 'yes_no' || q.kind === 'single' || q.kind === 'multi';
  return (
    <div id={`q-${q.id}`} className="anamnesis__q" data-missing={missing || undefined}>
      {grouped ? (
        <div className="af-field">
          <p className="af-field__label">
            {q.label}
            {q.required && <span aria-hidden="true"> *</span>}
          </p>
          {control}
          {q.help && <p className="af-field__hint">{q.help}</p>}
          {error && (
            <p className="af-field__error" role="alert">
              {error}
            </p>
          )}
        </div>
      ) : (
        <Field label={q.label} required={q.required} hint={q.help} error={error}>
          {control}
        </Field>
      )}
      {showDetails && answer && (
        <Field label={q.details!.label}>
          <TextInput value={details} onChange={(e) => onChange({ value: answer.value, details: e.target.value })} maxLength={1000} />
        </Field>
      )}
    </div>
  );
}
