'use client';

import { Button, Checkbox, EmptyState, Field, Icon, Modal, NumberInput, Pill, Select, Textarea, TextInput, useToast } from '@af/ui';
import { ClipboardText, FloppyDisk, NotePencil, Plus, ShieldCheck, Trash } from '@af/ui/icons';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { MessageKey, TFunction } from '@/i18n';
import { useApi } from '@/lib/api/client';
import { useApp } from '@/lib/app-context';
import { TREATMENT_REGIONS } from '../face3d/pages/treatmentRegions';
import { useFmt } from '../founder/shared';
import { useQty } from './format';
import { alertsToAcknowledge, failedApplicationId, sessionFailure } from './errors';
import {
  applicationPayload,
  applicationProblems,
  fromRecordApplication,
  intercurrenceLines,
  involvesFiller,
  lotChoices,
  newApplication,
  withLot,
  DEFAULT_UNIT,
  type ApplicationDraft,
  type LotProblem,
} from './logic';
import type { SessionData } from './SessionSheet';
import { PRODUCT_KINDS, SIDES, TRACKED_KINDS, UNITS, type ClinicalRecord, type ProductKind, type Side, type StockLot, type StockUnit } from './types';

const regionKey = (id: string) => `voice.region.${id}` as MessageKey;
const PROBLEM_KEY: Record<LotProblem, MessageKey> = {
  lot_required: 'records.err.lotMissing',
  lot_expired: 'records.err.lotExpired',
  lot_unavailable: 'records.err.lotUnavailable',
  insufficient: 'records.err.insufficient',
  unit_mismatch: 'records.err.unitMismatch',
  quantity_required: 'records.err.quantity',
  region_required: 'records.err.region',
};

/** The unit's lots in stock (FEFO), read in pages; null without access to the stock. */
function useLots() {
  const { can } = useApp();
  const { call } = useApi();
  const [lots, setLots] = useState<StockLot[] | null>(null);
  const fetchLots = useCallback(async (): Promise<StockLot[] | null> => {
    if (!can('stock.lot.read')) return null;
    const all: StockLot[] = [];
    let cursor: string | null = null;
    for (let page = 0; page < 5; page++) {
      const r: { items: StockLot[]; nextCursor: string | null } = await call((api) => api.GET('/stock/lots', { params: { query: { inStock: true, limit: 100, ...(cursor ? { cursor } : {}) } } }));
      all.push(...r.items);
      cursor = r.nextCursor;
      if (!cursor) break;
    }
    return all;
  }, [call, can]);
  useEffect(() => {
    let live = true;
    fetchLots().then(
      (l) => live && setLots(l),
      () => live && setLots([]),
    );
    return () => {
      live = false;
    };
  }, [fetchLots]);
  const reloadLots = useCallback(async () => setLots(await fetchLots()), [fetchLots]);
  return { lots, reloadLots };
}

/**
 * The clinical record of the session: a draft with the products applied — each product by lot, picked
 * from the unit's stock with its expiry (expired lots refused), units or volume, region, depth and
 * technique — saved (the stock is deducted from those lots once), then signed (step-up, by the
 * professional who treated). A signed record never changes: corrections are amendments with a reason.
 */
export function RecordPanel({ data, reload }: { data: SessionData; reload: () => Promise<unknown> }) {
  const { t, can, session: me } = useApp();
  const records = data.records ?? [];
  const { lots, reloadLots } = useLots();
  const [creating, setCreating] = useState(false);
  const s = data.session;
  const canWrite = can('clinical.record.write') && s.status !== 'cancelled' && s.status !== 'no_show';
  const refresh = async () => {
    await Promise.all([reload(), reloadLots().catch(() => undefined)]);
  };

  return (
    <section className="session-card" aria-labelledby="session-record-title">
      <header className="session-card__head">
        <h3 id="session-record-title" className="session-card__title">
          <Icon icon={ClipboardText} /> {t('records.title')}
        </h3>
        {canWrite && !creating && records.length > 0 && (
          <Button size="sm" variant="quiet" leadingIcon={<Icon icon={Plus} />} onClick={() => setCreating(true)}>
            {t('records.another')}
          </Button>
        )}
      </header>
      {records.length === 0 && !creating && (
        <EmptyState
          size="compact"
          title={t('records.empty')}
          description={canWrite ? t('records.emptyHint') : undefined}
          action={
            canWrite ? (
              <Button size="sm" leadingIcon={<Icon icon={NotePencil} />} onClick={() => setCreating(true)}>
                {t('records.start')}
              </Button>
            ) : undefined
          }
        />
      )}
      {creating && (
        <RecordEditor
          record={null}
          data={data}
          lots={lots}
          onCancel={() => setCreating(false)}
          onSaved={async () => {
            setCreating(false);
            await refresh();
          }}
        />
      )}
      {records.map((r) =>
        r.status === 'draft' && canWrite ? (
          <DraftRecord key={r.id} record={r} data={data} lots={lots} mine={r.professionalId === me?.user.id} onChanged={refresh} />
        ) : (
          <SignedRecord key={r.id} record={r} onChanged={refresh} />
        ),
      )}
    </section>
  );
}

