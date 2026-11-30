'use client';

import { Button, Checkbox, EmptyState, Field, NumberInput, Pill, SegmentedControl, Select, Textarea, TextInput } from '@af/ui';
import { ArrowDown, ArrowUp, Plus, Trash } from '@phosphor-icons/react';
import type { paths } from '@af/sdk';
import { ApiError } from '@af/sdk';
import { useEffect, useMemo, useState } from 'react';
import { RouteSheet, useOverlay } from '@/components/overlay/RouteOverlay';
import { useApi } from '@/lib/api/client';
import { useApp } from '@/lib/app-context';
import type { MessageKey } from '@/i18n';
import './emergency.css';

type Detail = paths['/emergency/protocols/{protocolId}']['get']['responses']['200']['content']['application/json'];
type Version = Detail['versions'][number];
type StepIn = paths['/emergency/protocols']['post']['requestBody']['content']['application/json']['steps'][number];
const KINDS = ['action', 'assessment', 'protocol_review', 'stock_check', 'referral_call'] as const;

export interface ProtocolCaps {
  readonly manage: boolean;
  readonly approve: boolean;
}

const PARENT = '/emergencia/gestao?tab=protocolos';

/** One protocol: its versions, the exact text of each, approval by the medical lead, edits as new versions. */
export function ProtocolSheet({ mode, protocolId, versionId, caps }: { mode: 'intercepted' | 'page'; protocolId: string | null; versionId: string | null; caps: ProtocolCaps }) {
  const { t } = useApp();
  const { call } = useApi();
  const [detail, setDetail] = useState<Detail | null | undefined>(protocolId ? undefined : null);
  const [editing, setEditing] = useState(!protocolId);
  useEffect(() => {
    if (!protocolId) return;
    void call((api) => api.GET('/emergency/protocols/{protocolId}', { params: { path: { protocolId } } })).then(setDetail, () => setDetail(null));
  }, [call, protocolId]);
  if (protocolId && detail === null)
    return (
      <RouteSheet mode={mode} parentHref={PARENT} title={t('emergency.protocol.notFound')}>
        <EmptyState title={t('emergency.protocol.notFound')} />
      </RouteSheet>
    );
  if (detail === undefined) return null;
  const latest = detail?.versions[0] ?? null;
  if (editing && caps.manage)
    return <ProtocolEditor mode={mode} protocolId={protocolId} base={latest} onCancel={protocolId ? () => setEditing(false) : null} />;
  return <ProtocolView mode={mode} detail={detail!} versionId={versionId} caps={caps} onEdit={() => setEditing(true)} />;
}

function ProtocolView({ mode, detail, versionId, caps, onEdit }: { mode: 'intercepted' | 'page'; detail: Detail; versionId: string | null; caps: ProtocolCaps; onEdit: () => void }) {
  const { t, locale } = useApp();
  const [selected, setSelected] = useState(versionId && detail.versions.some((v) => v.id === versionId) ? versionId : (detail.versions[0]?.id ?? ''));
  const v = detail.versions.find((x) => x.id === selected) ?? detail.versions[0]!;
  const fmt = new Intl.DateTimeFormat(locale, { dateStyle: 'short', timeStyle: 'short' });
  return (
    <RouteSheet
      mode={mode}
      parentHref={PARENT}
      size="lg"
      eyebrow={t('emergency.protocol.eyebrow')}
      title={v.title}
      description={statusText(v, t, fmt)}
      footer={<ViewActions detail={detail} version={v} caps={caps} onEdit={onEdit} />}
    >
      {detail.versions.length > 1 && (
        <Field label={t('emergency.protocol.version')}>
          <Select value={selected} onValueChange={setSelected} options={detail.versions.map((x) => ({ value: x.id, label: `${t('emergency.protocol.versionN', { n: x.number })} · ${t(`emergency.protocol.status.${x.status}` as MessageKey)}` }))} />
        </Field>
      )}
      {v.summary && <p className="em-muted">{v.summary}</p>}
      <ol className="em-version-steps">
        {v.steps.map((s) => (
          <li key={s.id}>
            <strong>{s.title}</strong> <Pill size="sm" tone="line">{t(`emergency.kind.${s.kind}` as MessageKey)}</Pill>
            {s.critical && (
              <Pill size="sm" tone="err">
                {t('emergency.protocol.critical')}
              </Pill>
            )}
            {s.detail && <p>{s.detail}</p>}
            {s.instructions.length > 0 && (
              <ul>
                {s.instructions.map((line, i) => (
                  <li key={i}>
                    <p>{line}</p>
                  </li>
                ))}
              </ul>
            )}
          </li>
        ))}
      </ol>
      {v.references && (
        <p className="em-muted">
          <strong>{t('emergency.protocol.references')}:</strong> {v.references}
        </p>
      )}
      <p className="em-muted">{t('emergency.protocol.hash', { hash: v.contentHash.slice(0, 12) })}</p>
    </RouteSheet>
  );
}

