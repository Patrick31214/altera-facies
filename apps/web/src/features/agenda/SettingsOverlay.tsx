'use client';

import { Plus, Trash } from '@phosphor-icons/react';
import { Button, Field, Icon, IconButton, Pill, Select, TextInput, Toggle, useToast } from '@af/ui';
import { useEffect, useState } from 'react';
import { ErrorText } from '@/components/ErrorText';
import { RouteSheet } from '@/components/overlay/RouteOverlay';
import { useApi } from '@/lib/api/client';
import { useApp } from '@/lib/app-context';
import { agendaFieldErrors } from './parts';
import type { AgendaScope, Professional, ReminderRule, Resources, Room, Staff } from './types';

interface Props {
  readonly mode: 'intercepted' | 'page';
  readonly scope: AgendaScope;
  readonly resources: Resources;
  readonly staff: readonly Staff[];
  readonly rules: readonly ReminderRule[];
  readonly section: string | null;
}

/**
 * Agenda settings of the unit: rooms, the professionals who attend (colour, default room, grid,
 * weekly hours) and the automatic reminders. Each save stays here and confirms it.
 */
export function SettingsOverlay(props: Props) {
  const { t } = useApp();
  return (
    <RouteSheet mode={props.mode} parentHref="/agenda" size="xl" title={t('agenda.settings.title')} description={props.scope.clinicName}>
      <SettingsBody {...props} />
    </RouteSheet>
  );
}

const COLORS = ['#7F6BE6', '#2FAE98', '#C98A22', '#D9444E', '#3F6FF0', '#1F9B84', '#77737E'];

function SettingsBody({ scope, resources, staff, rules, section }: Props) {
  const { t } = useApp();
  const [rooms, setRooms] = useState<Room[]>(resources.rooms);
  const [pros, setPros] = useState<Professional[]>(resources.professionals);
  useEffect(() => {
    if (section) document.getElementById(`secao-${section}`)?.scrollIntoView({ block: 'start' });
  }, [section]);
  return (
    <div className="stack stack--lg">
      {scope.caps.resources && <RoomsSection rooms={rooms} onChange={setRooms} />}
      {scope.caps.resources && <ProfessionalsSection pros={pros} rooms={rooms} staff={staff} onChange={setPros} />}
      {scope.caps.reminders || rules.length ? <RemindersSection scope={scope} initial={rules} canManage={scope.caps.reminders} /> : null}
      {!scope.caps.resources && <p className="small muted">{t('agenda.settings.noResources')}</p>}
    </div>
  );
}

function useSaved() {
  const toast = useToast();
  const { t } = useApp();
  return () => toast.success(t('common.saved'));
}

function RoomsSection({ rooms, onChange }: { rooms: Room[]; onChange: (r: Room[]) => void }) {
  const { t } = useApp();
  const { call } = useApi();
  const saved = useSaved();
  const [name, setName] = useState('');
  const [color, setColor] = useState(COLORS[0]!);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const replace = (r: Room) => onChange(rooms.map((x) => (x.id === r.id ? r : x)));
  const run = async (key: string, fn: () => Promise<void>) => {
    setBusy(key);
    setError(null);
    try {
      await fn();
      saved();
    } catch (e) {
      setError(e);
    } finally {
      setBusy(null);
    }
  };
  return (
    <section className="agenda-section" aria-labelledby="st-rooms" id="secao-salas">
      <h3 id="st-rooms" className="agenda-section__title">
        {t('agenda.settings.rooms')}
      </h3>
      <ul className="agenda-settings-list">
        {rooms.map((r) => (
          <li key={r.id} data-archived={r.archived || undefined}>
            <span className="agenda-dot" style={{ background: r.color ?? 'var(--af-muted-2)' }} aria-hidden="true" />
            <strong>{r.name}</strong>
            {r.archived && <Pill size="sm">{t('agenda.settings.archived')}</Pill>}
            <span className="row agenda-settings-list__actions">
              {r.archived ? (
                <Button size="sm" variant="ghost" loading={busy === r.id} onClick={() => void run(r.id, async () => replace(await call((api) => api.POST('/agenda/rooms/{roomId}/restore', { params: { path: { roomId: r.id } }, body: {} }))))}>
                  {t('agenda.settings.restore')}
                </Button>
              ) : (
                <>
                  <Toggle
                    aria-label={t('agenda.settings.active')}
                    checked={r.active}
                    onCheckedChange={(v) => void run(r.id, async () => replace(await call((api) => api.PATCH('/agenda/rooms/{roomId}', { params: { path: { roomId: r.id } }, body: { active: v } }))))}
                  />
                  <Button size="sm" variant="quiet" loading={busy === `a-${r.id}`} onClick={() => void run(`a-${r.id}`, async () => replace(await call((api) => api.POST('/agenda/rooms/{roomId}/archive', { params: { path: { roomId: r.id } }, body: { reason: t('agenda.settings.archiveReason') } }))))}>
                    {t('agenda.settings.archive')}
                  </Button>
                </>
              )}
            </span>
          </li>
        ))}
      </ul>
      <form
        className="row agenda-inline-form"
        onSubmit={(e) => {
          e.preventDefault();
          void run('new', async () => {
            const r = await call((api) => api.POST('/agenda/rooms', { body: { name: name.trim(), color, sortOrder: rooms.length } }));
            onChange([...rooms, r]);
            setName('');
          });
        }}
      >
        <Field label={t('agenda.settings.roomName')}>
          <TextInput value={name} onChange={(e) => setName(e.target.value)} maxLength={80} />
        </Field>
        <Field label={t('agenda.settings.color')}>
          <Select value={color} onValueChange={setColor} options={COLORS.map((c) => ({ value: c, label: c, icon: <span className="agenda-dot" style={{ background: c }} /> }))} />
        </Field>
        <Button type="submit" leadingIcon={<Icon icon={Plus} />} loading={busy === 'new'} disabled={!name.trim()}>
          {t('agenda.settings.addRoom')}
        </Button>
      </form>
      <ErrorText error={error} />
    </section>
  );
}

