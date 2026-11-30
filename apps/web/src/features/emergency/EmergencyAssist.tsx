'use client';

import { usePwa } from '@af/pwa/react';
import { uuidv7 } from '@af/pwa';
import { Button, Card, EmptyState, Field, Pill, Sheet, TextInput, useToast } from '@af/ui';
import { ArrowRight, FirstAidKit, Phone, ShieldCheck, Siren, WifiSlash } from '@phosphor-icons/react';
import { useSearchParams } from 'next/navigation';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useApp } from '@/lib/app-context';
import { describeError } from './errors';
import { IncidentRunner } from './IncidentRunner';
import {
  isoNow,
  listLocalIncidents,
  loadContacts,
  loadHyaluronidase,
  loadProtocols,
  saveIncident,
  sendHeader,
  sendEvents,
  type AppContact,
  type AppLot,
  type AppProtocol,
  type Cached,
  type LocalIncident,
  type Tenant,
} from './data';
import './emergency.css';

/** Pushes a URL without a server round trip (works offline; Next keeps useSearchParams in sync). */
export function pushUrl(url: string) {
  window.history.pushState(null, '', url);
}

export interface EmergencyContext {
  /** Opened from a session ("Assistência de emergência" in the session): the patient and context. */
  readonly sessionId: string | null;
  readonly patientId: string | null;
  readonly patientName: string | null;
  readonly context: string | null;
}

/**
 * Emergency Assist (screen 9), fully usable offline: the clinic's approved protocols, the referral
 * contacts and the hyaluronidase stock are kept on the device; starting an incident and every step,
 * dose and call are recorded locally with their final ids and synced through the outbox.
 */
export function EmergencyAssist({ start, canManage, incidentId: fixedIncident }: { start: EmergencyContext; canManage: boolean; incidentId?: string }) {
  const { t, session, selection, locale } = useApp();
  const params = useSearchParams();
  const incidentId = fixedIncident ?? params.get('intercorrencia');
  const tenant = useMemo<Tenant | null>(
    () => (session && selection.orgId && selection.clinicId ? { userId: session.user.id, orgId: selection.orgId, clinicId: selection.clinicId, locale } : null),
    [session, selection.orgId, selection.clinicId, locale],
  );
  const { online } = usePwa();
  const [protocols, setProtocols] = useState<Cached<AppProtocol[]> | null | undefined>(undefined);
  const [contacts, setContacts] = useState<Cached<AppContact[]> | null | undefined>(undefined);
  const [lots, setLots] = useState<Cached<{ items: AppLot[] }> | null | undefined>(undefined);
  const [local, setLocal] = useState<LocalIncident[]>([]);

  const fetchAll = useCallback(() => (tenant ? Promise.all([loadProtocols(tenant), loadContacts(tenant), loadHyaluronidase(tenant), listLocalIncidents(tenant)]) : Promise.resolve(null)), [tenant]);
  const apply = useCallback(
    (r: Awaited<ReturnType<typeof fetchAll>>) => {
      if (!r || !tenant) return;
      const [p, c, l, mine] = r;
      setProtocols(p);
      setContacts(c);
      setLots(l);
      setLocal(mine.filter((i) => i.clinicId === tenant.clinicId).sort((a, b) => b.startedAt.localeCompare(a.startedAt)));
    },
    [tenant],
  );
  const refresh = useCallback(() => fetchAll().then(apply), [fetchAll, apply]);

  useEffect(() => {
    let alive = true;
    void fetchAll().then((r) => {
      if (alive) apply(r);
    });
    return () => {
      alive = false;
    };
  }, [fetchAll, apply, online]);

  if (!tenant) {
    return <EmptyState size="roomy" title={t('emergency.noUnit')} description={t('emergency.noUnitHint')} />;
  }
  if (incidentId) {
    return <IncidentRunner tenant={tenant} incidentId={incidentId} contacts={contacts?.data ?? []} lots={lots?.data.items ?? []} protocols={protocols?.data ?? []} onChanged={() => void refresh()} />;
  }
  return <EmergencyHome tenant={tenant} start={start} canManage={canManage} protocols={protocols} contacts={contacts} local={local} onStarted={() => void refresh()} />;
}

