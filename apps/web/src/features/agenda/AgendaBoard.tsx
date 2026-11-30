'use client';

import { ArrowClockwise, CalendarPlus, CaretLeft, CaretRight, ClockCounterClockwise, GearSix, ListChecks, Prohibit, UserCirclePlus, WifiSlash } from '@phosphor-icons/react';
import { ApiError } from '@af/sdk';
import { usePwa } from '@af/pwa/react';
import { Button, DatePicker, EmptyState, Icon, IconButton, Modal, Pill, SegmentedControl, Select, Skeleton, useToast } from '@af/ui';
import Link from 'next/link';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useCallback, useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { useApi } from '@/lib/api/client';
import { useApp } from '@/lib/app-context';
import { rangeOf, useAgendaMutation, useAgendaRange } from './data';
import { OutboxIssues } from './OutboxIssues';
import { conflictsOf, statusPill, useAgendaFormat } from './parts';
import { addDays, local, minutesToTime, today as todayIn, toInstant, weekStart } from './time';
import type { AgendaFilter, AgendaScope, AgendaView, Appointment, Month, Professional, Resources } from './types';

/**
 * The agenda (day, week, month) of one unit, in its time zone. Desktop: a time grid where an
 * appointment can be dragged to another time, day or professional (the server checks every
 * conflict). Phone: a list per day. Every click opens over the page with its own URL; the view,
 * date and filters live in the URL so closing an overlay returns exactly here.
 */
const SLOT = 15;
const PX_PER_MIN = 1.2;

interface Props {
  readonly scope: AgendaScope;
  readonly resources: Resources;
  readonly initial: { readonly from: string; readonly to: string; readonly items: readonly Appointment[] } | null;
  readonly params: { readonly view: AgendaView; readonly date: string; readonly professionalId: string | null; readonly filter: AgendaFilter };
}

