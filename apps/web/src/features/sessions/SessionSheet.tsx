'use client';

import { ApiError } from '@af/sdk';
import { Button, EmptyState, Icon, Pill, Skeleton, useToast, type PillTone } from '@af/ui';
import { CheckCircle, Play, Prohibit, XCircle } from '@af/ui/icons';
import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { RouteSheet } from '@/components/overlay/RouteOverlay';
import { useApi } from '@/lib/api/client';
import { useApp } from '@/lib/app-context';
import { lazyView } from '@/lib/lazy';
import { ReasonModal } from '../founder/ReasonModal';
import { useFmt } from '../founder/shared';
import { ChecklistPanel } from './ChecklistPanel';
import { CompleteModal } from './CompleteModal';
import { NEXT_STATUS, checklistRows, missingRequired } from './logic';
import { SafetyCard } from './SafetyCard';
import { sessionFailure } from './errors';
import { PHASES, type ChecklistTemplate, type ClinicalRecord, type Session, type SessionSafety, type SessionStatus } from './types';
import './sessions.css';

const RecordPanel = lazyView(() => import('./RecordPanel').then((m) => m.RecordPanel));
const SessionPhotos = lazyView(() => import('./SessionPhotos').then((m) => m.SessionPhotos));

export const STATUS_TONE: Record<SessionStatus, PillTone> = {
  scheduled: 'line',
  in_progress: 'ink',
  completed: 'ok',
  cancelled: 'neutral',
  no_show: 'warn',
};

/** Everything the session screen shows, loaded together (each block is optional by permission). */
export interface SessionData {
  readonly session: Session;
  readonly safety: SessionSafety | null;
  readonly template: ChecklistTemplate | null;
  readonly records: ClinicalRecord[] | null;
  readonly alerts: { id: string; description: string; severity: string }[] | null;
}

/** Loads the session screen's data; `reload` refreshes after a change. */
export function useSessionData(sessionId: string) {
  const { can } = useApp();
  const { call } = useApi();
  const [data, setData] = useState<SessionData | null>(null);
  const [missing, setMissing] = useState(false);

  const fetchData = useCallback(async (): Promise<SessionData> => {
    const session = await call((api) => api.GET('/sessions/{sessionId}', { params: { path: { sessionId } } }));
    const patientId = session.patient.id;
    const [safety, template, records, patient] = await Promise.all([
      call((api) => api.GET('/sessions/{sessionId}/safety', { params: { path: { sessionId } } })).catch(() => null),
      call((api) => api.GET('/checklist-template', { params: { query: {} } })).catch(() => null),
      can('clinical.record.read')
        ? call((api) => api.GET('/patients/{patientId}/records', { params: { path: { patientId }, query: { sessionId, limit: 20 } } })).then((r) => r.items, () => null)
        : Promise.resolve(null),
      can('patients.alert.read') ? call((api) => api.GET('/patients/{patientId}', { params: { path: { patientId } } })).catch(() => null) : Promise.resolve(null),
    ]);
    return { session, safety, template, records, alerts: patient ? patient.alerts.filter((a) => a.active).map((a) => ({ id: a.id, description: a.description, severity: a.severity })) : null };
  }, [call, can, sessionId]);

  const gone = (e: unknown) => e instanceof ApiError && (e.status === 403 || e.status === 404);
  const reload = useCallback(async () => {
    try {
      const d = await fetchData();
      setData(d);
      return d.session;
    } catch (e) {
      if (gone(e)) setMissing(true);
      throw e;
    }
  }, [fetchData]);

  useEffect(() => {
    let live = true;
    fetchData().then(
      (d) => live && setData(d),
      (e: unknown) => live && gone(e) && setMissing(true),
    );
    return () => {
      live = false;
    };
  }, [fetchData]);

  return { data, missing, reload, setData };
}

/**
 * The session screen over the page it was opened from (agenda, the patient's Sessions tab, a link):
 * status steps, the session's safety (hyaluronidase on hand, alerts, Emergency Assist), the Clinical
 * Checklist before/during/after, the clinical record (draft with products by lot → signature →
 * amendments) and the session's standardized photos.
 */
export function SessionSheet({ mode, sessionId, parentHref }: { mode: 'intercepted' | 'page'; sessionId: string; parentHref?: string }) {
  const { t } = useApp();
  const state = useSessionData(sessionId);
  const s = state.data?.session;
  const parent = parentHref ?? (s ? `/pacientes/${s.patient.id}?aba=sessoes` : '/agenda');
  return (
    <RouteSheet
      mode={mode}
      parentHref={parent}
      size="xl"
      eyebrow={s ? t('sessions.eyebrow', { n: s.number }) : t('sessions.title')}
      title={s ? s.patient.displayName : t('sessions.title')}
      description={s ? <SessionSubtitle session={s} /> : undefined}
      headerAside={s ? <Pill tone={STATUS_TONE[s.status]}>{t(`patients.session.status.${s.status}`)}</Pill> : undefined}
    >
      {state.missing ? (
        <EmptyState size="compact" title={t('sessions.notFound')} description={t('sessions.notFoundHint')} />
      ) : state.data ? (
        <SessionView data={state.data} reload={state.reload} />
      ) : (
        <div className="session-stack" aria-busy="true">
          <Skeleton height={120} />
          <Skeleton height={260} />
        </div>
      )}
    </RouteSheet>
  );
}