const WEEK = [1, 2, 3, 4, 5, 6, 0] as const;
type Interval = { weekday: number; start: string; end: string; roomId: string | null };

function ProfessionalsSection({ pros, rooms, staff, onChange }: { pros: Professional[]; rooms: Room[]; staff: readonly Staff[]; onChange: (p: Professional[]) => void }) {
  const { t } = useApp();
  const { call } = useApi();
  const saved = useSaved();
  const [adding, setAdding] = useState('');
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const candidates = staff.filter((s) => !pros.some((p) => p.userId === s.userId && !p.archived));
  const replace = (p: Professional) => onChange(pros.map((x) => (x.id === p.id ? p : x)));
  const run = async (key: string, fn: () => Promise<void>) => {
    setBusy(key);
    setError(null);
    try {
      await fn();
      saved();
    } catch (e) {
      setError(e);
    } finally {
      setBusy(null);
    }
  };
  return (
    <section className="agenda-section" aria-labelledby="st-pros" id="secao-profissionais">
      <h3 id="st-pros" className="agenda-section__title">
        {t('agenda.settings.professionals')}
      </h3>
      {candidates.length > 0 && (
        <form
          className="row agenda-inline-form"
          onSubmit={(e) => {
            e.preventDefault();
            void run('add', async () => {
              const p = await call((api) => api.POST('/agenda/professionals', { body: { userId: adding, slotMinutes: 15 } }));
              onChange([...pros, p]);
              setAdding('');
            });
          }}
        >
          <Field label={t('agenda.settings.addProfessional')}>
            <Select value={adding} onValueChange={setAdding} placeholder={t('agenda.settings.pickPerson')} options={candidates.map((s) => ({ value: s.userId, label: s.name }))} />
          </Field>
          <Button type="submit" leadingIcon={<Icon icon={Plus} />} loading={busy === 'add'} disabled={!adding}>
            {t('agenda.settings.add')}
          </Button>
        </form>
      )}
      {pros.length === 0 && <p className="small muted">{t('agenda.noProfessionalsBody')}</p>}
      {pros.map((p) => (
        <ProfessionalCard key={p.id} p={p} rooms={rooms} busy={busy} run={run} replace={replace} />
      ))}
      <ErrorText error={error} />
    </section>
  );
}