export function AgendaBoard({ scope, resources, initial, params }: Props) {
  const { t } = useApp();
  const router = useRouter();
  const pathname = usePathname();
  const search = useSearchParams();
  const toast = useToast();
  const mutate = useAgendaMutation();
  const f = useAgendaFormat(scope.timeZone);
  const { view, date, professionalId, filter } = params;
  const range = rangeOf(view === 'mes' ? 'dia' : view, date, weekStart);
  const data = useAgendaRange(scope, { ...range, professionalId }, initial && initial.from === range.from && initial.to === range.to ? initial.items : null);
  const { reload } = data;
  const { outbox } = usePwa();
  const [rawOverrides, setOverrides] = useState<Record<string, { startsAt: string; endsAt: string; professionalId: string | null; pending: boolean }>>({});

  const go = useCallback(
    (patch: Record<string, string | null>) => {
      const next = new URLSearchParams(search.toString());
      for (const [k, v] of Object.entries(patch)) {
        if (v === null) next.delete(k);
        else next.set(k, v);
      }
      router.replace(`${pathname}?${next.toString()}`, { scroll: false });
    },
    [router, pathname, search],
  );

  const pros = useMemo(() => {
    const active = resources.professionals.filter((p) => p.active && !p.archived);
    const visible = scope.caps.wide ? active : active.filter((p) => p.userId === scope.userId);
    return professionalId ? visible.filter((p) => p.userId === professionalId) : visible;
  }, [resources.professionals, scope.caps.wide, scope.userId, professionalId]);

  // Queued (offline) moves stay visible until the outbox has replayed them.
  const overrides = useMemo(
    () => Object.fromEntries(Object.entries(rawOverrides).filter(([id, v]) => !v.pending || outbox.some((e) => e.state === 'pending' && e.link?.endsWith(id)))),
    [rawOverrides, outbox],
  );

  const items = useMemo(() => {
    const list = data.items.map((a) => {
      const o = overrides[a.id];
      return o ? { ...a, startsAt: o.startsAt, endsAt: o.endsAt, professional: o.professionalId ? { id: o.professionalId, name: resources.professionals.find((p) => p.userId === o.professionalId)?.name ?? '' } : a.professional } : a;
    });
    if (filter === 'nao-confirmadas') return list.filter((a) => a.status === 'scheduled' && (a.confirmation.status === 'unconfirmed' || a.confirmation.status === 'requested'));
    if (filter === 'primeira-consulta') return list.filter((a) => a.patient.firstVisit && a.status !== 'cancelled');
    return list;
  }, [data.items, overrides, filter, resources.professionals]);

  const [series, setSeries] = useState<{ a: Appointment; startsAt: string; professionalId: string | null } | null>(null);

  const reschedule = useCallback(
    async (a: Appointment, startsAt: string, newProfessional: string | null, applyTo: 'this' | 'following' | 'all') => {
      const duration = new Date(a.endsAt).getTime() - new Date(a.startsAt).getTime();
      const endsAt = new Date(new Date(startsAt).getTime() + duration).toISOString();
      const proChange = newProfessional && newProfessional !== a.professional?.id ? newProfessional : null;
      setOverrides((o) => ({ ...o, [a.id]: { startsAt, endsAt, professionalId: proChange ?? a.professional?.id ?? null, pending: false } }));
      try {
        const r = await mutate(
          'POST',
          `/agenda/appointments/${a.id}/reschedule`,
          { startsAt, expectedVersion: a.version, applyTo, ...(proChange ? { professionalId: proChange } : {}) },
          t('agenda.outbox.reschedule', { patient: a.patient.displayName, when: f.dateTime(startsAt) }),
          `/agenda/consultas/${a.id}`,
        );
        if (r.status === 'queued') {
          setOverrides((o) => ({ ...o, [a.id]: { startsAt, endsAt, professionalId: proChange ?? a.professional?.id ?? null, pending: true } }));
          toast.info(t('agenda.offline.queued'));
        } else {
          toast.success(t('common.saved'));
          await reload();
          setOverrides((o) => {
            const { [a.id]: _done, ...rest } = o;
            return rest;
          });
        }
      } catch (error) {
        setOverrides((o) => {
          const { [a.id]: _drop, ...rest } = o;
          return rest;
        });
        const conflicts = conflictsOf(error);
        if (conflicts) toast.error(t('agenda.drag.conflict', { count: conflicts.length }));
        else if (error instanceof ApiError && error.code === 'conflict') toast.error(t('agenda.offline.changed'));
        else toast.error(error instanceof ApiError ? error.message : t('common.errorGeneric'));
        void reload();
      }
    },
    [mutate, t, f, toast, reload],
  );

  const onDrop = (a: Appointment, startsAt: string, newProfessional: string | null) => {
    if (startsAt === a.startsAt && (!newProfessional || newProfessional === a.professional?.id)) return;
    if (a.series) setSeries({ a, startsAt, professionalId: newProfessional });
    else void reschedule(a, startsAt, newProfessional, 'this');
  };

  const today = todayIn(scope.timeZone);
  const step = view === 'semana' ? 7 : 1;
  const shift = (n: number) => {
    if (view === 'mes') {
      const [y, m] = date.split('-').map(Number) as [number, number];
      const d = new Date(Date.UTC(y, m - 1 + n, 1));
      go({ dia: d.toISOString().slice(0, 10) });
    } else go({ dia: addDays(date, n * step) });
  };
  const title = view === 'mes' ? f.month(date) : view === 'semana' ? t('agenda.weekOf', { from: f.dayShort(range.from), to: f.dayShort(range.to) }) : f.day(date);
  const newHref = `/agenda/nova?dia=${date}${professionalId ? `&profissional=${professionalId}` : ''}`;
  const counted = items.filter((a) => a.status !== 'cancelled').length;

  return (
    <div className="agenda" data-view={view}>
      <div className="agenda-toolbar" role="toolbar" aria-label={t('agenda.toolbar')}>
        <div className="agenda-toolbar__nav">
          <IconButton aria-label={t('agenda.prev')} variant="ghost" size="sm" onClick={() => shift(-1)} icon={<Icon icon={CaretLeft} />} />
          <Button size="sm" variant="ghost" onClick={() => go({ dia: today })} disabled={date === today}>
            {t('agenda.today')}
          </Button>
          <IconButton aria-label={t('agenda.next')} variant="ghost" size="sm" onClick={() => shift(1)} icon={<Icon icon={CaretRight} />} />
          <h2 className="agenda-toolbar__title" aria-live="polite">
            {title}
          </h2>
        </div>
        <div className="agenda-toolbar__controls">
          <DatePicker size="sm" value={date} onValueChange={(v) => v && go({ dia: v })} aria-label={t('agenda.pickDate')} />
          <SegmentedControl
            size="sm"
            aria-label={t('agenda.viewLabel')}
            value={view}
            onValueChange={(v) => go({ vista: v === 'dia' ? null : v })}
            options={[
              { value: 'dia', label: t('agenda.view.day') },
              { value: 'semana', label: t('agenda.view.week') },
              { value: 'mes', label: t('agenda.view.month') },
            ]}
          />
          {scope.caps.wide && resources.professionals.length > 1 && (
            <Select
              size="sm"
              aria-label={t('agenda.professionalFilter')}
              value={professionalId ?? 'all'}
              onValueChange={(v) => go({ profissional: v === 'all' ? null : v })}
              options={[{ value: 'all', label: t('agenda.allProfessionals') }, ...resources.professionals.filter((p) => !p.archived).map((p) => ({ value: p.userId, label: p.name }))]}
            />
          )}
        </div>
        <div className="agenda-toolbar__actions">
          {scope.caps.book && (
            <Button size="sm" href={newHref} leadingIcon={<Icon icon={CalendarPlus} />}>
              {t('agenda.new')}
            </Button>
          )}
          {scope.caps.waitlistRead && (
            <Button size="sm" variant="ghost" href="/agenda/lista-de-espera" leadingIcon={<Icon icon={ListChecks} />}>
              {t('agenda.waitlist')}
            </Button>
          )}
          {scope.caps.availability && (
            <Button size="sm" variant="ghost" href={`/agenda/bloqueio?dia=${date}`} leadingIcon={<Icon icon={Prohibit} />}>
              {t('agenda.block')}
            </Button>
          )}
          {(scope.caps.resources || scope.caps.reminders) && (
            <Button size="sm" variant="ghost" href="/agenda/configuracoes" leadingIcon={<Icon icon={GearSix} />}>
              {t('agenda.settings')}
            </Button>
          )}
        </div>
      </div>

      {(data.offlineSince || data.unavailable) && (
        <p className="agenda-offline" role="status">
          <Icon icon={WifiSlash} />
          {data.unavailable ? t('agenda.offline.none') : t('agenda.offline.saved', { time: data.offlineSince ? f.time(new Date(data.offlineSince).toISOString()) : '' })}
        </p>
      )}
      <OutboxIssues />
      {filter && (
        <p className="agenda-filter">
          <Pill tone="ink" size="sm">
            {t(filter === 'nao-confirmadas' ? 'agenda.filter.unconfirmed' : 'agenda.filter.firstVisit')}
          </Pill>
          <button type="button" className="agenda-link" onClick={() => go({ filtro: null })}>
            {t('agenda.filter.clear')}
          </button>
        </p>
      )}
      {!scope.caps.wide && <p className="small muted">{t('agenda.ownOnly')}</p>}
      {Boolean(data.error) && (
        <p className="af-error-text" role="alert">
          {data.error instanceof ApiError ? data.error.message : t('common.errorGeneric')}{' '}
          <button type="button" className="agenda-link" onClick={() => void data.reload()}>
            <Icon icon={ArrowClockwise} /> {t('agenda.retry')}
          </button>
        </p>
      )}

      {view === 'mes' ? (
        <MonthGrid scope={scope} date={date} professionalId={professionalId} onPick={(d) => go({ vista: null, dia: d })} />
      ) : (
        <>
          <p className="small muted agenda-count">{t('agenda.count', { count: counted })}</p>
          <AgendaList days={view === 'semana' ? Array.from({ length: 7 }, (_, i) => addDays(range.from, i)) : [date]} items={items} timeZone={scope.timeZone} loading={data.loading && data.items.length === 0} newHref={scope.caps.book ? newHref : null} pending={overrides} />
          {view === 'dia' && dayColumns(pros, items, professionalId, scope).length === 0 && scope.caps.wide ? (
            <EmptyState
              icon={<Icon icon={UserCirclePlus} />}
              title={t('agenda.noProfessionals')}
              description={t('agenda.noProfessionalsBody')}
              action={
                scope.caps.resources ? (
                  <Button size="sm" href="/agenda/configuracoes?secao=profissionais">
                    {t('agenda.settings')}
                  </Button>
                ) : undefined
              }
            />
          ) : (
            <TimeGrid
              scope={scope}
              columns={
                view === 'semana'
                  ? Array.from({ length: 7 }, (_, i) => addDays(range.from, i)).map((d) => ({ key: d, date: d, professional: null, label: f.dayShort(d), today: d === today }))
                  : dayColumns(pros, items, professionalId, scope).map((p) => ({ key: p.userId, date, professional: p, label: p.name, today: date === today }))
              }
              items={items}
              canDrag={scope.caps.book}
              onDrop={onDrop}
              onPickSlot={(d, minutes, pro) => scope.caps.book && router.push(`/agenda/nova?inicio=${encodeURIComponent(toInstant(d, minutesToTime(minutes), scope.timeZone).toISOString())}${pro ? `&profissional=${pro}` : ''}`, { scroll: false })}
              pending={overrides}
            />
          )}
        </>
      )}

      {series && (
        <Modal
          open
          onOpenChange={(o) => !o && setSeries(null)}
          title={t('agenda.series.applyTitle')}
          description={t('agenda.series.applyBody')}
          footer={
            <Button variant="ghost" onClick={() => setSeries(null)}>
              {t('common.cancel')}
            </Button>
          }
        >
          <div className="stack">
            {(['this', 'following', 'all'] as const).map((k) => (
              <Button
                key={k}
                variant={k === 'this' ? 'primary' : 'ghost'}
                fullWidth
                onClick={() => {
                  const s = series;
                  setSeries(null);
                  void reschedule(s.a, s.startsAt, s.professionalId, k);
                }}
              >
                {t(k === 'this' ? 'agenda.series.this' : k === 'following' ? 'agenda.series.following' : 'agenda.series.all')}
              </Button>
            ))}
          </div>
        </Modal>
      )}
    </div>
  );
}

