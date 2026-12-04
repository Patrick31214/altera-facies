'use client';

import { Button, Card, EmptyState, Pill, Skeleton, useToast } from '@af/ui';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useEffect, useState } from 'react';
import { useApi } from '@/lib/api/client';
import { useApp } from '@/lib/app-context';
import { useFmt } from '../../founder/shared';
import { answerText } from '../answerText';
import { failure } from '../errors';
import type { PanelProps } from '../PatientRecord';
import type { AnamnesisDetail } from '../types';

/**
 * Anamnesis tab: the current (completed) answers, read only, with the history of versions and
 * corrections. Filling, continuing and correcting open the form over the record.
 */
export function AnamnesisPanel({ patient, anamnesis }: PanelProps) {
  const { t, can } = useApp();
  const { call } = useApi();
  const fmt = useFmt();
  const router = useRouter();
  const params = useSearchParams();
  const toast = useToast();
  const [detail, setDetail] = useState<AnamnesisDetail | null>(null);
  const [busy, setBusy] = useState(false);
  const current = anamnesis?.current ?? null;
  const draft = anamnesis?.draft ?? null;
  const qs = params.toString() ? `?${params.toString()}` : '';
  const sheet = (id: string, extra?: string) => `/pacientes/${patient.id}/anamnese/${id}${qs}${extra ? `${qs ? '&' : '?'}${extra}` : ''}`;

  useEffect(() => {
    if (!current) return;
    let live = true;
    call((api) => api.GET('/anamnesis/responses/{responseId}', { params: { path: { responseId: current.id } } })).then(
      (d) => live && setDetail(d),
      () => live && setDetail(null),
    );
    return () => {
      live = false;
    };
  }, [call, current]);

  const start = async () => {
    setBusy(true);
    try {
      const r = await call((api) => api.POST('/patients/{patientId}/anamnesis', { params: { path: { patientId: patient.id } }, body: {} }));
      router.push(sheet(r.id), { scroll: false });
    } catch (e) {
      toast.error(failure(t, e));
    } finally {
      setBusy(false);
    }
  };

  if (!anamnesis) return <EmptyState size="compact" title={t('patients.anamnesis.noAccess')} />;
  const canWrite = can('anamnesis.response.write') && !patient.archived;

  return (
    <div className="patient-stack">
      <div className="patient-actions-row">
        {draft && canWrite && (
          <Button size="sm" href={sheet(draft.id)}>
            {t('patients.anamnesis.continue')}
          </Button>
        )}
        {!draft && canWrite && (
          <Button size="sm" loading={busy} onClick={() => void start()}>
            {current ? t('patients.anamnesis.update') : t('patients.anamnesis.fill')}
          </Button>
        )}
        {current && can('anamnesis.response.correct') && !patient.archived && (
          <Button size="sm" variant="ghost" href={sheet(current.id, 'corrigir=1')}>
            {t('patients.anamnesis.correct')}
          </Button>
        )}
      </div>

      {!current ? (
        <EmptyState size="compact" title={t('patients.anamnesis.none')} description={draft ? t('patients.anamnesis.draftOpen') : t('patients.anamnesis.noneHint')} />
      ) : !detail || detail.id !== current.id ? (
        <Skeleton height={240} />
      ) : (
        <>
          <p className="muted small">
            {t('patients.anamnesis.completedOn', { date: fmt.date(current.completedAt ?? current.updatedAt), version: current.versionNumber })}
            {current.correctionReason ? ` · ${t('patients.anamnesis.correctedBecause', { reason: current.correctionReason })}` : ''}
          </p>
          {detail.version.sections.map((s) => (
            <Card key={s.id} eyebrow={s.title}>
              <dl className="patient-answers">
                {s.questions.map((q) => {
                  const text = answerText(t, q, detail.answers[q.id], fmt.date);
                  return (
                    <div key={q.id} className="patient-answers__row">
                      <dt>{q.label}</dt>
                      <dd className={text ? undefined : 'muted'}>{text ?? t('patients.anamnesis.unanswered')}</dd>
                    </div>
                  );
                })}
              </dl>
            </Card>
          ))}
        </>
      )}

      {anamnesis.items.length > 0 && (
        <Card eyebrow={t('patients.anamnesis.history')}>
          <ul className="patient-list">
            {anamnesis.items.map((r) => (
              <li key={r.id} className="patient-list__row">
                <Link href={sheet(r.id)} scroll={false}>
                  {r.formName} · v{r.versionNumber}
                </Link>
                <Pill size="sm" tone={r.status === 'completed' ? 'ok' : r.status === 'draft' ? 'warn' : 'line'}>
                  {t(`patients.anamnesis.status.${r.status}`)}
                </Pill>
                <span className="muted small">
                  {fmt.date(r.completedAt ?? r.updatedAt)}
                  {r.source === 'portal' ? ` · ${t('patients.anamnesis.fromPortal')}` : ''}
                </span>
              </li>
            ))}
          </ul>
        </Card>
      )}
    </div>
  );
}
