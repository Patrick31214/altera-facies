'use client';

import { ApiError } from '@af/sdk';
import { Avatar, Button, EmptyState, Pill, PillTabs, PillTabsPanel, Skeleton, TopBar, useToast } from '@af/ui';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ClinicTopActions } from '@/components/shell/ClinicShell';
import { useApi } from '@/lib/api/client';
import { useApp } from '@/lib/app-context';
import { lazyView } from '@/lib/lazy';
import { ReasonModal } from '../founder/ReasonModal';
import { useFmt } from '../founder/shared';
import { failure } from './errors';
import { headerChips } from './chips';
import { SummaryPanel } from './panels/SummaryPanel';
import { PATIENT_TABS, parsePatientTab, type AnamnesisOverview, type Patient, type PatientSession, type PatientTab } from './types';
import './patients.css';

const AnamnesisPanel = lazyView(() => import('./panels/AnamnesisPanel').then((m) => m.AnamnesisPanel));
const SessionsPanel = lazyView(() => import('./panels/SessionsPanel').then((m) => m.SessionsPanel));
const PhotosPanel = lazyView(() => import('./panels/PhotosPanel').then((m) => m.PhotosPanel));
const DocumentsPanel = lazyView(() => import('./panels/DocumentsPanel').then((m) => m.DocumentsPanel));
const FinancePanel = lazyView(() => import('./panels/FinancePanel').then((m) => m.FinancePanel));
const PassportPanel = lazyView(() => import('./panels/PassportPanel').then((m) => m.PassportPanel));

/** What every panel receives: the record, the anamnesis overview and a reload. */
export interface PanelProps {
  readonly patient: Patient;
  readonly anamnesis: AnamnesisOverview | null;
  readonly sessions: PatientSession[] | null;
  readonly reload: () => Promise<void>;
}

/**
 * The patient record (screen 4): who the patient is, what must never be missed (alerts and the
 * anamnesis flags as chips), the next steps (message, booking) and the tabs — summary, anamnesis,
 * sessions, photos and 3D, documents, finance and the Beauty Passport. The tab lives in `?aba=`;
 * every overlay opened from here returns to the same tab.
 */