/**
 * Day columns: the professionals who attend here, plus anyone who has an appointment that day
 * without (or no longer with) an agenda profile — no appointment is ever hidden from the grid.
 */
function dayColumns(pros: Professional[], items: readonly Appointment[], professionalId: string | null, scope: AgendaScope): Professional[] {
  const extra = new Map<string, Professional>();
  for (const a of items) {
    const id = a.professional?.id;
    if (!id || pros.some((p) => p.userId === id) || extra.has(id)) continue;
    if (professionalId && id !== professionalId) continue;
    if (!scope.caps.wide && id !== scope.userId) continue;
    extra.set(id, { id, userId: id, name: a.professional?.name ?? '', color: null, defaultRoomId: null, slotMinutes: 15, active: true, archived: true, workingHours: [] });
  }
  return [...pros, ...extra.values()];
}

// ── Phone: a list per day ─────────────────────────────────────────────────────────────
function AgendaList({ days, items, timeZone, loading, newHref, pending }: { days: string[]; items: readonly Appointment[]; timeZone: string; loading: boolean; newHref: string | null; pending: Record<string, { pending: boolean }> }) {
  const { t } = useApp();
  const f = useAgendaFormat(timeZone);
  return (
    <div className="agenda-list">
      {days.map((d) => {
        const list = items.filter((a) => local(a.startsAt, timeZone).date === d).sort((a, b) => a.startsAt.localeCompare(b.startsAt));
        return (
          <section key={d} className="agenda-list__day" aria-label={f.day(d)}>
            {days.length > 1 && <h3 className="agenda-list__date">{f.day(d)}</h3>}
            {loading ? (
              <Skeleton height={64} />
            ) : list.length === 0 ? (
              <p className="small muted agenda-list__empty">
                {t('agenda.emptyDay')}{' '}
                {newHref && (
                  <Link href={days.length > 1 ? `/agenda/nova?dia=${d}` : newHref} scroll={false}>
                    {t('agenda.new')}
                  </Link>
                )}
              </p>
            ) : (
              <ol className="agenda-list__items">
                {list.map((a) => {
                  const pill = statusPill(a);
                  return (
                    <li key={a.id}>
                      <Link href={`/agenda/consultas/${a.id}`} scroll={false} className="agenda-row" data-status={a.status}>
                        <span className="agenda-row__time">{f.time(a.startsAt)}</span>
                        <span className="agenda-row__main">
                          <strong>{a.patient.displayName}</strong>
                          <span className="small muted">
                            {[a.procedure?.name ?? a.procedureSummary, a.professional?.name, a.room?.name, a.patient.firstVisit && a.status === 'scheduled' ? t('agenda.firstVisit') : null].filter(Boolean).join(' · ')}
                          </span>
                        </span>
                        <span className="agenda-row__pills">
                          {pending[a.id]?.pending && (
                            <Pill tone="warn" size="sm" icon={<Icon icon={ClockCounterClockwise} />}>
                              {t('agenda.offline.pending')}
                            </Pill>
                          )}
                          <Pill tone={pill.tone} size="sm">
                            {t(pill.key)}
                          </Pill>
                        </span>
                      </Link>
                    </li>
                  );
                })}
              </ol>
            )}
          </section>
        );
      })}
    </div>
  );
}