function ProfessionalCard({ p, rooms, busy, run, replace }: { p: Professional; rooms: Room[]; busy: string | null; run: (key: string, fn: () => Promise<void>) => Promise<void>; replace: (p: Professional) => void }) {
  const { t } = useApp();
  const { call } = useApi();
  const [hours, setHours] = useState<Interval[]>(p.workingHours.map((h) => ({ ...h })));
  const [hoursError, setHoursError] = useState<unknown>(null);
  const fields = agendaFieldErrors(hoursError, t);
  const patch = (body: { color?: string | null; defaultRoomId?: string | null; slotMinutes?: 5 | 10 | 15 | 20 | 30 | 60; active?: boolean }) =>
    run(`p-${p.id}`, async () => replace(await call((api) => api.PATCH('/agenda/professionals/{profileId}', { params: { path: { profileId: p.id } }, body }))));
  return (
    <article className="agenda-pro-card" data-archived={p.archived || undefined} aria-label={p.name}>
      <header className="row">
        <span className="agenda-dot" style={{ background: p.color ?? 'var(--af-muted-2)' }} aria-hidden="true" />
        <strong>{p.name}</strong>
        {p.archived && <Pill size="sm">{t('agenda.settings.archived')}</Pill>}
      </header>
      {p.archived ? (
        <Button size="sm" variant="ghost" loading={busy === `r-${p.id}`} onClick={() => void run(`r-${p.id}`, async () => replace(await call((api) => api.POST('/agenda/professionals/{profileId}/restore', { params: { path: { profileId: p.id } }, body: {} }))))}>
          {t('agenda.settings.restore')}
        </Button>
      ) : (
        <>
          <div className="agenda-form-grid">
            <Field label={t('agenda.settings.color')}>
              <Select value={p.color ?? COLORS[6]!} onValueChange={(c) => void patch({ color: c })} options={COLORS.map((c) => ({ value: c, label: c, icon: <span className="agenda-dot" style={{ background: c }} /> }))} />
            </Field>
            <Field label={t('agenda.settings.defaultRoom')}>
              <Select value={p.defaultRoomId ?? 'none'} onValueChange={(v) => void patch({ defaultRoomId: v === 'none' ? null : v })} options={[{ value: 'none', label: t('agenda.noRoom') }, ...rooms.filter((r) => !r.archived).map((r) => ({ value: r.id, label: r.name }))]} />
            </Field>
            <Field label={t('agenda.settings.grid')}>
              <Select value={String(p.slotMinutes)} onValueChange={(v) => void patch({ slotMinutes: Number(v) as 5 | 10 | 15 | 20 | 30 | 60 })} options={[5, 10, 15, 20, 30, 60].map((m) => ({ value: String(m), label: t('agenda.minutes', { count: m }) }))} />
            </Field>
            <Toggle aria-label={t('agenda.settings.active')} checked={p.active} onCheckedChange={(v) => void patch({ active: v })} />
          </div>
          <fieldset className="agenda-fieldset">
            <legend>{t('agenda.settings.hours')}</legend>
            {WEEK.map((w) => {
              const mine = hours.map((h, i) => ({ h, i })).filter((x) => x.h.weekday === w);
              return (
                <div key={w} className="agenda-hours-row">
                  <span className="agenda-hours-row__day">{t(`agenda.weekday.${w}`)}</span>
                  <span className="agenda-hours-row__slots">
                    {mine.length === 0 && <span className="small muted">{t('agenda.settings.closed')}</span>}
                    {mine.map(({ h, i }) => (
                      <span key={i} className="row">
                        <TextInput size="sm" type="time" step={900} aria-label={t('agenda.settings.startOf', { day: t(`agenda.weekday.${w}`) })} value={h.start.slice(0, 5)} onChange={(e) => setHours(hours.map((x, j) => (j === i ? { ...x, start: e.target.value } : x)))} />
                        <span aria-hidden="true">–</span>
                        <TextInput size="sm" type="time" step={900} aria-label={t('agenda.settings.endOf', { day: t(`agenda.weekday.${w}`) })} value={h.end.slice(0, 5)} onChange={(e) => setHours(hours.map((x, j) => (j === i ? { ...x, end: e.target.value } : x)))} />
                        <IconButton size="sm" variant="plain" aria-label={t('agenda.settings.removeInterval')} icon={<Icon icon={Trash} />} onClick={() => setHours(hours.filter((_, j) => j !== i))} />
                      </span>
                    ))}
                  </span>
                  <IconButton size="sm" variant="ghost" aria-label={t('agenda.settings.addInterval', { day: t(`agenda.weekday.${w}`) })} icon={<Icon icon={Plus} />} onClick={() => setHours([...hours, { weekday: w, start: '08:00', end: '18:00', roomId: null }])} />
                </div>
              );
            })}
            {fields.intervals && <p className="af-error-text">{fields.intervals}</p>}
            <ErrorText error={hoursError && !Object.keys(fields).length ? hoursError : null} />
            <div className="row">
              <Button
                size="sm"
                loading={busy === `h-${p.id}`}
                onClick={() =>
                  void run(`h-${p.id}`, async () => {
                    setHoursError(null);
                    try {
                      replace(await call((api) => api.PUT('/agenda/professionals/{profileId}/hours', { params: { path: { profileId: p.id } }, body: { intervals: hours.map((h) => ({ weekday: h.weekday, start: h.start.slice(0, 5), end: h.end.slice(0, 5), roomId: h.roomId })) } })));
                    } catch (e) {
                      setHoursError(e);
                      throw e;
                    }
                  })
                }
              >
                {t('agenda.settings.saveHours')}
              </Button>
              <Button size="sm" variant="quiet" loading={busy === `a-${p.id}`} onClick={() => void run(`a-${p.id}`, async () => replace(await call((api) => api.POST('/agenda/professionals/{profileId}/archive', { params: { path: { profileId: p.id } }, body: { reason: t('agenda.settings.archiveReason') } }))))}>
                {t('agenda.settings.removeProfessional')}
              </Button>
            </div>
          </fieldset>
        </>
      )}
    </article>
  );
}