function DraftRecord({ record, data, lots, mine, onChanged }: { record: ClinicalRecord; data: SessionData; lots: StockLot[] | null; mine: boolean; onChanged: () => Promise<void> }) {
  const { t, can } = useApp();
  const [dirty, setDirty] = useState(false);
  const [signing, setSigning] = useState(false);
  return (
    <article className="record" aria-label={t('records.draftLabel')}>
      <div className="record__head">
        <Pill size="sm" tone="warn">
          {t('records.status.draft')}
        </Pill>
        <span className="muted small">{record.professionalName}</span>
      </div>
      <RecordEditor record={record} data={data} lots={lots} onDirty={setDirty} onSaved={onChanged} />
      {can('clinical.record.sign') && mine && (
        <div className="session-card__actions">
          {dirty && <span className="muted small">{t('records.saveBeforeSign')}</span>}
          <Button variant="nacre" leadingIcon={<Icon icon={ShieldCheck} />} disabled={dirty} onClick={() => setSigning(true)}>
            {t('records.sign')}
          </Button>
        </div>
      )}
      {can('clinical.record.sign') && !mine && <p className="muted small">{t('records.signOnlyProfessional')}</p>}
      <SignModal open={signing} onOpenChange={setSigning} record={record} onSigned={onChanged} />
    </article>
  );
}