// ── Desktop: the time grid with drag to reschedule ────────────────────────────────────
interface Column {
  readonly key: string;
  readonly date: string;
  readonly professional: Professional | null;
  readonly label: string;
  readonly today: boolean;
}

interface Drag {
  readonly id: string;
  readonly startY: number;
  readonly startX: number;
  readonly originMinutes: number;
  readonly originColumn: string;
  minutes: number;
  column: string;
  moved: boolean;
}

function lanes(list: Appointment[]): Map<string, { lane: number; of: number }> {
  const sorted = [...list].sort((a, b) => a.startsAt.localeCompare(b.startsAt) || b.endsAt.localeCompare(a.endsAt));
  const out = new Map<string, { lane: number; of: number }>();
  let group: { id: string; lane: number; end: string }[] = [];
  let groupEnd = '';
  const flush = () => {
    const of = Math.max(1, ...group.map((g) => g.lane + 1));
    for (const g of group) out.set(g.id, { lane: g.lane, of });
    group = [];
  };
  for (const a of sorted) {
    if (group.length && a.startsAt >= groupEnd) flush();
    const used = new Set(group.filter((g) => g.end > a.startsAt).map((g) => g.lane));
    let lane = 0;
    while (used.has(lane)) lane++;
    group.push({ id: a.id, lane, end: a.endsAt });
    groupEnd = group.length === 1 || a.endsAt > groupEnd ? a.endsAt : groupEnd;
  }
  flush();
  return out;
}