function statusText(v: Version, t: ReturnType<typeof useApp>['t'], fmt: Intl.DateTimeFormat): string {
  if (v.status === 'approved' || v.status === 'superseded')
    return t('emergency.protocol.approvedBy', { n: v.number, by: v.approvedByName ?? '—', date: v.approvedAt ? fmt.format(new Date(v.approvedAt)) : '' });
  if (v.status === 'draft') return t('emergency.protocol.draftBy', { n: v.number, by: v.createdByName ?? '—' });
  return t('emergency.protocol.discarded', { n: v.number });
}

function ViewActions({ detail, version, caps, onEdit }: { detail: Detail; version: Version; caps: ProtocolCaps; onEdit: () => void }) {
  const { t } = useApp();
  const { call } = useApi();
  const overlay = useOverlay();
  const [note, setNote] = useState('');
  const [reason, setReason] = useState('');
  const [mode, setMode] = useState<'idle' | 'approve' | 'archive'>('idle');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const canApprove = caps.approve && version.status === 'draft' && detail.latest.id === version.id && !detail.archived;
  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
      overlay.closeAfterSave();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : t('common.errorGeneric'));
    } finally {
      setBusy(false);
    }
  };
  if (mode === 'approve')
    return (
      <div className="em-manage">
        <p className="em-muted">{t('emergency.protocol.approveHint')}</p>
        <Field label={t('emergency.protocol.approvalNote')} optional error={error ?? undefined}>
          <Textarea value={note} onChange={(e) => setNote(e.target.value)} rows={2} maxLength={1000} />
        </Field>
        <div className="em-row__actions">
          <Button variant="ghost" onClick={() => setMode('idle')}>
            {t('common.cancel')}
          </Button>
          <Button
            loading={busy}
            onClick={() =>
              void run(() =>
                call((api) =>
                  api.POST('/emergency/protocols/{protocolId}/versions/{versionId}/approve', {
                    params: { path: { protocolId: detail.id, versionId: version.id } },
                    body: { contentHash: version.contentHash, note: note.trim() || null },
                  }),
                ),
              )
            }
          >
            {t('emergency.protocol.approveConfirm', { n: version.number })}
          </Button>
        </div>
      </div>
    );
  if (mode === 'archive')
    return (
      <div className="em-manage">
        <Field label={t('common.reason')} hint={t('common.reasonHint')} error={error ?? undefined}>
          <TextInput value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} />
        </Field>
        <div className="em-row__actions">
          <Button variant="ghost" onClick={() => setMode('idle')}>
            {t('common.cancel')}
          </Button>
          <Button variant="danger" loading={busy} disabled={reason.trim().length < 3} onClick={() => void run(() => call((api) => api.POST('/emergency/protocols/{protocolId}/archive', { params: { path: { protocolId: detail.id } }, body: { reason } })))}>
            {t('emergency.protocol.archive')}
          </Button>
        </div>
      </div>
    );
  return (
    <div className="em-row__actions">
      {canApprove && <Button onClick={() => setMode('approve')}>{t('emergency.protocol.approve')}</Button>}
      {caps.manage && !detail.archived && (
        <Button variant="ghost" onClick={onEdit}>
          {t('emergency.protocol.edit')}
        </Button>
      )}
      {caps.manage && !detail.archived && (
        <Button variant="quiet" onClick={() => setMode('archive')}>
          {t('emergency.protocol.archive')}
        </Button>
      )}
      {caps.manage && detail.archived && (
        <Button variant="ghost" loading={busy} onClick={() => void run(() => call((api) => api.POST('/emergency/protocols/{protocolId}/restore', { params: { path: { protocolId: detail.id } }, body: {} })))}>
          {t('common.restore')}
        </Button>
      )}
      {error && <p className="af-field__error">{error}</p>}
    </div>
  );
}