export function PatientRecord({ patientId }: { patientId: string }) {
  const { t, can } = useApp();
  const { call } = useApi();
  const fmt = useFmt();
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const toast = useToast();
  const tab = parsePatientTab(params.get('aba'));
  const [patient, setPatient] = useState<Patient | null>(null);
  const [anamnesis, setAnamnesis] = useState<AnamnesisOverview | null>(null);
  const [sessions, setSessions] = useState<PatientSession[] | null>(null);
  const [missing, setMissing] = useState(false);
  const [archiving, setArchiving] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const p = await call((api) => api.GET('/patients/{patientId}', { params: { path: { patientId } } }));
      setPatient(p);
    } catch (e) {
      if (e instanceof ApiError && (e.status === 403 || e.status === 404)) setMissing(true);
      return;
    }
    // Each block is optional: a person without that permission simply does not see it.
    await Promise.all([
      call((api) => api.GET('/patients/{patientId}/anamnesis', { params: { path: { patientId }, query: { limit: 20 } } })).then(setAnamnesis, () => setAnamnesis(null)),
      call((api) => api.GET('/patients/{patientId}/sessions', { params: { path: { patientId }, query: { limit: 30 } } })).then(
        (r) => setSessions(r.items),
        () => setSessions(null),
      ),
    ]);
  }, [call, patientId]);

  // Load once, then again whenever an overlay over the record closes (edit, anamnesis).
  const own = pathname === `/pacientes/${patientId}`;
  const loaded = useRef(false);
  useEffect(() => {
    if (loaded.current && !own) return;
    loaded.current = true;
    void load();
  }, [load, own]);

  const setTab = (next: string) => {
    const p = new URLSearchParams(params.toString());
    if (next === 'resumo') p.delete('aba');
    else p.set('aba', next);
    router.replace(`/pacientes/${patientId}${p.toString() ? `?${p.toString()}` : ''}`, { scroll: false });
  };

  const message = async () => {
    setBusy('message');
    try {
      const c = await call((api) => api.POST('/messaging/conversations', { body: { patientId } }));
      router.push(`/mensagens/${c.id}`);
    } catch (e) {
      toast.error(failure(t, e));
      setBusy(null);
    }
  };

  const restore = async () => {
    setBusy('restore');
    try {
      await call((api) => api.POST('/patients/{patientId}/restore', { params: { path: { patientId } }, body: {} }));
      toast.success(t('patients.archive.restored'));
      await load();
    } catch (e) {
      toast.error(failure(t, e));
    } finally {
      setBusy(null);
    }
  };

  const back = (
    <Button href="/pacientes" variant="ghost" size="sm">
      {t('patients.back')}
    </Button>
  );

  if (missing) {
    return (
      <div className="page">
        <TopBar title={t('patients.title')} actions={<ClinicTopActions />} />
        <EmptyState size="roomy" title={t('patients.record.notFound')} description={t('patients.record.notFoundHint')} action={back} />
      </div>
    );
  }
  if (!patient) {
    return (
      <div className="page">
        <TopBar title={t('patients.title')} actions={<ClinicTopActions />} />
        <Skeleton height={140} />
        <Skeleton height={320} />
      </div>
    );
  }

  const chips = headerChips(t, patient, anamnesis, can('patients.consent.read'));
  const qs = params.toString() ? `?${params.toString()}` : '';
  const sessionsDone = sessions?.filter((s) => s.status === 'completed').length ?? null;
  const props: PanelProps = { patient, anamnesis, sessions, reload: load };

  return (
    <div className="page patient">
      <TopBar title={patient.displayName} actions={<ClinicTopActions />} />
      {patient.archived && (
        <p className="patient-banner" role="status">
          <span>{t('patients.archive.banner')}</span>
          {can('patients.patient.archive') && (
            <Button size="sm" variant="ghost" loading={busy === 'restore'} onClick={() => void restore()}>
              {t('patients.archive.restore')}
            </Button>
          )}
        </p>
      )}
      <section className="patient-head" aria-label={t('patients.record.identity')}>
        <Avatar name={patient.displayName} size="xl" ring />
        <div className="patient-head__who">
          <h2 className="patient-head__name">{patient.displayName}</h2>
          {patient.socialName && <p className="muted small">{t('patients.record.civilName', { name: patient.fullName })}</p>}
          <p className="muted small">
            {[
              patient.age !== null ? t('patients.age', { n: patient.age }) : null,
              t('patients.record.since', { date: fmt.date(patient.createdAt) }),
              t('patients.recordNumber', { n: patient.recordNumber }),
              sessionsDone !== null ? t('patients.record.sessions', { n: sessionsDone }) : null,
              patient.nextVisitAt ? t('patients.record.next', { date: fmt.dateTime(patient.nextVisitAt) }) : null,
            ]
              .filter(Boolean)
              .join(' · ')}
          </p>
          <ul className="patient-chips" aria-label={t('patients.record.chips')}>
            {chips.map((c) => (
              <li key={c.key}>
                <Pill size="sm" tone={c.tone} dot>
                  {c.label}
                </Pill>
              </li>
            ))}
          </ul>
        </div>
        <div className="patient-head__actions">
          {can('messaging.conversation.reply') && (
            <Button size="sm" variant="ghost" loading={busy === 'message'} onClick={() => void message()}>
              {t('patients.action.message')}
            </Button>
          )}
          {can('patients.patient.update') && !patient.archived && (
            <Button size="sm" variant="ghost" href={`/pacientes/${patientId}/editar${qs}`}>
              {t('patients.action.edit')}
            </Button>
          )}
          {/* Build 2 · Beauty Plan: a new plan over the record */}
          {can('plans.plan.write') && !patient.archived && (
            <Button size="sm" variant="ghost" href={`/pacientes/${patientId}/planos/novo`}>
              {t('beautyPlan.action.headerButton')}
            </Button>
          )}
          {can('agenda.appointment.book') && !patient.archived && (
            <Button size="sm" href={`/agenda/nova?paciente=${patientId}`}>
              {t('patients.action.book')}
            </Button>
          )}
          {can('patients.patient.archive') && !patient.archived && (
            <Button size="sm" variant="ghost" onClick={() => setArchiving(true)}>
              {t('patients.action.archive')}
            </Button>
          )}
        </div>
      </section>

      <PillTabs
        aria-label={t('patients.record.tabs')}
        value={tab}
        onValueChange={setTab}
        items={PATIENT_TABS.map((k) => ({ value: k, label: t(`patients.tab.${k}`) }))}
      >
        {PATIENT_TABS.map((k) => (
          <PillTabsPanel key={k} value={k}>
            {k === tab && <Panel tab={k} {...props} />}
          </PillTabsPanel>
        ))}
      </PillTabs>

      <ReasonModal
        open={archiving}
        onOpenChange={setArchiving}
        title={t('patients.archive.title')}
        description={t('patients.archive.description')}
        confirmLabel={t('patients.action.archive')}
        danger
        onConfirm={async (reason) => {
          await call((api) => api.POST('/patients/{patientId}/archive', { params: { path: { patientId } }, body: { reason } }));
          toast.success(t('patients.archive.done'));
          await load();
        }}
      />
    </div>
  );
}

function Panel({ tab, ...props }: PanelProps & { tab: PatientTab }) {
  switch (tab) {
    case 'resumo':
      return <SummaryPanel {...props} />;
    case 'anamnese':
      return <AnamnesisPanel {...props} />;
    case 'sessoes':
      return <SessionsPanel {...props} />;
    case 'fotos':
      return <PhotosPanel {...props} />;
    case 'documentos':
      return <DocumentsPanel {...props} />;
    case 'financeiro':
      return <FinancePanel {...props} />;
    case 'passaporte':
      return <PassportPanel {...props} />;
  }
}