function TimeGrid({
  scope,
  columns,
  items,
  canDrag,
  onDrop,
  onPickSlot,
  pending,
}: {
  scope: AgendaScope;
  columns: Column[];
  items: readonly Appointment[];
  canDrag: boolean;
  onDrop: (a: Appointment, startsAt: string, professionalId: string | null) => void;
  onPickSlot: (date: string, minutes: number, professionalId: string | null) => void;
  pending: Record<string, { pending: boolean }>;
}) {
  const { t } = useApp();
  const tz = scope.timeZone;
  const f = useAgendaFormat(tz);
  const placed = useMemo(
    () =>
      items
        .filter((a) => a.status !== 'cancelled')
        .map((a) => {
          const s = local(a.startsAt, tz);
          const e = local(a.endsAt, tz);
          const col = columns.find((c) => c.date === s.date && (!c.professional || c.professional.userId === a.professional?.id));
          return col ? { a, col: col.key, start: s.minutes, end: e.date === s.date ? Math.max(e.minutes, s.minutes + SLOT) : 24 * 60 } : null;
        })
        .filter((x): x is { a: Appointment; col: string; start: number; end: number } => !!x),
    [items, columns, tz],
  );
  const hours = useMemo(() => {
    const work = columns.flatMap((c) => (c.professional ? c.professional.workingHours : []));
    let from = 8 * 60;
    let to = 19 * 60;
    for (const w of work) {
      const [sh = 8, sm = 0] = w.start.split(':').map(Number);
      const [eh = 19, em = 0] = w.end.split(':').map(Number);
      from = Math.min(from, sh * 60 + sm);
      to = Math.max(to, eh * 60 + em);
    }
    for (const p of placed) {
      from = Math.min(from, p.start);
      to = Math.max(to, p.end);
    }
    return { from: Math.floor(from / 60) * 60, to: Math.min(24 * 60, Math.ceil(to / 60) * 60) };
  }, [columns, placed]);
  const height = (hours.to - hours.from) * PX_PER_MIN;
  const [drag, setDrag] = useState<Drag | null>(null);
  const dragRef = useRef<Drag | null>(null);
  const suppressClick = useRef(false);
  const [now, setNow] = useState(() => local(new Date(), tz));
  useEffect(() => {
    const id = setInterval(() => setNow(local(new Date(), tz)), 60_000);
    return () => clearInterval(id);
  }, [tz]);

  const onPointerDown = (e: ReactPointerEvent<HTMLAnchorElement>, p: { a: Appointment; col: string; start: number }) => {
    // Touch keeps scrolling; the appointment sheet has "Remarcar" (a single-pointer alternative).
    if (!canDrag || e.pointerType === 'touch' || e.button !== 0 || p.a.status !== 'scheduled') return;
    const d: Drag = { id: p.a.id, startY: e.clientY, startX: e.clientX, originMinutes: p.start, originColumn: p.col, minutes: p.start, column: p.col, moved: false };
    dragRef.current = d;
    setDrag(d);
    e.currentTarget.setPointerCapture(e.pointerId);
  };
  const onPointerMove = (e: ReactPointerEvent<HTMLAnchorElement>) => {
    const d = dragRef.current;
    if (!d) return;
    const dy = e.clientY - d.startY;
    const dx = e.clientX - d.startX;
    if (!d.moved && Math.abs(dy) < 4 && Math.abs(dx) < 4) return;
    const minutes = Math.max(hours.from, Math.min(hours.to - SLOT, d.originMinutes + Math.round(dy / PX_PER_MIN / SLOT) * SLOT));
    const el = document.elementsFromPoint(e.clientX, e.clientY).find((x) => (x as HTMLElement).dataset?.agendaColumn) as HTMLElement | undefined;
    const next: Drag = { ...d, moved: true, minutes, column: el?.dataset.agendaColumn ?? d.column };
    dragRef.current = next;
    setDrag(next);
  };
  const onPointerUp = (p: { a: Appointment }) => {
    const d = dragRef.current;
    dragRef.current = null;
    setDrag(null);
    if (!d || !d.moved) return;
    suppressClick.current = true;
    const col = columns.find((c) => c.key === d.column);
    if (!col) return;
    const startsAt = toInstant(col.date, minutesToTime(d.minutes), tz).toISOString();
    onDrop(p.a, startsAt, col.professional?.userId ?? null);
  };

  if (columns.length === 0) return null;
  return (
    <div className="agenda-grid-wrap">
      <div className="agenda-grid" style={{ ['--agenda-cols' as string]: columns.length, ['--agenda-height' as string]: `${height}px` }}>
        <div className="agenda-grid__corner" aria-hidden="true" />
        {columns.map((c) => (
          <div key={c.key} className="agenda-grid__head" data-today={c.today || undefined}>
            {c.professional && <span className="agenda-dot" style={{ background: c.professional.color ?? 'var(--af-muted-2)' }} aria-hidden="true" />}
            {c.label}
          </div>
        ))}
        <div className="agenda-grid__hours" aria-hidden="true">
          {Array.from({ length: (hours.to - hours.from) / 60 }, (_, i) => (
            <span key={i} style={{ top: i * 60 * PX_PER_MIN }}>
              {minutesToTime(hours.from + i * 60)}
            </span>
          ))}
        </div>
        {columns.map((c) => (
          <div key={c.key} className="agenda-grid__col" data-agenda-column={c.key} data-testid={`agenda-column-${c.key}`}>
            {/* Clicking an empty time books it; keyboard users have the "Nova consulta" button. */}
            <button
              type="button"
              tabIndex={-1}
              className="agenda-grid__slots"
              aria-label={t('agenda.newIn', { column: c.label })}
              onClick={(e) => {
                const rect = e.currentTarget.getBoundingClientRect();
                const minutes = hours.from + Math.floor((e.clientY - rect.top) / PX_PER_MIN / SLOT) * SLOT;
                onPickSlot(c.date, minutes, c.professional?.userId ?? null);
              }}
            />
            {c.today && now.minutes >= hours.from && now.minutes <= hours.to && <span className="agenda-now" style={{ top: (now.minutes - hours.from) * PX_PER_MIN }} aria-hidden="true" />}
            {(() => {
              const inCol = placed.filter((p) => (drag?.id === p.a.id ? drag.column : p.col) === c.key);
              const lay = lanes(inCol.map((p) => p.a));
              return inCol.map((p) => {
                const dragging = drag?.id === p.a.id && drag.moved;
                const start = dragging ? drag.minutes : p.start;
                const l = lay.get(p.a.id) ?? { lane: 0, of: 1 };
                const pill = statusPill(p.a);
                return (
                  <Link
                    key={p.a.id}
                    href={`/agenda/consultas/${p.a.id}`}
                    scroll={false}
                    draggable={false}
                    className="agenda-block"
                    data-status={p.a.status}
                    data-tone={p.a.procedure?.category === 'toxin' ? 'toxin' : p.a.procedure?.category === 'filler' ? 'filler' : undefined}
                    data-dragging={dragging || undefined}
                    data-pending={pending[p.a.id]?.pending || undefined}
                    data-testid={`agenda-block-${p.a.id}`}
                    aria-label={t('agenda.blockLabel', { time: f.time(p.a.startsAt), patient: p.a.patient.displayName, status: t(pill.key) })}
                    style={{ top: (start - hours.from) * PX_PER_MIN, height: Math.max(SLOT, p.end - p.start) * PX_PER_MIN - 2, left: `calc(${(l.lane / l.of) * 100}% + 2px)`, width: `calc(${100 / l.of}% - 4px)`, borderColor: p.a.professional ? (scope && columns.find((x) => x.professional?.userId === p.a.professional?.id)?.professional?.color) ?? undefined : undefined }}
                    onPointerDown={(e) => onPointerDown(e, p)}
                    onPointerMove={onPointerMove}
                    onPointerUp={() => onPointerUp(p)}
                    onPointerCancel={() => {
                      dragRef.current = null;
                      setDrag(null);
                    }}
                    onClickCapture={(e) => {
                      if (suppressClick.current) {
                        suppressClick.current = false;
                        e.preventDefault();
                      }
                    }}
                  >
                    <span className="agenda-block__time">{dragging ? minutesToTime(start) : f.time(p.a.startsAt)}</span>
                    <span className="agenda-block__name">{p.a.patient.displayName}</span>
                    <span className="agenda-block__meta">{[p.a.procedure?.name ?? p.a.procedureSummary, p.a.room?.name].filter(Boolean).join(' · ')}</span>
                    <span className="agenda-block__pill" data-tone={pill.tone}>
                      {pending[p.a.id]?.pending ? t('agenda.offline.pending') : t(pill.key)}
                    </span>
                  </Link>
                );
              });
            })()}
          </div>
        ))}
      </div>
      {canDrag && <p className="small muted agenda-hint">{t('agenda.drag.hint')}</p>}
    </div>
  );
}