let stepSeq = 0;
const newStepId = () => `s${Date.now().toString(36)}${(stepSeq++).toString(36)}`;

/** Writes a new version (a draft the medical lead approves); the approved one stays in use until then. */
function ProtocolEditor({ mode, protocolId, base, onCancel }: { mode: 'intercepted' | 'page'; protocolId: string | null; base: Version | null; onCancel: (() => void) | null }) {
  const { t } = useApp();
  return (
    <RouteSheet mode={mode} parentHref={PARENT} size="xl" title={protocolId ? t('emergency.protocol.editTitle') : t('emergency.manage.newProtocol')} description={t('emergency.protocol.editHint')}>
      <EditorForm protocolId={protocolId} base={base} onCancel={onCancel} />
    </RouteSheet>
  );
}

function EditorForm({ protocolId, base, onCancel }: { protocolId: string | null; base: Version | null; onCancel: (() => void) | null }) {
  const { t, locale } = useApp();
  const { call } = useApi();
  const overlay = useOverlay();
  const [title, setTitle] = useState(base?.title ?? '');
  const [summary, setSummary] = useState(base?.summary ?? '');
  const [references, setReferences] = useState(base?.references ?? '');
  const [steps, setSteps] = useState<StepIn[]>(
    () =>
      base?.steps.map((s) => ({ id: s.id, kind: s.kind, title: s.title, detail: s.detail, instructions: s.instructions, records: s.records, critical: s.critical, repeatEverySeconds: s.repeatEverySeconds })) ?? [
        { id: newStepId(), kind: 'action', title: '', detail: null, instructions: [], records: null, critical: false, repeatEverySeconds: null },
      ],
  );
  const [error, setError] = useState<string | null>(null);
  const [fields, setFields] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const kindOptions = useMemo(() => KINDS.map((k) => ({ value: k, label: t(`emergency.kind.${k}` as MessageKey) })), [t]);
  const update = (i: number, patch: Partial<StepIn>) => setSteps((xs) => xs.map((x, j) => (j === i ? { ...x, ...patch } : x)));
  const move = (i: number, d: -1 | 1) =>
    setSteps((xs) => {
      const n = [...xs];
      const j = i + d;
      if (j < 0 || j >= n.length) return xs;
      [n[i], n[j]] = [n[j]!, n[i]!];
      return n;
    });
  const save = async () => {
    setBusy(true);
    setError(null);
    const body = {
      title: title.trim(),
      summary: summary.trim() || null,
      references: references.trim() || null,
      locale,
      steps: steps.map((s) => ({ ...s, title: s.title.trim(), detail: s.detail?.trim() || null, instructions: s.instructions.map((x) => x.trim()).filter(Boolean) })),
    };
    try {
      if (protocolId) await call((api) => api.POST('/emergency/protocols/{protocolId}/versions', { params: { path: { protocolId } }, body }));
      else await call((api) => api.POST('/emergency/protocols', { body }));
      overlay.closeAfterSave(t('emergency.protocol.sentForApproval'));
    } catch (e) {
      if (e instanceof ApiError) {
        setFields(e.fields);
        setError(e.message);
      } else setError(t('common.errorGeneric'));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="em-manage">
      {error && <p className="af-field__error" role="alert">{error}</p>}
      <Field label={t('emergency.protocol.title')} error={fields.title}>
        <TextInput value={title} onChange={(e) => setTitle(e.target.value)} maxLength={160} />
      </Field>
      <Field label={t('emergency.protocol.summary')} optional>
        <Textarea value={summary} onChange={(e) => setSummary(e.target.value)} rows={2} maxLength={1000} />
      </Field>
      <div className="em-manage">
        {steps.map((s, i) => (
          <fieldset key={s.id} className="em-editor-step">
            <div className="em-editor-step__head">
              <legend>{t('emergency.protocol.stepN', { n: i + 1 })}</legend>
              <span className="em-row__actions">
                <Button size="sm" variant="quiet" aria-label={t('emergency.manage.up')} disabled={i === 0} onClick={() => move(i, -1)}>
                  <ArrowUp aria-hidden />
                </Button>
                <Button size="sm" variant="quiet" aria-label={t('emergency.manage.down')} disabled={i === steps.length - 1} onClick={() => move(i, 1)}>
                  <ArrowDown aria-hidden />
                </Button>
                <Button size="sm" variant="quiet" aria-label={t('emergency.manage.remove')} disabled={steps.length === 1} onClick={() => setSteps((xs) => xs.filter((_, j) => j !== i))}>
                  <Trash aria-hidden />
                </Button>
              </span>
            </div>
            <SegmentedControl size="sm" aria-label={t('emergency.protocol.kind')} value={s.kind} onValueChange={(v) => update(i, { kind: v })} options={kindOptions} />
            <Field label={t('emergency.protocol.stepTitle')} error={fields[`steps.${i}.title`]}>
              <TextInput value={s.title} onChange={(e) => update(i, { title: e.target.value })} maxLength={160} />
            </Field>
            <Field label={t('emergency.protocol.stepDetail')} optional>
              <TextInput value={s.detail ?? ''} onChange={(e) => update(i, { detail: e.target.value })} maxLength={300} />
            </Field>
            <Field label={t('emergency.protocol.instructions')} hint={t('emergency.protocol.instructionsHint')} optional>
              <Textarea value={s.instructions.join('\n')} onChange={(e) => update(i, { instructions: e.target.value.split('\n') })} rows={3} />
            </Field>
            <Checkbox checked={s.critical ?? false} onCheckedChange={(v) => update(i, { critical: v })} label={t('emergency.protocol.critical')} />
            <Checkbox
              checked={!!s.records}
              onCheckedChange={(v) => update(i, { records: v ? { kind: 'dose', productKind: s.kind === 'stock_check' ? 'hyaluronidase' : 'other' } : null })}
              label={t('emergency.protocol.recordsDose')}
            />
            <Field label={t('emergency.protocol.repeat')} optional>
              <NumberInput value={s.repeatEverySeconds ? s.repeatEverySeconds / 60 : null} onValueChange={(v) => update(i, { repeatEverySeconds: v ? Math.round(v * 60) : null })} min={1} max={1440} decimals={0} unit="min" />
            </Field>
          </fieldset>
        ))}
        <Button variant="ghost" leadingIcon={<Plus aria-hidden />} onClick={() => setSteps((xs) => [...xs, { id: newStepId(), kind: 'action', title: '', detail: null, instructions: [], records: null, critical: false, repeatEverySeconds: null }])}>
          {t('emergency.protocol.addStep')}
        </Button>
      </div>
      <Field label={t('emergency.protocol.references')} optional>
        <Textarea value={references} onChange={(e) => setReferences(e.target.value)} rows={2} maxLength={4000} />
      </Field>
      <div className="em-row__actions">
        {onCancel && (
          <Button variant="ghost" onClick={onCancel}>
            {t('common.cancel')}
          </Button>
        )}
        <Button loading={busy} onClick={() => void save()} disabled={title.trim().length < 2 || steps.some((s) => s.title.trim().length < 2)}>
          {t('emergency.protocol.saveVersion')}
        </Button>
      </div>
    </div>
  );
}