function Freshness({ cached }: { cached: Cached<unknown> | null | undefined }) {
  const { t, locale } = useApp();
  if (!cached) return null;
  const when = new Intl.DateTimeFormat(locale, { dateStyle: 'short', timeStyle: 'short' }).format(new Date(cached.savedAt));
  return cached.live ? null : (
    <Pill tone="warn" size="sm" icon={<WifiSlash aria-hidden />}>
      {t('emergency.offlineCopy', { when })}
    </Pill>
  );
}

function EmergencyHome({
  tenant,
  start,
  canManage,
  protocols,
  contacts,
  local,
  onStarted,
}: {
  tenant: Tenant;
  start: EmergencyContext;
  canManage: boolean;
  protocols: Cached<AppProtocol[]> | null | undefined;
  contacts: Cached<AppContact[]> | null | undefined;
  local: LocalIncident[];
  onStarted: () => void;
}) {
  const { t, locale } = useApp();
  const params = useSearchParams();
  const startingId = params.get('iniciar');
  const starting = protocols?.data.find((p) => p.id === startingId) ?? null;
  const open = local.filter((i) => i.status === 'open');
  const primary = contacts?.data.find((c) => c.isPrimary) ?? contacts?.data[0];
  const fmtTime = new Intl.DateTimeFormat(locale, { timeStyle: 'short' });
  return (
    <div className="em-home">
      <section className="em-hero" aria-labelledby="em-hero-title">
        <div className="em-hero__icon" aria-hidden>
          <Siren size={28} weight="light" />
        </div>
        <div>
          <h2 id="em-hero-title" className="em-hero__title">
            {t('emergency.chooseProtocol')}
          </h2>
          <p className="em-hero__hint">{t('emergency.chooseProtocolHint')}</p>
        </div>
        <Freshness cached={protocols} />
      </section>

      {open.length > 0 && (
        <Card eyebrow={t('emergency.inProgress')} icon={<FirstAidKit aria-hidden />}>
          <ul className="em-list">
            {open.map((i) => (
              <li key={i.id}>
                <a
                  href={`/emergencia?intercorrencia=${i.id}`}
                  className="em-list__item"
                  onClick={(e) => {
                    e.preventDefault();
                    pushUrl(`/emergencia?intercorrencia=${i.id}`);
                  }}
                >
                  <span className="em-list__title">{i.protocol.title}</span>
                  <span className="em-list__meta">{t('emergency.startedAt', { time: fmtTime.format(new Date(i.startedAt)) })}</span>
                  <ArrowRight aria-hidden />
                </a>
              </li>
            ))}
          </ul>
        </Card>
      )}

      {protocols === undefined ? (
        <p className="em-muted">{t('common.loading')}</p>
      ) : !protocols || protocols.data.length === 0 ? (
        <EmptyState
          size="roomy"
          icon={<ShieldCheck aria-hidden />}
          title={protocols ? t('emergency.noApproved') : t('emergency.noOfflineCopy')}
          description={protocols ? t('emergency.noApprovedHint') : t('emergency.noOfflineCopyHint')}
          action={
            canManage ? (
              <Button href="/emergencia/gestao" variant="ghost">
                {t('emergency.manage')}
              </Button>
            ) : undefined
          }
        />
      ) : (
        <ul className="em-protocols" aria-label={t('emergency.protocols')}>
          {protocols.data.map((p) => (
            <li key={p.id}>
              <button type="button" className="em-protocol" onClick={() => pushUrl(`/emergencia?iniciar=${p.id}`)}>
                <span className="em-protocol__title">{p.title}</span>
                <span className="em-protocol__meta">
                  {t('emergency.versionApproved', { version: p.version, by: p.approvedBy ?? '—' })}
                </span>
                <ArrowRight aria-hidden className="em-protocol__go" />
              </button>
            </li>
          ))}
        </ul>
      )}

      <Card eyebrow={t('emergency.contacts')} icon={<Phone aria-hidden />} actions={<Freshness cached={contacts} />}>
        {contacts && contacts.data.length > 0 ? (
          <ul className="em-contacts">
            {contacts.data.map((c) => (
              <li key={c.id} className="em-contact">
                <span>
                  <strong>{c.name}</strong>
                  <span className="em-muted"> · {c.role}</span>
                </span>
                <Button href={`tel:${c.phone}`} size="sm" variant={c.id === primary?.id ? 'danger' : 'ghost'} leadingIcon={<Phone aria-hidden />}>
                  {c.phone}
                </Button>
              </li>
            ))}
          </ul>
        ) : (
          <EmptyState title={t('emergency.noContacts')} description={canManage ? t('emergency.noContactsHint') : undefined} />
        )}
      </Card>

      <p className="em-disclaimer">{t('emergency.disclaimer')}</p>
      {canManage && (
        <div className="em-manage-link">
          <Button href="/emergencia/gestao" variant="quiet" trailingIcon={<ArrowRight aria-hidden />}>
            {t('emergency.manage')}
          </Button>
        </div>
      )}

      {starting && <StartSheet tenant={tenant} protocol={starting} start={start} onStarted={onStarted} />}
    </div>
  );
}

