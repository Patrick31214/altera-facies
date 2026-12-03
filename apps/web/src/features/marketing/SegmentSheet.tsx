'use client';

import { ApiError } from '@af/sdk';
import {
  Button,
  Checkbox,
  Eyebrow,
  Field,
  Icon,
  IconButton,
  NumberInput,
  Pill,
  SegmentedControl,
  Select,
  Skeleton,
  Textarea,
  TextInput,
  ToggleRow,
  useToast,
} from '@af/ui';
import { X } from '@af/ui/icons';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { useCallback, useEffect, useRef, useState } from 'react';
import { RouteSheet, useOverlay } from '@/components/overlay/RouteOverlay';
import { ReasonModal } from '@/features/founder/ReasonModal';
import type { MessageKey } from '@/i18n';
import { useApi } from '@/lib/api/client';
import { useApp } from '@/lib/app-context';
import { errorText, fieldText, P, useMktFormat } from './shared';
import {
  CHANNELS,
  cleanFilters,
  preferencesHref,
  PROCEDURE_CATEGORIES,
  type ExclusionReason,
  type Segment,
  type SegmentCount,
  type SegmentFilters,
} from './types';
import './marketing.css';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * An audience (sheet over the audiences list): saved filters over the patients of the unit (or of the
 * whole organization) with a live count of who matches and who can actually be reached on each
 * channel (marketing consent and the channel's opt-in). `segmentId` absent = a new audience;
 * `?procedimento=<id>` starts it from a procedure (the "top procedures" insight).
 */
export function SegmentSheet({ mode, segmentId }: { mode: 'intercepted' | 'page'; segmentId?: string }) {
  const { t } = useApp();
  return (
    <RouteSheet
      mode={mode}
      parentHref="/marketing/publicos"
      size="lg"
      title={segmentId ? t('marketing.segment.title') : t('marketing.segments.new')}
      eyebrow={t('marketing.title')}
    >
      <SegmentBody segmentId={segmentId ?? null} />
    </RouteSheet>
  );
}

interface Procedure {
  id: string;
  name: string;
  category: string;
}

function SegmentBody({ segmentId }: { segmentId: string | null }) {
  const { t, can, selection } = useApp();
  const { call } = useApi();
  const toast = useToast();
  const overlay = useOverlay();
  const params = useSearchParams();
  const editable = can(P.segmentManage);
  const [segment, setSegment] = useState<Segment | null>(null);
  const [missing, setMissing] = useState(false);
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [orgWide, setOrgWide] = useState(false);
  const [filters, setFilters] = useState<SegmentFilters>(() => {
    const p = params.get('procedimento');
    return p && UUID.test(p) ? { procedureIds: [p] } : {};
  });
  const [procedures, setProcedures] = useState<Procedure[] | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [archiveOpen, setArchiveOpen] = useState(false);

  useEffect(() => {
    call((api) => api.GET('/procedures', { params: { query: {} } })).then(
      (r) =>
        setProcedures(
          r.items.filter((x) => x.active).map((x) => ({ id: x.id, name: x.name, category: x.category })),
        ),
      () => setProcedures([]),
    );
  }, [call]);

  useEffect(() => {
    if (!segmentId) return;
    call((api) => api.GET('/marketing/segments/{segmentId}', { params: { path: { segmentId } } })).then(
      (s) => {
        setSegment(s);
        setName(s.name);
        setDescription(s.description ?? '');
        setOrgWide(s.clinicId === null);
        setFilters(s.filters);
      },
      (e: unknown) => {
        if (e instanceof ApiError && (e.status === 403 || e.status === 404)) setMissing(true);
      },
    );
  }, [call, segmentId]);

  const save = async () => {
    setBusy('save');
    setError(null);
    const body = {
      name: name.trim(),
      description: description.trim() || null,
      filters: cleanFilters(filters),
    };
    try {
      if (segmentId)
        await call((api) =>
          api.PATCH('/marketing/segments/{segmentId}', { params: { path: { segmentId } }, body }),
        );
      else
        await call((api) =>
          api.POST('/marketing/segments', {
            body: { ...body, clinicId: orgWide ? null : selection.clinicId },
          }),
        );
      overlay.closeAfterSave(segmentId ? undefined : t('marketing.segment.created'));
    } catch (e) {
      setError(e);
      toast.error(errorText(t, e));
    } finally {
      setBusy(null);
    }
  };

  if (missing) return <p>{t('marketing.err.notFound')}</p>;
  if (segmentId && !segment) return <Skeleton height={360} />;
  const readOnly = !editable || !!segment?.archived;
  const clinicId = segment ? segment.clinicId : orgWide ? null : selection.clinicId;

  return (
    <div className="mkt-form">
      <LiveCount filters={filters} clinicId={clinicId} segmentId={segmentId} />

      {segment?.archived && (
        <p className="mkt-note" data-tone="warn">
          {t('marketing.segment.archivedNote')}
        </p>
      )}

      <Field label={t('marketing.segment.name')} required error={fieldText(t, error, 'name')}>
        <TextInput
          value={name}
          maxLength={120}
          readOnly={readOnly}
          onChange={(e) => setName(e.target.value)}
        />
      </Field>
      <Field label={t('marketing.segment.description')} optional>
        <Textarea
          value={description}
          rows={2}
          maxLength={500}
          readOnly={readOnly}
          onChange={(e) => setDescription(e.target.value)}
        />
      </Field>
      {!segmentId ? (
        <Field label={t('marketing.segment.scope')}>
          <SegmentedControl
            aria-label={t('marketing.segment.scope')}
            value={orgWide ? 'org' : 'unit'}
            onValueChange={(v) => setOrgWide(v === 'org')}
            options={[
              { value: 'unit', label: t('marketing.segment.scopeUnit') },
              { value: 'org', label: t('marketing.segment.scopeOrg') },
            ]}
          />
        </Field>
      ) : (
        <p className="mkt-muted">
          {segment?.clinicId ? t('marketing.segment.scopeUnit') : t('marketing.segment.scopeOrg')}
        </p>
      )}

      <FilterEditor
        filters={filters}
        onChange={setFilters}
        procedures={procedures}
        readOnly={readOnly}
        error={error}
      />

      <p className="mkt-muted">{t('marketing.segment.consentNote')}</p>

      {!readOnly && (
        <div className="mkt-actions">
          <Button loading={busy === 'save'} disabled={name.trim().length < 2} onClick={() => void save()}>
            {segmentId ? t('common.save') : t('marketing.segment.create')}
          </Button>
          {segment && !segment.archived && (
            <Button variant="quiet" onClick={() => setArchiveOpen(true)}>
              {t('marketing.segment.archive')}
            </Button>
          )}
        </div>
      )}
      {segment?.archived && editable && (
        <Button
          variant="ghost"
          loading={busy === 'restore'}
          onClick={() => {
            setBusy('restore');
            call((api) =>
              api.POST('/marketing/segments/{segmentId}/restore', {
                params: { path: { segmentId: segment.id } },
                body: {},
              }),
            )
              .then(
                () => overlay.closeAfterSave(),
                (e: unknown) => toast.error(errorText(t, e)),
              )
              .finally(() => setBusy(null));
          }}
        >
          {t('marketing.restore')}
        </Button>
      )}

      {segment && can(P.audience) && <Members segmentId={segment.id} />}

      {segment && (
        <ReasonModal
          open={archiveOpen}
          onOpenChange={setArchiveOpen}
          title={t('marketing.segment.archive')}
          description={t('marketing.archiveBody')}
          confirmLabel={t('marketing.segment.archive')}
          onConfirm={async (reason) => {
            try {
              await call((api) =>
                api.POST('/marketing/segments/{segmentId}/archive', {
                  params: { path: { segmentId: segment.id } },
                  body: { reason },
                }),
              );
              overlay.closeAfterSave();
            } catch (e) {
              toast.error(errorText(t, e));
              throw e;
            }
          }}
        />
      )}
    </div>
  );
}

/** The live count: matched patients and who is reachable per channel, recounted as the filters change. */
function LiveCount({
  filters,
  clinicId,
  segmentId,
}: {
  filters: SegmentFilters;
  clinicId: string | null;
  segmentId: string | null;
}) {
  const { t } = useApp();
  const { call } = useApi();
  const f = useMktFormat();
  const [count, setCount] = useState<SegmentCount | null>(null);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const seq = useRef(0);
  const key = JSON.stringify(cleanFilters(filters));

  const recount = useCallback(() => {
    const mine = ++seq.current;
    setLoading(true);
    call((api) =>
      api.POST('/marketing/segments/count', {
        body: { filters: JSON.parse(key) as SegmentFilters, clinicId, ...(segmentId ? { segmentId } : {}) },
      }),
    ).then(
      (c) => {
        if (mine !== seq.current) return;
        setCount(c);
        setFailed(false);
        setLoading(false);
      },
      () => {
        if (mine !== seq.current) return;
        setFailed(true);
        setLoading(false);
      },
    );
  }, [call, key, clinicId, segmentId]);

  useEffect(() => {
    const timer = setTimeout(recount, 450);
    return () => clearTimeout(timer);
  }, [recount]);

  return (
    <div className="mkt-count" role="status" aria-live="polite" aria-busy={loading}>
      <span className="mkt-muted">{t('marketing.segment.liveCount')}</span>
      {failed ? (
        <span>{t('marketing.segment.countFailed')}</span>
      ) : !count ? (
        <Skeleton height={32} />
      ) : (
        <>
          <span className="mkt-count__figure">
            {t('marketing.segment.matched', { n: f.num(count.matched) })}
          </span>
          <span className="mkt-muted">
            {CHANNELS.map((ch) =>
              t('marketing.segment.reachable', {
                channel: t(`marketing.channel.${ch}`),
                n: f.num(count.eligible[ch]),
              }),
            ).join(' · ')}
          </span>
          {CHANNELS.map((ch) => {
            const ex = Object.entries(count.excluded[ch]).filter(([, n]) => (n ?? 0) > 0) as [
              ExclusionReason,
              number,
            ][];
            if (!ex.length) return null;
            return (
              <span key={ch} className="mkt-muted">
                {t('marketing.segment.excludedOn', { channel: t(`marketing.channel.${ch}`) })}{' '}
                {ex.map(([r, n]) => `${t(`marketing.reason.${r}`)} ${f.num(n)}`).join(' · ')}
              </span>
            );
          })}
        </>
      )}
    </div>
  );
}

function RangeFields({
  label,
  min,
  max,
  onChange,
  readOnly,
  unit,
  error,
}: {
  label: string;
  min: number | undefined;
  max: number | undefined;
  onChange: (min: number | undefined, max: number | undefined) => void;
  readOnly: boolean;
  unit?: string;
  error?: string;
}) {
  const { t } = useApp();
  return (
    <fieldset className="mkt-fieldset">
      <legend>{label}</legend>
      <div className="mkt-two">
        <Field label={t('marketing.filter.from')} optional>
          <NumberInput
            value={min ?? null}
            min={0}
            max={36500}
            decimals={0}
            unit={unit}
            readOnly={readOnly}
            onValueChange={(v) => onChange(v ?? undefined, max)}
          />
        </Field>
        <Field label={t('marketing.filter.to')} optional error={error}>
          <NumberInput
            value={max ?? null}
            min={0}
            max={36500}
            decimals={0}
            unit={unit}
            readOnly={readOnly}
            onValueChange={(v) => onChange(min, v ?? undefined)}
          />
        </Field>
      </div>
    </fieldset>
  );
}

/** The filters of an audience, grouped as the person thinks about them. */
function FilterEditor({
  filters,
  onChange,
  procedures,
  readOnly,
  error,
}: {
  filters: SegmentFilters;
  onChange: (f: SegmentFilters) => void;
  procedures: Procedure[] | null;
  readOnly: boolean;
  error: unknown;
}) {
  const { t } = useApp();
  const set = <K extends keyof SegmentFilters>(k: K, v: SegmentFilters[K]) =>
    onChange({ ...filters, [k]: v });
  const cats = filters.procedureCategories ?? [];
  const procIds = filters.procedureIds ?? [];
  const days = t('marketing.unit.daysShort');

  return (
    <>
      <fieldset className="mkt-fieldset">
        <legend>{t('marketing.filter.procedures')}</legend>
        <div className="mkt-chips">
          {PROCEDURE_CATEGORIES.map((c) => (
            <Checkbox
              key={c}
              label={t(`marketing.category.${c}` as MessageKey)}
              checked={cats.includes(c)}
              disabled={readOnly}
              onCheckedChange={(on) =>
                set('procedureCategories', on ? [...cats, c] : cats.filter((x) => x !== c))
              }
            />
          ))}
        </div>
        {procedures && procedures.length > 0 && (
          <>
            {procIds.length > 0 && (
              <ul className="mkt-chips" aria-label={t('marketing.filter.specific')}>
                {procIds.map((id) => (
                  <li key={id}>
                    <Pill tone="neutral">
                      {procedures.find((p) => p.id === id)?.name ?? t('marketing.filter.unknownProcedure')}
                      {!readOnly && (
                        <IconButton
                          icon={<Icon icon={X} />}
                          size="sm"
                          variant="plain"
                          aria-label={t('marketing.filter.removeProcedure')}
                          onClick={() =>
                            set(
                              'procedureIds',
                              procIds.filter((x) => x !== id),
                            )
                          }
                        />
                      )}
                    </Pill>
                  </li>
                ))}
              </ul>
            )}
            {!readOnly && (
              <Field label={t('marketing.filter.addProcedure')} optional>
                <Select
                  value=""
                  onValueChange={(v) => set('procedureIds', [...procIds, v])}
                  options={procedures
                    .filter((p) => !procIds.includes(p.id))
                    .map((p) => ({ value: p.id, label: p.name }))}
                />
              </Field>
            )}
          </>
        )}
        <ToggleRow
          label={t('marketing.filter.due')}
          description={t('marketing.filter.dueHint')}
          checked={!!filters.dueForMaintenance}
          disabled={readOnly}
          onCheckedChange={(v) => set('dueForMaintenance', v || undefined)}
          togglePosition="end"
        />
      </fieldset>

      <fieldset className="mkt-fieldset">
        <legend>{t('marketing.filter.relationship')}</legend>
        <RangeFields
          label={t('marketing.filter.lastVisit')}
          unit={days}
          min={filters.lastVisit?.minDaysAgo}
          max={filters.lastVisit?.maxDaysAgo}
          readOnly={readOnly}
          error={fieldText(t, error, 'filters.lastVisit.maxDaysAgo')}
          onChange={(a, b) => set('lastVisit', { minDaysAgo: a, maxDaysAgo: b })}
        />
        <RangeFields
          label={t('marketing.filter.visits')}
          min={filters.visits?.min}
          max={filters.visits?.max}
          readOnly={readOnly}
          error={fieldText(t, error, 'filters.visits.max')}
          onChange={(a, b) => set('visits', { min: a, max: b })}
        />
        <ToggleRow
          label={t('marketing.filter.churn')}
          description={t('marketing.filter.churnHint')}
          checked={!!filters.churnRisk}
          disabled={readOnly}
          onCheckedChange={(v) => set('churnRisk', v || undefined)}
          togglePosition="end"
        />
        <ToggleRow
          label={t('marketing.filter.noUpcoming')}
          checked={!!filters.noUpcomingAppointment}
          disabled={readOnly}
          onCheckedChange={(v) => set('noUpcomingAppointment', v || undefined)}
          togglePosition="end"
        />
        <div className="mkt-two">
          <Field label={t('marketing.filter.newWithin')} optional>
            <NumberInput
              value={filters.newWithinDays ?? null}
              min={1}
              max={3650}
              decimals={0}
              unit={days}
              readOnly={readOnly}
              onValueChange={(v) => set('newWithinDays', v ?? undefined)}
            />
          </Field>
          <Field label={t('marketing.filter.noShowWithin')} optional>
            <NumberInput
              value={filters.noShowWithinDays ?? null}
              min={1}
              max={3650}
              decimals={0}
              unit={days}
              readOnly={readOnly}
              onValueChange={(v) => set('noShowWithinDays', v ?? undefined)}
            />
          </Field>
        </div>
      </fieldset>

      <RangeFields
        label={t('marketing.filter.age')}
        unit={t('marketing.unit.years')}
        min={filters.age?.min}
        max={filters.age?.max}
        readOnly={readOnly}
        error={fieldText(t, error, 'filters.age.max')}
        onChange={(a, b) => set('age', { min: a, max: b })}
      />
    </>
  );
}

interface Member {
  patientId: string;
  name: string;
  lastVisitAt: string | null;
  whatsapp: string;
  email: string;
}

/** Who is in the audience now (an audited read), each opening their marketing preferences. */
function Members({ segmentId }: { segmentId: string }) {
  const { t, can } = useApp();
  const { call } = useApi();
  const f = useMktFormat();
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState<Member[] | null>(null);
  const [cursor, setCursor] = useState<string | null>(null);

  const page = useCallback(
    (after: string | null) =>
      call((api) =>
        api.GET('/marketing/segments/{segmentId}/members', {
          params: { path: { segmentId }, query: { limit: 50, cursor: after ?? undefined } },
        }),
      ),
    [call, segmentId],
  );
  useEffect(() => {
    if (!open) return;
    page(null).then(
      (r) => {
        setItems(r.items);
        setCursor(r.nextCursor);
      },
      () => setItems([]),
    );
  }, [open, page]);

  const reach = (ch: 'whatsapp' | 'email', v: string) =>
    v === 'reachable'
      ? t('marketing.member.reachable', { channel: t(`marketing.channel.${ch}`) })
      : `${t(`marketing.channel.${ch}`)}: ${t(`marketing.reason.${v}` as MessageKey)}`;

  if (!open)
    return (
      <Button variant="ghost" size="sm" onClick={() => setOpen(true)}>
        {t('marketing.members.show')}
      </Button>
    );

  return (
    <section className="mkt-form" aria-label={t('marketing.members.title')}>
      <Eyebrow>{t('marketing.members.title')}</Eyebrow>
      {!items ? (
        <Skeleton height={120} />
      ) : items.length === 0 ? (
        <p className="mkt-muted">{t('marketing.members.none')}</p>
      ) : (
        <ul className="mkt-list">
          {items.map((m) => {
            const inner = (
              <>
                <span className="mkt-row__main">
                  <span className="mkt-row__title">{m.name}</span>
                  <span className="mkt-muted">
                    {m.lastVisitAt
                      ? t('marketing.member.lastVisit', { date: f.date(m.lastVisitAt) })
                      : t('marketing.member.noVisit')}
                  </span>
                  <span className="mkt-muted">
                    {reach('whatsapp', m.whatsapp)} · {reach('email', m.email)}
                  </span>
                </span>
              </>
            );
            return (
              <li key={m.patientId}>
                {can(P.prefRead) ? (
                  <Link href={preferencesHref(m.patientId)} className="mkt-row" scroll={false}>
                    {inner}
                  </Link>
                ) : (
                  <div className="mkt-row">{inner}</div>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {cursor && (
        <Button
          variant="ghost"
          size="sm"
          onClick={() =>
            void page(cursor).then((r) => {
              setItems((prev) => [...(prev ?? []), ...r.items]);
              setCursor(r.nextCursor);
            })
          }
        >
          {t('marketing.loadMore')}
        </Button>
      )}
    </section>
  );
}
