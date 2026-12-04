'use client';

import type { IsoDate } from '@af/ui';
import { Button, DatePicker, Field, NumberInput, Select, TextInput, Toggle } from '@af/ui';
import { useSearchParams } from 'next/navigation';
import { useState } from 'react';
import { RouteSheet } from '@/components/overlay/RouteOverlay';
import type { MessageKey } from '@/i18n';
import { useApi } from '@/lib/api/client';
import { useApp } from '@/lib/app-context';
import { ActionError, WithOverlay, fieldError } from '../founder/shared';
import type { QueueSettings } from '../founder/types';
import type { QueueName } from './QueuesView';
import './growth.css';

const parentOf = (qs: string) => `/founder/agentes/filas${qs ? `?${qs}` : ''}`;
const pad = (n: number) => String(n).padStart(2, '0');

/** /founder/agentes/filas/novo — a work item with a deadline for one person (custom queue). */
export function NewQueueItemOverlay({ mode, agents }: { mode: 'intercepted' | 'page'; agents: readonly { userId: string; name: string }[] }) {
  const { t } = useApp();
  const { call } = useApi();
  const qs = useSearchParams().toString();
  // Tomorrow at 10:00 in the browser's time zone, as a starting point.
  const [initial] = useState(() => {
    const d = new Date(Date.now() + 86_400_000);
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  });
  const [title, setTitle] = useState('');
  const [assignee, setAssignee] = useState(agents[0]?.userId ?? '');
  const [date, setDate] = useState<IsoDate | null>(initial);
  const [time, setTime] = useState('10:00');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const valid = title.trim().length >= 2 && !!assignee && !!date && /^\d{2}:\d{2}$/.test(time);
  const save = async (overlay: { closeAfterSave: () => void }) => {
    if (!valid || !date) return;
    setBusy(true);
    setError(null);
    try {
      await call((api) => api.POST('/founder/queues', { body: { title: title.trim(), assigneeUserId: assignee, dueAt: new Date(`${date}T${time}:00`).toISOString() } }));
      overlay.closeAfterSave();
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <RouteSheet
      mode={mode}
      parentHref={parentOf(qs)}
      size="md"
      eyebrow={t('growth.queues.title')}
      title={t('growth.queues.new')}
      description={t('growth.queues.newBody')}
      footer={
        <WithOverlay>
          {(overlay) => (
            <>
              <Button variant="ghost" onClick={() => overlay.close()}>
                {t('common.cancel')}
              </Button>
              <Button loading={busy} disabled={!valid} onClick={() => void save(overlay)}>
                {t('growth.queues.create')}
              </Button>
            </>
          )}
        </WithOverlay>
      }
    >
      <form className="stack" onSubmit={(e) => e.preventDefault()}>
        <Field label={t('growth.queues.col.item')} required error={fieldError(t, error, 'title')}>
          <TextInput value={title} maxLength={300} onChange={(e) => setTitle(e.target.value)} />
        </Field>
        <Field label={t('growth.queues.col.owner')} required hint={agents.length ? undefined : t('growth.queues.noAgents')} error={fieldError(t, error, 'assigneeUserId')}>
          <Select value={assignee} onValueChange={setAssignee} options={agents.map((a) => ({ value: a.userId, label: a.name }))} />
        </Field>
        <div className="founder-fields">
          <Field label={t('growth.queues.dueDate')} required error={fieldError(t, error, 'dueAt')}>
            <DatePicker value={date} onValueChange={setDate} />
          </Field>
          <Field label={t('growth.queues.dueTime')} required>
            <TextInput type="time" step={300} value={time} onChange={(e) => setTime(e.target.value)} />
          </Field>
        </div>
        <ActionError error={error} />
      </form>
    </RouteSheet>
  );
}

type Row = QueueSettings['queues'][number];

/** /founder/agentes/filas/prazos — each queue's deadline (SLA), warning and escalation. */
export function QueueSettingsOverlay({ mode, settings }: { mode: 'intercepted' | 'page'; settings: QueueSettings }) {
  const { t, can } = useApp();
  const { call } = useApi();
  const qs = useSearchParams().toString();
  const manage = can('platform.queue.manage', { kind: 'platform' });
  const [rows, setRows] = useState<Row[]>(settings.queues.map((q) => ({ ...q })));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const set = (i: number, patch: Partial<Row>) => setRows((rs) => rs.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  const invalid = rows.some((r) => r.slaMinutes < 5 || r.warnMinutes >= r.slaMinutes);
  const save = async (overlay: { closeAfterSave: () => void }) => {
    setBusy(true);
    setError(null);
    try {
      await call((api) =>
        api.PUT('/founder/queues/settings', {
          body: { queues: rows.map((r) => ({ queue: r.queue as QueueName, slaMinutes: r.slaMinutes, warnMinutes: r.warnMinutes, escalate: r.escalate })) },
        }),
      );
      overlay.closeAfterSave();
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <RouteSheet
      mode={mode}
      parentHref={parentOf(qs)}
      size="lg"
      eyebrow={t('growth.queues.title')}
      title={t('growth.queues.settings')}
      description={t('growth.queues.settingsBody')}
      footer={
        manage ? (
          <WithOverlay>
            {(overlay) => (
              <Button loading={busy} disabled={invalid} onClick={() => void save(overlay)}>
                {t('common.save')}
              </Button>
            )}
          </WithOverlay>
        ) : undefined
      }
    >
      <div className="stack stack--lg">
        {rows.map((r, i) => (
          <fieldset key={r.queue} className="growth-fieldset" disabled={!manage} aria-label={t(`growth.queues.queue.${r.queue}` as MessageKey)}>
            <legend className="af-eyebrow">{t(`growth.queues.queue.${r.queue}` as MessageKey)}</legend>
            <div className="founder-fields">
              <Field label={t('growth.queues.sla')} hint={t('growth.queues.minutes')} error={fieldError(t, error, `queues.${i}.slaMinutes`)}>
                <NumberInput aria-label={`${t(`growth.queues.queue.${r.queue}` as MessageKey)} · ${t('growth.queues.sla')}`} value={r.slaMinutes} min={5} max={43_200} onValueChange={(v) => set(i, { slaMinutes: v ?? 5 })} />
              </Field>
              <Field
                label={t('growth.queues.warn')}
                hint={t('growth.queues.warnHint')}
                error={r.warnMinutes >= r.slaMinutes ? t('growth.queues.warnTooLate') : fieldError(t, error, `queues.${i}.warnMinutes`)}
              >
                <NumberInput aria-label={`${t(`growth.queues.queue.${r.queue}` as MessageKey)} · ${t('growth.queues.warn')}`} value={r.warnMinutes} min={0} max={43_200} onValueChange={(v) => set(i, { warnMinutes: v ?? 0 })} />
              </Field>
            </div>
            <label className="growth-toggle">
              <Toggle checked={r.escalate} onCheckedChange={(on) => set(i, { escalate: on })} aria-label={`${t(`growth.queues.queue.${r.queue}` as MessageKey)} · ${t('growth.queues.escalate')}`} />
              <span>{t('growth.queues.escalate')}</span>
            </label>
          </fieldset>
        ))}
        <ActionError error={error} />
      </div>
    </RouteSheet>
  );
}
