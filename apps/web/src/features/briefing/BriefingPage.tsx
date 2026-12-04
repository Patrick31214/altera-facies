import type { paths } from '@af/sdk';
import { Button, Card, ComingSoon, EmptyState, Emph, Pill, TopBar } from '@af/ui';
import Link from 'next/link';
import { CopilotEntry } from '@/components/CopilotEntry';
import { ClinicTopActions } from '@/components/shell/ClinicShell';
import { NamedIcon } from '@/components/shell/icons';
import { CLINIC_MODULES } from '@/components/shell/modules';
import { catalogs, type Locale, type MessageKey, type TFunction, type TParams } from '@/i18n';
import { load, requireSession, serverApi, tenantSelection } from '@/lib/api/server';
import { getLocale, getT } from '@/lib/locale';
import { canHere } from '@/lib/permissions';
import { pillFor } from '@/features/agenda/status';
import { reachOf } from '@/features/agenda/server';
import { BriefingLive, TodayAgendaWarmup } from './BriefingLive';
import './briefing.css';

type Briefing = paths['/clinics/{clinicId}/briefing']['get']['responses']['200']['content']['application/json'];
type Item = Briefing['items'][number];

function greetingKey(hour: number) {
  if (hour < 12) return 'shell.greeting.morning' as const;
  if (hour < 18) return 'shell.greeting.afternoon' as const;
  return 'shell.greeting.evening' as const;
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/** Text of any briefing item: its catalog entry, or a neutral rendering for kinds the web does not know yet. */
export function itemText(item: Item, t: TFunction, locale: Locale): string {
  const params: TParams = {};
  for (const [k, v] of Object.entries(item.params)) {
    params[k] = typeof v === 'string' && DATE_RE.test(v) ? new Intl.DateTimeFormat(locale, { day: '2-digit', month: '2-digit', timeZone: 'UTC' }).format(new Date(`${v}T12:00:00Z`)) : v;
  }
  const key = `briefing.kind.${item.kind}`;
  if (key in catalogs[locale] || key in catalogs['pt-BR']) return (t as (k: string, p?: TParams) => string)(key, params);
  const values = Object.values(params).filter((v) => v !== '' && v !== 0).join(' · ');
  return values ? t('briefing.neutral', { source: sourceLabel(item.source, t), details: values }) : t('briefing.neutralBare', { source: sourceLabel(item.source, t) });
}

function sourceLabel(source: string, t: TFunction): string {
  const key = `briefing.source.${source}`;
  return key in catalogs['pt-BR'] ? (t as (k: string) => string)(key) : t('briefing.source.other');
}

/** Modules whose briefing widgets appear as compact "Em breve" until their engine exists (law 14). */
const LATER: { module: string; source: string; eyebrow: MessageKey; icon: string }[] = [
  { module: 'financeiro', source: 'finance', eyebrow: 'home.card.revenue', icon: 'ChartLineUp' },
  { module: 'cuidados', source: 'care', eyebrow: 'home.card.care', icon: 'Heartbeat' },
  { module: 'estoque', source: 'stock', eyebrow: 'home.card.plansStock', icon: 'Sparkle' },
];

/** Home · Daily Briefing (screen 1): today's agenda, what needs attention, and every module's briefing. */
export async function BriefingPage() {
  const [session, sel, t, locale] = await Promise.all([requireSession(), tenantSelection(), getT(), getLocale()]);
  const tz = session.user.timeZone;
  const now = new Date();
  const hour = Number(new Intl.DateTimeFormat('en-GB', { hour: 'numeric', hourCycle: 'h23', timeZone: tz }).format(now));
  const membership = session.memberships.find((m) => m.organizationId === sel.orgId);
  const clinicName = membership?.clinics.find((c) => c.id === sel.clinicId)?.name ?? membership?.organizationName ?? '';
  const title = (
    <>
      {t(greetingKey(hour))} <Emph>{session.user.displayName}</Emph>
    </>
  );
  const top = (subtitle: string) => (
    <TopBar title={title} subtitle={subtitle} actions={<ClinicTopActions />}>
      <CopilotEntry />
    </TopBar>
  );
  const todayLabel = new Intl.DateTimeFormat(locale, { weekday: 'long', day: 'numeric', month: 'short', timeZone: tz }).format(now);
  if (!sel.orgId || !sel.clinicId) {
    return (
      <div className="page">
        {top(clinicName ? t('home.subtitle', { date: todayLabel, clinic: clinicName }) : todayLabel)}
        <EmptyState icon={<NamedIcon name="Buildings" />} title={t('briefing.pickUnit')} description={t('briefing.pickUnitBody')} />
      </div>
    );
  }
  const api = await serverApi();
  const briefing = canHere(session, 'briefing.daily.read', sel) || reachOf(session, 'briefing.daily.read', sel.orgId, sel.clinicId) ? await load(api.GET('/clinics/{clinicId}/briefing', { params: { path: { clinicId: sel.clinicId }, query: {} } })) : null;
  if (!briefing) {
    return (
      <div className="page">
        {top(t('home.subtitle', { date: todayLabel, clinic: clinicName }))}
        <EmptyState icon={<NamedIcon name="ShieldCheck" />} title={t('briefing.denied')} description={t('briefing.deniedBody')} />
      </div>
    );
  }
  const tzClinic = briefing.timeZone;
  const dateLabel = new Intl.DateTimeFormat(locale, { weekday: 'long', day: 'numeric', month: 'short', timeZone: 'UTC' }).format(new Date(`${briefing.date}T12:00:00Z`));
  const appointments = briefing.items.filter((i) => i.kind === 'agenda.appointment');
  const alerts = briefing.items.filter((i) => i.kind !== 'agenda.appointment' && i.severity !== 'info');
  const infoBySource = new Map<string, Item[]>();
  for (const i of briefing.items) {
    if (i.kind === 'agenda.appointment' || i.severity !== 'info') continue;
    infoBySource.set(i.source, [...(infoBySource.get(i.source) ?? []), i]);
  }
  const readsAgenda = briefing.sources.some((s) => s.key === 'agenda');
  const sourcesPresent = new Set(briefing.sources.map((s) => s.key));
  const canBook = !!reachOf(session, 'agenda.appointment.book', sel.orgId, sel.clinicId);
  const active = appointments.filter((a) => a.params.status !== 'cancelled').length;
  const failed = briefing.sources.filter((s) => s.failed);

  return (
    <div className="page">
      {top(t('briefing.subtitle', { date: dateLabel, count: active, clinic: briefing.clinic.name || clinicName }))}
      <BriefingLive orgId={sel.orgId} clinicId={sel.clinicId} userId={session.user.id} wide={reachOf(session, 'agenda.appointment.read', sel.orgId, sel.clinicId) === 'wide'} />
      {readsAgenda && <TodayAgendaWarmup clinicId={sel.clinicId} date={briefing.date} />}
      {failed.length > 0 && (
        <p className="small muted" role="status">
          {t('briefing.sourceFailed', { sources: failed.map((s) => sourceLabel(s.key, t)).join(', ') })}
        </p>
      )}
      <div className="briefing-grid">
        {readsAgenda && (
          <Card
            className="briefing-agenda"
            eyebrow={t('home.card.agenda')}
            icon={<NamedIcon name="CalendarBlank" />}
            count={active}
            actions={
              <Button size="sm" variant="quiet" href={`/agenda?dia=${briefing.date}`}>
                {t('briefing.openAgenda')}
              </Button>
            }
          >
            {appointments.length === 0 ? (
              <EmptyState
                title={t('briefing.noAppointments')}
                action={
                  canBook ? (
                    <Button size="sm" variant="ghost" href={`/agenda/nova?dia=${briefing.date}`}>
                      {t('briefing.book')}
                    </Button>
                  ) : undefined
                }
              />
            ) : (
              <ol className="briefing-timeline">
                {appointments.map((a) => {
                  const pill = pillFor({ status: String(a.params.status), late: a.params.late === 1, checkedIn: a.params.checkedIn === 1, confirmation: String(a.params.confirmation) });
                  const sub = [a.params.procedure, a.params.room, a.params.firstVisit === 1 ? t('agenda.firstVisit') : null].filter(Boolean).join(' · ');
                  return (
                    <li key={a.id} data-status={a.params.status}>
                      <Link href={a.href} scroll={false} className="briefing-appt">
                        <span className="briefing-appt__dot" aria-hidden="true" />
                        <span className="briefing-appt__main">
                          <strong>
                            {a.params.time} · {a.params.patient}
                          </strong>
                          {sub && <span className="small muted">{sub}</span>}
                        </span>
                        <Pill size="sm" tone={pill.tone}>
                          {t(pill.key)}
                        </Pill>
                      </Link>
                    </li>
                  );
                })}
              </ol>
            )}
          </Card>
        )}

        <Card eyebrow={t('home.card.alerts')} icon={<NamedIcon name="Question" />} count={alerts.length || undefined}>
          {alerts.length === 0 ? (
            <EmptyState title={t('briefing.noAlerts')} />
          ) : (
            <ul className="briefing-alerts">
              {alerts.map((i) => (
                <li key={`${i.source}:${i.id}`} data-severity={i.severity}>
                  <span className="briefing-alerts__dot" aria-hidden="true" />
                  <Link href={i.href} scroll={false}>
                    {i.severity === 'urgent' && <span className="visually-hidden">{t('briefing.urgent')}: </span>}
                    {itemText(i, t, locale)}
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </Card>

        {[...infoBySource.entries()].map(([source, list]) => (
          <Card key={source} eyebrow={sourceLabel(source, t)} icon={<NamedIcon name="Sparkle" />} count={list.length}>
            <ul className="briefing-alerts">
              {list.map((i) => (
                <li key={i.id} data-severity="info">
                  <span className="briefing-alerts__dot" aria-hidden="true" />
                  <Link href={i.href} scroll={false}>
                    {itemText(i, t, locale)}
                  </Link>
                </li>
              ))}
            </ul>
          </Card>
        ))}

        {LATER.filter((l) => !sourcesPresent.has(l.source) && !CLINIC_MODULES.find((m) => m.slug === l.module)?.built).map((l) => (
          <Card key={l.module} eyebrow={t(l.eyebrow)} icon={<NamedIcon name={l.icon} />}>
            <ComingSoon variant="inline" />
          </Card>
        ))}
      </div>
      <p className="small muted briefing-tz">{t('briefing.timeZone', { tz: tzClinic })}</p>
    </div>
  );
}