// ── Month ─────────────────────────────────────────────────────────────────────────────
function MonthGrid({ scope, date, professionalId, onPick }: { scope: AgendaScope; date: string; professionalId: string | null; onPick: (d: string) => void }) {
  const { t, locale } = useApp();
  const { api } = useApi();
  const month = date.slice(0, 7);
  const key = `${month}:${professionalId ?? ''}`;
  const [result, setResult] = useState<{ key: string; data: Month | null; failed: boolean } | null>(null);
  useEffect(() => {
    let live = true;
    void api
      .GET('/agenda/clinics/{clinicId}/month', { params: { path: { clinicId: scope.clinicId }, query: { month, ...(professionalId ? { professionalId } : {}) } } })
      .then((r) => {
        if (live) setResult({ key, data: r.data ?? null, failed: !r.data });
      })
      .catch(() => {
        if (live) setResult({ key, data: null, failed: true });
      });
    return () => {
      live = false;
    };
  }, [api, scope.clinicId, month, professionalId, key]);
  const data = result?.key === key ? result.data : null;
  const failed = result?.key === key && result.failed;
  const first = `${month}-01`;
  const start = weekStart(first);
  const cells = Array.from({ length: 42 }, (_, i) => addDays(start, i));
  const weekdays = Array.from({ length: 7 }, (_, i) => new Intl.DateTimeFormat(locale, { weekday: 'short', timeZone: 'UTC' }).format(new Date(`${addDays(start, i)}T12:00:00Z`)));
  const today = todayIn(scope.timeZone);
  if (failed) return <p className="af-error-text">{t('common.errorGeneric')}</p>;
  return (
    <div className="agenda-month" role="grid" aria-label={t('agenda.view.month')}>
      {weekdays.map((w) => (
        <span key={w} className="agenda-month__wd" role="columnheader">
          {w}
        </span>
      ))}
      {cells.map((d) => {
        const day = data?.days.find((x) => x.date === d);
        const inMonth = d.startsWith(month);
        return (
          <button key={d} type="button" role="gridcell" className="agenda-month__cell" data-out={!inMonth || undefined} data-today={d === today || undefined} onClick={() => onPick(d)} aria-label={`${d}: ${t('agenda.count', { count: day?.total ?? 0 })}`}>
            <span className="agenda-month__num">{Number(d.slice(8))}</span>
            {day && day.total > 0 && <span className="agenda-month__total">{t('agenda.count', { count: day.total })}</span>}
            {day && day.confirmed > 0 && <span className="agenda-month__sub">{t('agenda.month.confirmed', { count: day.confirmed })}</span>}
            {day && day.cancelled > 0 && <span className="agenda-month__sub agenda-month__sub--muted">{t('agenda.month.cancelled', { count: day.cancelled })}</span>}
          </button>
        );
      })}
    </div>
  );
}
