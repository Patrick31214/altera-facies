'use client';

import { uuidv7, sendOrQueue } from '@af/pwa';
import { usePwa } from '@af/pwa/react';
import { Button, Field, NumberInput, Select, Sheet, Textarea, Theme, useToast } from '@af/ui';
import { ArrowLeft, CaretRight, Camera, Check, NotePencil, Phone, PhoneCall, Siren, StopCircle } from '@phosphor-icons/react';
import { useSearchParams } from 'next/navigation';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useApp } from '@/lib/app-context';
import { csrfCookie, uploadBlob } from '../voice/upload';
import { pushUrl } from './EmergencyAssist';
import { describeError } from './errors';
import {
  elapsedSince,
  formatElapsed,
  headersFor,
  isoNow,
  readIncident,
  retryEarlyFailures,
  saveIncident,
  sendEvents,
  sendHeader,
  stepState,
  type AppContact,
  type AppLot,
  type AppProtocol,
  type EventKind,
  type LocalDose,
  type LocalEvent,
  type LocalIncident,
  type Step,
  type Tenant,
} from './data';

interface ServerIncident {
  id: string;
  clinicId: string;
  sessionId: string | null;
  patientId: string | null;
  patientName: string | null;
  protocolId: string;
  protocolVersion: string;
  startedAt: string;
  startedBy: string;
  context: string | null;
  status: 'open' | 'closed';
  acknowledgedAt: string | null;
  acknowledgedByName: string | null;
  outcome: string | null;
  protocol: { title: string; versionId: string; steps: Step[] };
  events: { id: string; kind: string; stepId: string | null; occurredAt: string; elapsedSeconds: number; note: string | null; recordedByName: string | null; dose: (LocalDose & { stock: string; reason: string | null }) | null; contact: { name: string } | null }[];
}