function SessionSubtitle({ session: s }: { session: Session }) {
  const { t } = useApp();
  const fmt = useFmt();
  return <>{[fmt.date(s.startsAt), fmt.time(s.startsAt), s.procedureSummary, s.professionalName].filter(Boolean).join(' · ') || t('sessions.title')}</>;
}

function SessionView({ data, reload }: { data: SessionData; reload: () => Promise<Session> }) {
  const { t, can } = useApp();
  const { call } = useApi();
  const toast = useToast();
  const { session: s } = data;
  const [busy, setBusy] = useState<SessionStatus | null>(null);
  const [reasonFor, setReasonFor] = useState<'cancelled' | 'no_show' | null>(null);
  const [completing, setCompleting] = useState(false);
  const canManage = can('clinical.session.manage');
  const next = canManage ? NEXT_STATUS[s.status] : [];

  const setStatus = async (status: Exclude<SessionStatus, 'scheduled'>, reason?: string) => {
    setBusy(status);
    try {
      await call((api) => api.POST('/sessions/{sessionId}/status', { params: { path: { sessionId: s.id } }, body: { status, ...(reason ? { reason } : {}) } }));
      toast.success(t(`sessions.status.done.${status}`));
      await reload();
    } catch (e) {
      toast.error(sessionFailure(t, e));
      throw e;
    } finally {
      setBusy(null);
    }
  };

  const missingAll = data.template ? PHASES.flatMap((p) => missingRequired(checklistRows(data.template!.items, s.checklist, p)).map((r) => ({ ...r, phase: p }))) : [];

  return (
    <div className="session-stack">
      {next.length > 0 && (
        <div className="session-actions" role="group" aria-label={t('sessions.actions')}>
          {next.includes('in_progress') && (
            <Button size="sm" leadingIcon={<Icon icon={Play} />} loading={busy === 'in_progress'} onClick={() => void setStatus('in_progress').catch(() => undefined)}>
              {t('sessions.status.start')}
            </Button>
          )}
          {next.includes('completed') && (
            <Button size="sm" leadingIcon={<Icon icon={CheckCircle} />} loading={busy === 'completed'} onClick={() => (missingAll.length ? setCompleting(true) : void setStatus('completed').catch(() => undefined))}>
              {t('sessions.status.complete')}
            </Button>
          )}
          {next.includes('no_show') && (
            <Button size="sm" variant="ghost" leadingIcon={<Icon icon={Prohibit} />} onClick={() => setReasonFor('no_show')}>
              {t('sessions.status.noShow')}
            </Button>
          )}
          {next.includes('cancelled') && (
            <Button size="sm" variant="quiet" leadingIcon={<Icon icon={XCircle} />} onClick={() => setReasonFor('cancelled')}>
              {t('sessions.status.cancel')}
            </Button>
          )}
        </div>
      )}

      <SafetyCard data={data} />

      {data.template ? (
        <ChecklistPanel session={s} template={data.template} reload={reload} />
      ) : (
        <EmptyState size="compact" title={t('sessions.checklist.unavailable')} />
      )}

      {can('clinical.record.read') && data.records !== null && <RecordPanel data={data} reload={reload} />}

      {can('patients.photo.read') && <SessionPhotos session={s} />}

      <p className="small session-links">
        <Link href={`/pacientes/${s.patient.id}`}>{t('sessions.openPatient')}</Link>
        {can('agenda.appointment.read') ? (
          <>
            {' · '}
            <Link href={`/agenda/consultas/${s.id}`}>{t('sessions.openAppointment')}</Link>
          </>
        ) : null}
      </p>

      <ReasonModal
        open={reasonFor !== null}
        onOpenChange={(o) => !o && setReasonFor(null)}
        title={reasonFor === 'no_show' ? t('sessions.status.noShow') : t('sessions.status.cancel')}
        description={t('sessions.status.reasonHint')}
        confirmLabel={reasonFor === 'no_show' ? t('sessions.status.noShow') : t('sessions.status.cancel')}
        danger
        onConfirm={async (reason) => {
          if (reasonFor) await setStatus(reasonFor, reason);
          setReasonFor(null);
        }}
      />
      <CompleteModal
        open={completing}
        onOpenChange={setCompleting}
        missing={missingAll}
        onConfirm={async () => {
          await setStatus('completed');
          setCompleting(false);
        }}
      />
    </div>
  );
}