const LEADS = [120, 180, 360, 720, 1440, 2880, 4320];

function RemindersSection({ scope: _scope, initial, canManage }: { scope: AgendaScope; initial: readonly ReminderRule[]; canManage: boolean }) {
  const { t } = useApp();
  const { call } = useApi();
  const saved = useSaved();
  const [rules, setRules] = useState<ReminderRule[]>([...initial]);
  const [kind, setKind] = useState<'confirmation' | 'reminder'>('confirmation');
  const [lead, setLead] = useState('1440');
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);
  const lead$ = (m: number) => (m % 1440 === 0 ? t('agenda.reminders.days', { count: m / 1440 }) : t('agenda.reminders.hours', { count: Math.round(m / 60) }));
  const run = async (key: string, fn: () => Promise<void>) => {
    setBusy(key);
    setError(null);
    try {
      await fn();
      saved();
    } catch (e) {
      setError(e);
    } finally {
      setBusy(null);
    }
  };
  const replace = (r: ReminderRule) => setRules(rules.map((x) => (x.id === r.id ? r : x)));
  return (
    <section className="agenda-section" aria-labelledby="st-rem" id="secao-lembretes">
      <h3 id="st-rem" className="agenda-section__title">
        {t('agenda.reminders.title')}
      </h3>
      <p className="small muted">{t('agenda.reminders.law')}</p>
      {rules.filter((r) => !r.removed).length === 0 && <p className="small">{t('agenda.reminders.none')}</p>}
      <ul className="agenda-settings-list">
        {rules
          .filter((r) => !r.removed)
          .map((r) => (
            <li key={r.id}>
              <strong>{t(r.kind === 'confirmation' ? 'agenda.reminders.confirmation' : 'agenda.reminders.reminder')}</strong>
              <span className="small muted">{t('agenda.reminders.before', { lead: lead$(r.minutesBefore) })}</span>
              {canManage && (
                <span className="row agenda-settings-list__actions">
                  <Toggle aria-label={t('agenda.settings.active')} checked={r.active} onCheckedChange={(v) => void run(r.id, async () => replace(await call((api) => api.PATCH('/agenda/reminder-rules/{ruleId}', { params: { path: { ruleId: r.id } }, body: { active: v } }))))} />
                  <Button size="sm" variant="quiet" loading={busy === `x-${r.id}`} onClick={() => void run(`x-${r.id}`, async () => replace(await call((api) => api.POST('/agenda/reminder-rules/{ruleId}/remove', { params: { path: { ruleId: r.id } }, body: { reason: t('agenda.settings.archiveReason') } }))))}>
                    {t('agenda.reminders.remove')}
                  </Button>
                </span>
              )}
            </li>
          ))}
      </ul>
      {canManage && (
        <form
          className="row agenda-inline-form"
          onSubmit={(e) => {
            e.preventDefault();
            void run('new', async () => {
              const r = await call((api) => api.POST('/agenda/reminder-rules', { body: { kind, minutesBefore: Number(lead) } }));
              setRules([...rules, r]);
            });
          }}
        >
          <Field label={t('agenda.reminders.kind')}>
            <Select
              value={kind}
              onValueChange={setKind}
              options={[
                { value: 'confirmation', label: t('agenda.reminders.confirmation') },
                { value: 'reminder', label: t('agenda.reminders.reminder') },
              ]}
            />
          </Field>
          <Field label={t('agenda.reminders.lead')}>
            <Select value={lead} onValueChange={setLead} options={LEADS.map((m) => ({ value: String(m), label: lead$(m) }))} />
          </Field>
          <Button type="submit" leadingIcon={<Icon icon={Plus} />} loading={busy === 'new'}>
            {t('agenda.reminders.add')}
          </Button>
        </form>
      )}
      <ErrorText error={error} />
    </section>
  );
}