/** The start sheet: context and patient are optional — in an emergency one tap starts the clock. */
function StartSheet({ tenant, protocol, start, onStarted }: { tenant: Tenant; protocol: AppProtocol; start: EmergencyContext; onStarted: () => void }) {
  const { t } = useApp();
  const toast = useToast();
  const [context, setContext] = useState(start.context ?? '');
  const [busy, setBusy] = useState(false);
  const begin = async () => {
    setBusy(true);
    const now = Date.now();
    const incident: LocalIncident = {
      id: uuidv7(now),
      orgId: tenant.orgId,
      clinicId: tenant.clinicId,
      protocol,
      patientId: start.patientId,
      sessionId: start.sessionId,
      context: context.trim() || null,
      startedAt: isoNow(now),
      startedBy: tenant.userId,
      headerState: 'queued',
      events: [{ id: uuidv7(now), kind: 'started', stepId: null, occurredAt: isoNow(now), elapsedSeconds: 0, note: null, state: 'queued' }],
      status: 'open',
    };
    await saveIncident(tenant, incident);
    pushUrl(`/emergencia?intercorrencia=${incident.id}`);
    try {
      const header = await sendHeader(tenant, incident, t('emergency.outbox.start', { title: protocol.title }));
      incident.headerState = header.status === 'sent' ? 'sent' : 'queued';
      const ev = await sendEvents(tenant, incident.id, incident.events, t('emergency.outbox.event'));
      if (ev.status === 'sent') for (const e of incident.events) e.state = 'sent';
      await saveIncident(tenant, incident);
    } catch (error) {
      toast.error(await describeError(error, t));
    } finally {
      setBusy(false);
      onStarted();
    }
  };
  return (
    <Sheet
      open
      onOpenChange={(o) => {
        if (!o) window.history.back();
      }}
      title={protocol.title}
      description={t('emergency.startHint')}
      footer={
        <Button variant="danger" size="md" fullWidth loading={busy} onClick={() => void begin()} leadingIcon={<Siren aria-hidden />}>
          {t('emergency.startNow')}
        </Button>
      }
    >
      {start.patientName && <p className="em-start__patient">{t('emergency.patient', { name: start.patientName })}</p>}
      <Field label={t('emergency.context')} hint={t('emergency.contextHint')} optional>
        <TextInput value={context} onChange={(e) => setContext(e.target.value)} maxLength={300} placeholder={t('emergency.contextPlaceholder')} />
      </Field>
      <ol className="em-start__steps">
        {protocol.steps.map((s) => (
          <li key={s.id}>{s.title}</li>
        ))}
      </ol>
      {protocol.summary && <p className="em-muted em-start__summary">{protocol.summary}</p>}
      <p className="em-muted">{t('emergency.versionApproved', { version: protocol.version, by: protocol.approvedBy ?? '—' })}</p>
    </Sheet>
  );
}