/** The running incident (screen 9): elapsed time, the protocol's steps, doses, calls — offline. */
export function IncidentRunner({ tenant, incidentId, contacts, lots, protocols, onChanged }: { tenant: Tenant; incidentId: string; contacts: AppContact[]; lots: AppLot[]; protocols: AppProtocol[]; onChanged: () => void }) {
  const { t, locale, can } = useApp();
  const toast = useToast();
  const { online, outbox, flush } = usePwa();
  const params = useSearchParams();
  const panel = params.get('passo');
  const action = params.get('acao');
  const [incident, setIncident] = useState<LocalIncident | null | undefined>(undefined);
  const [server, setServer] = useState<ServerIncident | null>(null);
  const [now, setNow] = useState(() => Date.now());

  // The local copy first (works offline); the server's view when online (other devices, responders).
  useEffect(() => {
    let alive = true;
    void (async () => {
      const mine = await readIncident(tenant, incidentId);
      if (alive && mine) setIncident(mine);
      if (!navigator.onLine) {
        if (alive && !mine) setIncident(null);
        return;
      }
      try {
        const res = await fetch(`/v1/emergency/incidents/${incidentId}`, { headers: headersFor(tenant), credentials: 'same-origin' });
        if (!res.ok || res.headers.get('x-af-offline') === '1') {
          if (alive && !mine) setIncident(null);
          return;
        }
        const s = (await res.json()) as ServerIncident;
        if (!alive) return;
        setServer(s);
        if (!mine) {
          const protocol = protocols.find((p) => p.id === s.protocolId && p.version === s.protocolVersion) ?? {
            id: s.protocolId,
            title: s.protocol.title,
            version: s.protocolVersion,
            approvedBy: null,
            updatedAt: s.startedAt,
            steps: s.protocol.steps,
            versionId: s.protocol.versionId,
            summary: null,
            references: null,
            templateKey: null,
            contentHash: '',
          };
          const fromServer: LocalIncident = {
            id: s.id,
            orgId: tenant.orgId,
            clinicId: s.clinicId,
            protocol,
            patientId: s.patientId,
            sessionId: s.sessionId,
            context: s.context,
            startedAt: s.startedAt,
            startedBy: s.startedBy,
            headerState: 'sent',
            status: s.status,
            events: s.events
              .filter((e) => e.kind !== 'escalated' && e.kind !== 'acknowledged')
              .map((e) => ({ id: e.id, kind: e.kind as EventKind, stepId: e.stepId, occurredAt: e.occurredAt, elapsedSeconds: e.elapsedSeconds, note: e.note, dose: e.dose, state: 'sent' as const })),
          };
          setIncident(await saveIncident(tenant, fromServer));
        }
      } catch {
        if (alive && !mine) setIncident(null);
      }
    })();
    return () => {
      alive = false;
    };
  }, [tenant, incidentId, protocols]);

  useEffect(() => {
    if (incident?.status !== 'open') return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [incident?.status]);

  const pending = outbox.filter((e) => e.link === `/emergencia?intercorrencia=${incidentId}` && e.state === 'pending').length;
  const failed = outbox.filter((e) => e.link === `/emergencia?intercorrencia=${incidentId}` && e.state === 'failed').length;

  // Entries that failed only because they arrived too early are sent again, in order.
  useEffect(() => {
    if (!online || failed === 0) return;
    const timer = window.setTimeout(() => {
      void retryEarlyFailures(incidentId).then((n) => (n > 0 ? flush() : undefined));
    }, 1500);
    return () => window.clearTimeout(timer);
  }, [online, failed, incidentId, flush]);

  const record = useCallback(
    async (kind: EventKind, extra: { stepId?: string | null; note?: string | null; dose?: LocalDose | null; objectId?: string | null; contactId?: string | null } = {}) => {
      if (!incident) return;
      const at = Date.now();
      const event: LocalEvent = {
        id: uuidv7(at),
        kind,
        stepId: extra.stepId ?? null,
        occurredAt: isoNow(at),
        elapsedSeconds: elapsedSince(incident.startedAt, at),
        note: extra.note?.trim() || null,
        dose: extra.dose ?? null,
        objectId: extra.objectId ?? null,
        contactId: extra.contactId ?? null,
        state: 'queued',
      };
      const next: LocalIncident = { ...incident, events: [...incident.events, event], status: kind === 'ended' ? 'closed' : incident.status };
      setIncident(next);
      await saveIncident(tenant, next);
      try {
        // The header first if it never reached the server (a start made offline that failed before queueing).
        if (next.headerState !== 'sent' && !outbox.some((e) => e.url === `/v1/incidents/${next.id}`)) {
          const h = await sendHeader(tenant, next, t('emergency.outbox.start', { title: next.protocol.title }));
          next.headerState = h.status === 'sent' ? 'sent' : 'queued';
        }
        const r = await sendEvents(tenant, next.id, [event], t('emergency.outbox.event'));
        if (r.status === 'sent') event.state = 'sent';
        await saveIncident(tenant, next);
      } catch (error) {
        toast.error(await describeError(error, t));
      }
      onChanged();
    },
    [incident, tenant, t, toast, outbox, onChanged],
  );

  if (incident === undefined) return <div className="em-runner em-runner--loading" aria-busy="true" />;
  if (incident === null)
    return (
      <div className="em-home">
        <p>{t('emergency.incidentNotHere')}</p>
        <Button variant="ghost" onClick={() => pushUrl('/emergencia')} leadingIcon={<ArrowLeft aria-hidden />}>
          {t('emergency.backToProtocols')}
        </Button>
      </div>
    );

  const steps = incident.protocol.steps;
  const state = stepState(incident.events);
  const elapsed = incident.status === 'open' ? elapsedSince(incident.startedAt, now) : (incident.events.at(-1)?.elapsedSeconds ?? 0);
  const primary = contacts.find((c) => c.isPrimary) ?? contacts[0];
  const fmtTime = new Intl.DateTimeFormat(locale, { timeStyle: 'short' });
  const lotSummary = summariseLots(lots, t, locale);
  const lastDose = [...incident.events].reverse().find((e) => e.kind === 'dose_given');
  const stepUrl = (id: string) => `/emergencia?intercorrencia=${incident.id}&passo=${encodeURIComponent(id)}`;
  const actionUrl = (a: string) => `/emergencia?intercorrencia=${incident.id}&acao=${a}`;
  const isOpen = incident.status === 'open';
  const canRespond = can('emergency.incident.respond');
  const subtitle = [server?.patientName, incident.context].filter(Boolean).join(' · ');

  const subtitleOf = (s: Step, i: number) => {
    const st = state.get(s.id);
    if (st?.done) return t('emergency.stepDone', { time: fmtTime.format(new Date(st.at)) });
    if (s.kind === 'stock_check') return lotSummary ?? s.detail ?? '';
    if (s.kind === 'referral_call' && primary) return `${primary.name} · ${primary.role}`;
    if (s.kind === 'protocol_review') return s.detail ?? t('emergency.openStepByStep');
    void i;
    return s.detail ?? '';
  };

  const onStep = (s: Step) => {
    if (!isOpen) return pushUrl(stepUrl(s.id));
    if (s.kind === 'action' && !s.instructions.length && !s.records) {
      void record(state.get(s.id)?.done ? 'step_reopened' : 'step_completed', { stepId: s.id });
      return;
    }
    pushUrl(stepUrl(s.id));
  };

  const call = (c: AppContact) => {
    void record('call_started', { stepId: steps.find((s) => s.kind === 'referral_call')?.id ?? null, contactId: c.id });
    window.location.href = `tel:${c.phone}`;
  };

  const openStep = steps.find((s) => s.id === panel);

  return (
    <Theme theme="theatre">
      <div className="em-runner" data-state={incident.status}>
        <header className="em-runner__head">
          <button type="button" className="em-runner__back" onClick={() => pushUrl('/emergencia')} aria-label={t('emergency.backToProtocols')}>
            <ArrowLeft aria-hidden />
          </button>
          <Siren aria-hidden size={26} weight="light" />
          <div>
            <h1 className="em-runner__title">{t('emergency.title')}</h1>
            <p className="em-runner__subtitle">{subtitle || incident.protocol.title}</p>
          </div>
        </header>

        <div className="em-timer" role="timer" aria-live="off">
          <span className="em-timer__label">{t('emergency.elapsed')}</span>
          <span className="em-timer__value">{formatElapsed(elapsed)}</span>
        </div>

        <p className="em-sync" role="status" aria-live="polite" data-tone={failed ? 'err' : pending || !online ? 'warn' : 'ok'}>
          {failed ? t('emergency.syncFailed', { n: failed }) : pending ? t('emergency.syncPending', { n: pending }) : !online ? t('emergency.offlineRecording') : t('emergency.synced')}
        </p>

        {server && canRespond && server.startedBy !== tenant.userId && !server.acknowledgedAt && isOpen && (
          <Button
            variant="nacre"
            fullWidth
            onClick={() =>
              void fetch(`/v1/emergency/incidents/${incident.id}/acknowledge`, { method: 'POST', credentials: 'same-origin', headers: { ...headersFor(tenant), 'content-type': 'application/json' }, body: '{}' }).then(async (r) => {
                if (r.ok) {
                  setServer((await r.json()) as ServerIncident);
                  toast.success(t('emergency.acknowledged'));
                } else toast.error(await describeError(Object.assign(new Error(), { response: r }), t));
              })
            }
          >
            {t('emergency.acknowledge')}
          </Button>
        )}
        {server?.acknowledgedByName && <p className="em-runner__ack">{t('emergency.acknowledgedBy', { name: server.acknowledgedByName })}</p>}

        <ol className="em-steps" aria-label={incident.protocol.title}>
          {steps.map((s, i) => {
            const done = state.get(s.id)?.done ?? false;
            return (
              <li key={s.id}>
                <button type="button" className="em-step" data-done={done || undefined} data-critical={s.critical || undefined} onClick={() => onStep(s)} aria-pressed={s.kind === 'action' ? done : undefined}>
                  <span className="em-step__num" aria-hidden>
                    {done ? <Check size={14} weight="bold" /> : i + 1}
                  </span>
                  <span className="em-step__body">
                    <span className="em-step__title">{s.title}</span>
                    <span className="em-step__detail">{subtitleOf(s, i)}</span>
                  </span>
                  {s.kind === 'referral_call' ? <PhoneCall aria-hidden className="em-step__aside" /> : s.kind === 'protocol_review' ? <CaretRight aria-hidden className="em-step__aside" /> : null}
                </button>
              </li>
            );
          })}
        </ol>

        {isOpen && primary && (
          <Button variant="danger" size="md" fullWidth leadingIcon={<Phone aria-hidden />} onClick={() => call(primary)}>
            {t('emergency.callNow')}
          </Button>
        )}

        <div className="em-runner__tools">
          {isOpen && (
            <>
              <Button variant="ghost" size="sm" leadingIcon={<NotePencil aria-hidden />} onClick={() => pushUrl(actionUrl('nota'))}>
                {t('emergency.addNote')}
              </Button>
              <Button variant="ghost" size="sm" leadingIcon={<StopCircle aria-hidden />} onClick={() => pushUrl(actionUrl('encerrar'))}>
                {t('emergency.end')}
              </Button>
            </>
          )}
        </div>

        <Timeline incident={incident} lastDose={lastDose} />

        <p className="em-disclaimer em-disclaimer--theatre">{t('emergency.disclaimer')}</p>

        {openStep && (
          <StepSheet
            step={openStep}
            incident={incident}
            done={state.get(openStep.id)?.done ?? false}
            lots={lots}
            contacts={contacts}
            online={online}
            tenant={tenant}
            onRecord={record}
            onCall={call}
          />
        )}
        {action === 'nota' && <NoteSheet onSave={(note) => record('note', { note })} />}
        {action === 'encerrar' && <EndSheet tenant={tenant} incident={incident} onEnd={record} />}
      </div>
    </Theme>
  );
}

function summariseLots(lots: AppLot[], t: ReturnType<typeof useApp>['t'], locale: string): string | null {
  if (!lots.length) return null;
  const first = [...lots].sort((a, b) => a.expiresAt.localeCompare(b.expiresAt))[0]!;
  const packages = lots.reduce((n, l) => n + l.packages, 0);
  const exp = new Intl.DateTimeFormat(locale, { month: '2-digit', year: 'numeric' }).format(new Date(first.expiresAt));
  return [t('emergency.packages', { n: packages }), first.location, t('emergency.expires', { date: exp })].filter(Boolean).join(' · ');
}

function closeSheet() {
  window.history.back();
}

function Timeline({ incident, lastDose }: { incident: LocalIncident; lastDose: LocalEvent | undefined }) {
  const { t, locale } = useApp();
  const fmt = new Intl.DateTimeFormat(locale, { timeStyle: 'medium' });
  const label = (e: LocalEvent) => {
    const step = incident.protocol.steps.find((s) => s.id === e.stepId);
    switch (e.kind) {
      case 'started':
        return t('emergency.event.started');
      case 'step_completed':
        return t('emergency.event.stepCompleted', { step: step?.title ?? '' });
      case 'step_reopened':
        return t('emergency.event.stepReopened', { step: step?.title ?? '' });
      case 'dose_given':
        return t('emergency.event.dose', { quantity: e.dose?.quantity ?? 0, unit: e.dose?.unit ?? '', lot: e.dose?.lotCode ?? '—' });
      case 'call_started':
        return t('emergency.event.call');
      case 'photo_attached':
        return t('emergency.event.photo');
      case 'note':
        return t('emergency.event.note');
      case 'ended':
        return t('emergency.event.ended');
    }
  };
  return (
    <section className="em-timeline" aria-label={t('emergency.timeline')}>
      <h2 className="em-timeline__title">{t('emergency.timeline')}</h2>
      {lastDose && <p className="em-timeline__dose">{t('emergency.lastDose', { time: fmt.format(new Date(lastDose.occurredAt)) })}</p>}
      <ol>
        {[...incident.events].reverse().map((e) => (
          <li key={e.id} className="em-timeline__item">
            <time dateTime={e.occurredAt}>{fmt.format(new Date(e.occurredAt))}</time>
            <span>{label(e)}</span>
            {e.note && <span className="em-timeline__note">{e.note}</span>}
          </li>
        ))}
      </ol>
    </section>
  );
}

function StepSheet({
  step,
  incident,
  done,
  lots,
  contacts,
  online,
  tenant,
  onRecord,
  onCall,
}: {
  step: Step;
  incident: LocalIncident;
  done: boolean;
  lots: AppLot[];
  contacts: AppContact[];
  online: boolean;
  tenant: Tenant;
  onRecord: (kind: EventKind, extra?: { stepId?: string | null; note?: string | null; dose?: LocalDose | null; objectId?: string | null; contactId?: string | null }) => Promise<void>;
  onCall: (c: AppContact) => void;
}) {
  const { t, locale } = useApp();
  const toast = useToast();
  const [note, setNote] = useState('');
  const [lotId, setLotId] = useState<string>(lots[0]?.id ?? '');
  const lot = lots.find((l) => l.id === lotId);
  const [quantity, setQuantity] = useState<number | null>(null);
  const [unit, setUnit] = useState<'U' | 'ml' | 'vial'>(lot?.remaining.unit ?? 'U');
  const [productName, setProductName] = useState('');
  const [busy, setBusy] = useState(false);
  const isOpen = incident.status === 'open';
  const fmtExp = new Intl.DateTimeFormat(locale, { month: '2-digit', year: 'numeric' });

  const complete = async () => {
    await onRecord(done ? 'step_reopened' : 'step_completed', { stepId: step.id, note: done ? null : note });
    closeSheet();
  };
  const dose = async () => {
    if (!quantity || quantity <= 0) return;
    await onRecord('dose_given', { stepId: step.id, dose: lot ? { lotId: lot.id, lotCode: lot.code, productId: lot.productId, productName: lot.productName, quantity, unit } : { productName: productName || null, quantity, unit } });
    toast.success(t('emergency.doseRecorded'));
    setQuantity(null);
  };
  const photo = async (file: File) => {
    if (!incident.patientId) return;
    setBusy(true);
    try {
      const { objectId } = await uploadBlob(file, { kind: 'incident_photo', contentType: file.type || 'image/jpeg', patientId: incident.patientId, sessionId: incident.sessionId, metadata: { incidentId: incident.id, stepId: step.id } }, { orgId: tenant.orgId, clinicId: tenant.clinicId, locale: tenant.locale, csrf: csrfCookie() });
      await onRecord('photo_attached', { stepId: step.id, objectId });
      toast.success(t('emergency.photoAttached'));
    } catch (error) {
      toast.error(await describeError(error, t));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Sheet
      open
      onOpenChange={(o) => {
        if (!o) closeSheet();
      }}
      title={step.title}
      description={step.detail ?? undefined}
      footer={
        isOpen && step.kind !== 'referral_call' ? (
          <Button variant={done ? 'ghost' : 'primary'} fullWidth onClick={() => void complete()} leadingIcon={done ? undefined : <Check aria-hidden />}>
            {done ? t('emergency.reopenStep') : step.kind === 'assessment' ? t('emergency.markAssessed') : step.kind === 'protocol_review' ? t('emergency.markReviewed') : step.kind === 'stock_check' ? t('emergency.markChecked') : t('emergency.markDone')}
          </Button>
        ) : undefined
      }
    >
      {step.instructions.length > 0 && (
        <ol className="em-instructions">
          {step.instructions.map((line, i) => (
            <li key={i}>{line}</li>
          ))}
        </ol>
      )}

      {step.kind === 'stock_check' && (
        <div className="em-lots">
          {lots.length === 0 ? (
            <p className="em-muted">{t('emergency.noHyaluronidase')}</p>
          ) : (
            <ul>
              {lots.map((l) => (
                <li key={l.id}>
                  <strong>{l.productName}</strong> · {t('emergency.lot', { code: l.code })} · {l.remaining.value} {l.remaining.unit} · {t('emergency.expires', { date: fmtExp.format(new Date(l.expiresAt)) })}
                  {l.location ? ` · ${l.location}` : ''}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      {step.records?.kind === 'dose' && isOpen && (
        <fieldset className="em-dose">
          <legend>{t('emergency.recordDose')}</legend>
          {step.records.productKind === 'hyaluronidase' && lots.length > 0 ? (
            <Field label={t('emergency.doseLot')}>
              <Select value={lotId} onValueChange={(v) => {
                setLotId(v);
                const l = lots.find((x) => x.id === v);
                if (l) setUnit(l.remaining.unit);
              }} options={lots.map((l) => ({ value: l.id, label: `${l.productName} · ${l.code}` }))} />
            </Field>
          ) : (
            <Field label={t('emergency.doseProduct')}>
              <Textarea rows={1} value={productName} onChange={(e) => setProductName(e.target.value)} maxLength={160} />
            </Field>
          )}
          <div className="em-dose__row">
            <Field label={t('emergency.doseQuantity')}>
              <NumberInput value={quantity} onValueChange={setQuantity} min={0} decimals={2} />
            </Field>
            <Field label={t('emergency.doseUnit')}>
              <Select value={unit} onValueChange={(v) => setUnit(v)} options={[{ value: 'U', label: 'U' }, { value: 'ml', label: 'ml' }, { value: 'vial', label: t('emergency.unitVial') }]} />
            </Field>
          </div>
          <Button variant="nacre" onClick={() => void dose()} disabled={!quantity}>
            {t('emergency.saveDose')}
          </Button>
        </fieldset>
      )}

      {step.kind === 'referral_call' && (
        <ul className="em-contacts em-contacts--sheet">
          {contacts.map((c) => (
            <li key={c.id} className="em-contact">
              <span>
                <strong>{c.name}</strong>
                <span className="em-muted"> · {c.role}</span>
              </span>
              <Button size="sm" variant={c.isPrimary ? 'danger' : 'ghost'} leadingIcon={<Phone aria-hidden />} onClick={() => onCall(c)}>
                {c.phone}
              </Button>
            </li>
          ))}
        </ul>
      )}

      {step.kind === 'assessment' && isOpen && (
        <>
          <Field label={t('emergency.stepNote')} optional>
            <Textarea value={note} onChange={(e) => setNote(e.target.value)} rows={3} maxLength={2000} />
          </Field>
          <label className="em-photo">
            <input
              type="file"
              accept="image/jpeg,image/png,image/webp"
              capture="environment"
              disabled={!online || !incident.patientId || busy}
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) void photo(f);
                e.target.value = '';
              }}
            />
            <Camera aria-hidden /> {busy ? t('common.saving') : t('emergency.attachPhoto')}
          </label>
          {!online ? <p className="em-muted">{t('emergency.photoNeedsConnection')}</p> : !incident.patientId ? <p className="em-muted">{t('emergency.photoNeedsPatient')}</p> : null}
        </>
      )}
    </Sheet>
  );
}

function NoteSheet({ onSave }: { onSave: (note: string) => Promise<void> }) {
  const { t } = useApp();
  const [note, setNote] = useState('');
  return (
    <Sheet
      open
      onOpenChange={(o) => {
        if (!o) closeSheet();
      }}
      title={t('emergency.addNote')}
      footer={
        <Button
          fullWidth
          disabled={!note.trim()}
          onClick={() =>
            void onSave(note).then(() => {
              closeSheet();
            })
          }
        >
          {t('common.save')}
        </Button>
      }
    >
      <Field label={t('emergency.note')}>
        <Textarea value={note} onChange={(e) => setNote(e.target.value)} rows={4} maxLength={2000} />
      </Field>
    </Sheet>
  );
}

const OUTCOMES = ['resolved', 'referred', 'transferred', 'other'] as const;

function EndSheet({ tenant, incident, onEnd }: { tenant: Tenant; incident: LocalIncident; onEnd: (kind: EventKind, extra?: { note?: string | null }) => Promise<void> }) {
  const { t } = useApp();
  const toast = useToast();
  const [outcome, setOutcome] = useState<(typeof OUTCOMES)[number]>('resolved');
  const [note, setNote] = useState('');
  const options = useMemo(() => OUTCOMES.map((o) => ({ value: o, label: t(`emergency.outcome.${o}`) })), [t]);
  const end = async () => {
    await onEnd('ended', { note });
    try {
      await sendOrQueue({
        method: 'POST',
        url: `/v1/emergency/incidents/${incident.id}/close`,
        headers: { ...headersFor(tenant), 'idempotency-key': `close-${incident.id}` },
        body: { outcome, note: note.trim() || null },
        label: t('emergency.outbox.close'),
        link: `/emergencia?intercorrencia=${incident.id}`,
      });
      toast.success(t('emergency.closed'));
    } catch (error) {
      toast.error(await describeError(error, t));
    }
    closeSheet();
  };
  return (
    <Sheet
      open
      onOpenChange={(o) => {
        if (!o) closeSheet();
      }}
      title={t('emergency.end')}
      description={t('emergency.endHint')}
      footer={
        <Button variant="danger" fullWidth onClick={() => void end()}>
          {t('emergency.endConfirm')}
        </Button>
      }
    >
      <Field label={t('emergency.outcome')}>
        <Select value={outcome} onValueChange={(v) => setOutcome(v)} options={options} />
      </Field>
      <Field label={t('emergency.note')} optional>
        <Textarea value={note} onChange={(e) => setNote(e.target.value)} rows={3} maxLength={2000} />
      </Field>
    </Sheet>
  );
}