function SignModal({ open, onOpenChange, record, onSigned }: { open: boolean; onOpenChange: (o: boolean) => void; record: ClinicalRecord; onSigned: () => Promise<void> }) {
  const { t } = useApp();
  const { call } = useApi();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const sign = async () => {
    setBusy(true);
    try {
      await call((api) => api.POST('/records/{recordId}/sign', { params: { path: { recordId: record.id } }, body: {} }));
      toast.success(t('records.signed'));
      onOpenChange(false);
      await onSigned();
    } catch (e) {
      toast.error(sessionFailure(t, e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal
      open={open}
      onOpenChange={onOpenChange}
      size="sm"
      title={t('records.signTitle')}
      description={t('records.signDescription')}
      footer={
        <>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            {t('records.cancel')}
          </Button>
          <Button variant="nacre" loading={busy} onClick={() => void sign()}>
            {t('records.signConfirm')}
          </Button>
        </>
      }
    >
      <RecordSummary record={record} />
    </Modal>
  );
}

function SignedRecord({ record, onChanged }: { record: ClinicalRecord; onChanged: () => Promise<void> }) {
  const { t, can } = useApp();
  const fmt = useFmt();
  const [amending, setAmending] = useState(false);
  return (
    <article className="record" aria-label={record.status === 'signed' ? t('records.signedLabel') : t('records.draftLabel')}>
      <div className="record__head">
        <Pill size="sm" tone={record.status === 'signed' ? 'ok' : 'warn'}>
          {t(`records.status.${record.status}`)}
        </Pill>
        <span className="muted small">
          {record.status === 'signed' && record.signedAt
            ? t('records.signedBy', { name: record.professionalName ?? '', date: fmt.dateTime(record.signedAt) })
            : record.professionalName}
        </span>
      </div>
      <RecordSummary record={record} />
      {record.contentHash && <p className="muted small record__hash">{t('records.hash', { hash: record.contentHash.slice(0, 16) })}</p>}
      {record.amendments.length > 0 && (
        <div className="record__amendments">
          <h4 className="record__subtitle">{t('records.amendments')}</h4>
          <ol>
            {record.amendments.map((a) => (
              <li key={a.id}>
                <p className="small">
                  <strong>{a.reason}</strong> · <span className="muted">{fmt.dateTime(a.createdAt)}</span>
                </p>
                <p className="small record__text">{a.text}</p>
              </li>
            ))}
          </ol>
        </div>
      )}
      {record.status === 'signed' && can('clinical.record.amend') && (
        <div className="session-card__actions">
          <Button size="sm" variant="ghost" leadingIcon={<Icon icon={NotePencil} />} onClick={() => setAmending(true)}>
            {t('records.amend')}
          </Button>
        </div>
      )}
      <AmendModal open={amending} onOpenChange={setAmending} record={record} onSaved={onChanged} />
    </article>
  );
}

/** Read-only view of a record: products by lot, regions, notes, intercurrences and return. */
export function RecordSummary({ record }: { record: ClinicalRecord }) {
  const { t } = useApp();
  const fmt = useFmt();
  const qty = useQty();
  return (
    <div className="record__summary">
      {record.applications.length > 0 && (
        <table className="record__table">
          <caption className="visually-hidden">{t('records.applications')}</caption>
          <thead>
            <tr>
              <th scope="col">{t('records.region')}</th>
              <th scope="col">{t('records.product')}</th>
              <th scope="col">{t('records.lotCol')}</th>
              <th scope="col">{t('records.quantity')}</th>
              <th scope="col">{t('records.technique')}</th>
            </tr>
          </thead>
          <tbody>
            {record.applications.map((a) => (
              <tr key={a.id}>
                <td>
                  {t(regionKey(a.regionId))} · {t(`voice.side.${a.side}`)}
                </td>
                <td>
                  <Pill size="sm" tone={a.productKind === 'toxin' ? 'toxin' : a.productKind === 'filler' ? 'filler' : 'line'}>
                    {a.productName ?? t(`records.kind.${a.productKind}`)}
                  </Pill>
                </td>
                <td>{a.lotCode ?? '—'}</td>
                <td>
                  {qty(a.quantity)} {t(`records.unit.${a.unit}`)}
                </td>
                <td>{[a.depth, a.technique].filter(Boolean).join(' · ') || '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {record.notes && <p className="small record__text">{record.notes}</p>}
      <p className="small muted">
        {[
          record.intercurrences === null ? null : record.intercurrences.length ? t('records.intercurrencesList', { list: record.intercurrences.join('; ') }) : t('records.noIntercurrences'),
          record.returnOn ? t('records.returnOn', { date: fmt.date(`${record.returnOn}T12:00:00Z`) }) : null,
        ]
          .filter(Boolean)
          .join(' · ')}
      </p>
    </div>
  );
}

function AmendModal({ open, onOpenChange, record, onSaved }: { open: boolean; onOpenChange: (o: boolean) => void; record: ClinicalRecord; onSaved: () => Promise<void> }) {
  const { t } = useApp();
  const { call } = useApi();
  const toast = useToast();
  const [reason, setReason] = useState('');
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const valid = reason.trim().length >= 3 && text.trim().length >= 2;
  const save = async () => {
    setBusy(true);
    try {
      await call((api) => api.POST('/records/{recordId}/amendments', { params: { path: { recordId: record.id } }, body: { reason: reason.trim(), text: text.trim() } }));
      toast.success(t('common.saved'));
      onOpenChange(false);
      setReason('');
      setText('');
      await onSaved();
    } catch (e) {
      toast.error(sessionFailure(t, e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal
      open={open}
      onOpenChange={onOpenChange}
      size="md"
      title={t('records.amendTitle')}
      description={t('records.amendDescription')}
      footer={
        <>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            {t('records.cancel')}
          </Button>
          <Button loading={busy} disabled={!valid} onClick={() => void save()}>
            {t('records.amendSave')}
          </Button>
        </>
      }
    >
      <div className="session-form">
        <Field label={t('records.amendReason')} required hint={t('records.amendReasonHint')}>
          <TextInput value={reason} maxLength={500} onChange={(e) => setReason(e.target.value)} />
        </Field>
        <Field label={t('records.amendText')} required>
          <Textarea value={text} maxLength={10_000} onChange={(e) => setText(e.target.value)} />
        </Field>
      </div>
    </Modal>
  );
}

// ── Editor ─────────────────────────────────────────────────────────────────────────────────────
function RecordEditor({
  record,
  data,
  lots,
  onSaved,
  onCancel,
  onDirty,
}: {
  record: ClinicalRecord | null;
  data: SessionData;
  lots: StockLot[] | null;
  onSaved: () => Promise<void>;
  onCancel?: () => void;
  onDirty?: (dirty: boolean) => void;
}) {
  const { t } = useApp();
  const { call, newIdempotencyKey } = useApi();
  const toast = useToast();
  const filler = data.safety?.filler ?? false;
  const initial = useMemo(
    () => ({
      apps: record ? record.applications.map((a) => fromRecordApplication(a, lots ?? [])) : [newApplication(crypto.randomUUID(), filler ? 'filler' : 'toxin')],
      notes: record?.notes ?? '',
      intercurrences: record?.intercurrences?.join('\n') ?? '',
      none: record ? record.intercurrences !== null && record.intercurrences.length === 0 : false,
      returnInDays: null as number | null,
    }),
    [record, lots, filler],
  );
  const [apps, setApps] = useState(initial.apps);
  const [notes, setNotes] = useState(initial.notes);
  const [intercurrences, setIntercurrences] = useState(initial.intercurrences);
  const [none, setNone] = useState(initial.none);
  const [returnInDays, setReturnInDays] = useState<number | null>(initial.returnInDays);
  const [dirty, setDirtyState] = useState(record === null);
  const [busy, setBusy] = useState(false);
  const [showProblems, setShowProblems] = useState(false);
  const [badRow, setBadRow] = useState<string | null>(null);
  const [acknowledge, setAcknowledge] = useState<{ id: string; description: string; severity: string }[] | null>(null);
  const [acknowledged, setAcknowledged] = useState<Set<string>>(new Set());
  const idempotency = useRef<string | null>(null);

  const setDirty = (d: boolean) => {
    setDirtyState(d);
    onDirty?.(d);
  };
  // A draft that changed on the server (saved here or elsewhere) starts again from it.
  const [base, setBase] = useState(initial);
  if (base !== initial) {
    setBase(initial);
    setApps(initial.apps);
    setNotes(initial.notes);
    setIntercurrences(initial.intercurrences);
    setNone(initial.none);
  }

  const lotById = useMemo(() => new Map((lots ?? []).map((l) => [l.id, l])), [lots]);
  const problems = useMemo(() => new Map(apps.map((a) => [a.id, applicationProblems(a, a.lotId ? lotById.get(a.lotId) : undefined)])), [apps, lotById]);
  const hasProblems = [...problems.values()].some((p) => p.length > 0);
  const fillerNow = involvesFiller(filler, apps);
  const hy = data.safety?.hyaluronidase;

  const change = (id: string, next: (d: ApplicationDraft) => ApplicationDraft) => {
    setApps((prev) => prev.map((a) => (a.id === id ? next(a) : a)));
    setDirty(true);
  };

  const save = async () => {
    setShowProblems(true);
    if (hasProblems) {
      toast.error(t('records.fixProblems'));
      return;
    }
    setBusy(true);
    setBadRow(null);
    const body = {
      applications: apps.map(applicationPayload),
      notes: notes.trim() ? notes.trim() : null,
      intercurrences: none ? [] : intercurrences.trim() ? intercurrenceLines(intercurrences) : null,
      ...(returnInDays !== null ? { returnInDays } : {}),
      acknowledgedAlertIds: [...acknowledged],
    };
    try {
      if (record) {
        await call((api) => api.PATCH('/records/{recordId}', { params: { path: { recordId: record.id } }, body }));
      } else {
        idempotency.current ??= newIdempotencyKey();
        const key = idempotency.current;
        await call((api) =>
          api.POST('/records', {
            body: { ...body, sessionId: data.session.id, transcript: '', unparsedFragments: [], warnings: [] },
            headers: { 'Idempotency-Key': key },
          }),
        );
      }
      toast.success(t('common.saved'));
      idempotency.current = null;
      setAcknowledge(null);
      setDirty(false);
      await onSaved();
    } catch (e) {
      const alerts = alertsToAcknowledge(e);
      if (alerts) {
        setAcknowledge(alerts);
        toast.error(t('records.acknowledgeNeeded'));
      } else {
        setBadRow(failedApplicationId(e));
        toast.error(sessionFailure(t, e));
      }
      // A failed create may be retried with changes: a new attempt gets a new key.
      idempotency.current = null;
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="record-editor">
      {fillerNow && hy && (
        <p className={`small record-editor__hy${hy.available ? '' : ' session-err'}`} role="note">
          <Icon icon={ShieldCheck} /> {hy.available ? t('records.hyaluronidaseReady', { lots: hy.lots.map((l) => l.code).join(', ') }) : t('sessions.safety.hyaluronidaseNoneFiller')}
        </p>
      )}
      <ol className="record-apps" aria-label={t('records.applications')}>
        {apps.map((a, i) => (
          <ApplicationRow
            key={a.id}
            index={i}
            draft={a}
            lots={lots}
            problems={showProblems ? (problems.get(a.id) ?? []) : []}
            highlighted={badRow === a.id}
            onChange={(next) => change(a.id, next)}
            onRemove={
              apps.length > 1 || record
                ? () => {
                    setApps((prev) => prev.filter((x) => x.id !== a.id));
                    setDirty(true);
                  }
                : undefined
            }
          />
        ))}
      </ol>
      <Button
        size="sm"
        variant="ghost"
        leadingIcon={<Icon icon={Plus} />}
        onClick={() => {
          setApps((prev) => [...prev, newApplication(crypto.randomUUID(), prev[prev.length - 1]?.productKind ?? (filler ? 'filler' : 'toxin'))]);
          setDirty(true);
        }}
      >
        {t('records.addApplication')}
      </Button>

      <div className="session-form">
        <Field label={t('records.notes')} optional>
          <Textarea
            value={notes}
            maxLength={10_000}
            onChange={(e) => {
              setNotes(e.target.value);
              setDirty(true);
            }}
          />
        </Field>
        <Checkbox
          checked={none}
          onCheckedChange={(v) => {
            setNone(v);
            setDirty(true);
          }}
          label={t('records.noIntercurrences')}
        />
        {!none && (
          <Field label={t('records.intercurrences')} optional hint={t('records.intercurrencesHint')}>
            <Textarea
              value={intercurrences}
              onChange={(e) => {
                setIntercurrences(e.target.value);
                setDirty(true);
              }}
            />
          </Field>
        )}
        <Field label={t('records.returnInDays')} optional hint={record?.returnOn ? t('records.returnOnCurrent', { date: record.returnOn.split('-').reverse().join('/') }) : undefined}>
          <NumberInput
            value={returnInDays}
            min={0}
            max={730}
            decimals={0}
            unit={t('records.days')}
            onValueChange={(v) => {
              setReturnInDays(v);
              setDirty(true);
            }}
          />
        </Field>
      </div>

      {acknowledge && acknowledge.length > 0 && (
        <div className="record-ack" role="alert">
          <p className="small">
            <strong>{t('records.acknowledgeTitle')}</strong>
          </p>
          {acknowledge.map((a) => (
            <Checkbox
              key={a.id}
              checked={acknowledged.has(a.id)}
              onCheckedChange={(v) =>
                setAcknowledged((prev) => {
                  const n = new Set(prev);
                  if (v) n.add(a.id);
                  else n.delete(a.id);
                  return n;
                })
              }
              label={t('records.acknowledge', { alert: a.description })}
            />
          ))}
        </div>
      )}

      <div className="session-card__actions">
        {!record && <span className="muted small">{t('records.stockHint')}</span>}
        {onCancel && (
          <Button variant="ghost" size="sm" onClick={onCancel}>
            {t('records.cancel')}
          </Button>
        )}
        <Button size="sm" leadingIcon={<Icon icon={FloppyDisk} />} loading={busy} disabled={!dirty || (acknowledge !== null && acknowledge.some((a) => !acknowledged.has(a.id)))} onClick={() => void save()}>
          {record ? t('records.saveDraft') : t('records.create')}
        </Button>
      </div>
    </div>
  );
}

function lotOption(t: TFunction, fmt: ReturnType<typeof useFmt>, qty: (n: number) => string, l: StockLot) {
  const usable = l.status === 'active' && !l.expired && l.remaining.value > 0;
  return {
    value: l.id,
    label: `${l.code} · ${l.productName}`,
    description: [
      `${qty(l.remaining.value)} ${t(`records.unit.${l.remaining.unit}`)}`,
      t('records.expires', { date: fmt.date(l.expiresAt) }),
      l.expired ? t('records.lotExpired') : l.expiringSoon ? t('records.expiringSoon') : null,
      l.location,
    ]
      .filter(Boolean)
      .join(' · '),
    disabled: !usable,
  };
}

function ApplicationRow({
  index,
  draft: d,
  lots,
  problems,
  highlighted,
  onChange,
  onRemove,
}: {
  index: number;
  draft: ApplicationDraft;
  lots: StockLot[] | null;
  problems: LotProblem[];
  highlighted: boolean;
  onChange: (next: (d: ApplicationDraft) => ApplicationDraft) => void;
  onRemove?: () => void;
}) {
  const { t } = useApp();
  const fmt = useFmt();
  const qty = useQty();
  const choices = lots ? lotChoices(lots, d.productKind) : null;
  const lot = d.lotId && lots ? lots.find((l) => l.id === d.lotId) : undefined;
  const has = (p: LotProblem) => problems.includes(p);
  const lotError = (['lot_required', 'lot_expired', 'lot_unavailable', 'insufficient', 'unit_mismatch'] as const).find(has);
  const lateral = TREATMENT_REGIONS.find((r) => r.id === d.regionId)?.lateralised ?? true;
  return (
    <li className={`record-app${highlighted ? ' record-app--error' : ''}`} aria-label={t('records.applicationN', { n: index + 1 })}>
      <div className="record-app__grid">
        <Field label={t('records.kind')}>
          <Select<ProductKind>
            value={d.productKind}
            options={PRODUCT_KINDS.map((k) => ({ value: k, label: t(`records.kind.${k}`) }))}
            onValueChange={(k) => onChange((x) => ({ ...withLot(x, null), productKind: k, unit: DEFAULT_UNIT[k], productName: '' }))}
          />
        </Field>
        {choices ? (
          <Field label={TRACKED_KINDS.has(d.productKind) ? t('records.lotRequired') : t('records.lotLabel')} error={lotError ? t(PROBLEM_KEY[lotError]) : undefined}>
            <Select
              value={d.lotId ?? ''}
              placeholder={choices.length ? t('records.pickLot') : t('records.noLots')}
              disabled={choices.length === 0}
              options={choices.map((l) => lotOption(t, fmt, qty, l))}
              onValueChange={(id) => onChange((x) => withLot(x, choices.find((l) => l.id === id) ?? null))}
            />
          </Field>
        ) : (
          <Field label={TRACKED_KINDS.has(d.productKind) ? t('records.lotRequired') : t('records.lotLabel')} error={lotError ? t(PROBLEM_KEY[lotError]) : undefined} hint={t('records.lotTyped')}>
            <TextInput value={d.lotCode} maxLength={80} onChange={(e) => onChange((x) => ({ ...x, lotCode: e.target.value, lotId: null, productId: null }))} />
          </Field>
        )}
        <Field label={t('records.region')} error={has('region_required') ? t('records.err.region') : undefined}>
          <Select
            value={d.regionId}
            placeholder={t('records.pickRegion')}
            options={TREATMENT_REGIONS.map((r) => ({ value: r.id, label: t(regionKey(r.id)) }))}
            onValueChange={(id) => onChange((x) => ({ ...x, regionId: id, side: TREATMENT_REGIONS.find((r) => r.id === id)?.defaultSide ?? x.side }))}
          />
        </Field>
        <Field label={t('records.side')}>
          <Select<Side>
            value={d.side}
            disabled={!lateral}
            options={SIDES.map((s) => ({ value: s, label: t(`voice.side.${s}`) }))}
            onValueChange={(side) => onChange((x) => ({ ...x, side }))}
          />
        </Field>
        <Field label={t('records.quantity')} error={has('quantity_required') ? t('records.err.quantity') : undefined}>
          <NumberInput value={d.quantity} min={0} max={100_000} decimals={2} onValueChange={(v) => onChange((x) => ({ ...x, quantity: v }))} />
        </Field>
        <Field label={t('records.unit')}>
          <Select<StockUnit> value={d.unit} options={UNITS.map((u) => ({ value: u, label: t(`records.unit.${u}`) }))} onValueChange={(unit) => onChange((x) => ({ ...x, unit }))} />
        </Field>
        <Field label={t('records.depth')} optional>
          <TextInput value={d.depth} maxLength={80} onChange={(e) => onChange((x) => ({ ...x, depth: e.target.value }))} />
        </Field>
        <Field label={t('records.technique')} optional>
          <TextInput value={d.technique} maxLength={120} onChange={(e) => onChange((x) => ({ ...x, technique: e.target.value }))} />
        </Field>
      </div>
      {lot && (
        <p className="muted small">
          {t('records.lotInfo', { code: lot.code, remaining: `${qty(lot.remaining.value)} ${t(`records.unit.${lot.remaining.unit}`)}`, date: fmt.date(lot.expiresAt) })}
        </p>
      )}
      {onRemove && (
        <Button size="sm" variant="quiet" leadingIcon={<Icon icon={Trash} />} onClick={onRemove} aria-label={t('records.removeApplicationN', { n: index + 1 })}>
          {t('records.removeApplication')}
        </Button>
      )}
    </li>
  );
}
