'use client';

import { Button, Checkbox, Field, NumberInput, Select, TextInput, Toggle } from '@af/ui';
import { useSearchParams } from 'next/navigation';
import { useState } from 'react';
import { RouteSheet } from '@/components/overlay/RouteOverlay';
import type { MessageKey } from '@/i18n';
import { useApi } from '@/lib/api/client';
import { useApp } from '@/lib/app-context';
import { ActionError, WithOverlay, fieldError } from '../../founder/shared';
import { ReasonModal } from '../../founder/ReasonModal';
import { PRIORITIES, type DeskOverview, type Priority, type SupportSettings } from '../types';
import '../support.css';

/** The desk's query string (view, channel, search, open ticket) kept when an overlay closes. */
export function useDeskParent(): string {
  const sp = useSearchParams();
  const keep = new URLSearchParams();
  for (const k of ['vista', 'canal', 'q', 'chamado']) {
    const v = sp.get(k);
    if (v) keep.set(k, v);
  }
  const s = keep.toString();
  return `/founder/suporte${s ? `?${s}` : ''}`;
}

/** /founder/suporte/configuracoes: SLA targets, rules, topics and the support roster. */
export function SettingsOverlay({ mode, settings, team }: { mode: 'intercepted' | 'page'; settings: SupportSettings; team: DeskOverview['team'] }) {
  const { t, can } = useApp();
  const { call } = useApi();
  const parent = useDeskParent();
  const manage = can('platform.ticket.manage', { kind: 'platform' });
  const manageCats = can('platform.macro.manage', { kind: 'platform' });
  const [sla, setSla] = useState(settings.sla.map((s) => ({ ...s })));
  const [config, setConfig] = useState(settings.config);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [cat, setCat] = useState({ key: '', pt: '', en: '', es: '', priority: 'normal' as Priority });
  const [agent, setAgent] = useState<{ userId: string; level: 'agent' | 'lead' | 'manager'; leadUserId: string; maxOpen: number | null }>({ userId: '', level: 'agent', leadUserId: '', maxOpen: 20 });
  const [removing, setRemoving] = useState<string | null>(null);

  const run = (key: string, fn: () => Promise<unknown>, done?: (overlay: { closeAfterSave: () => void }) => void, overlay?: { closeAfterSave: () => void }) =>
    void (async () => {
      setBusy(key);
      setError(null);
      try {
        await fn();
        if (done && overlay) done(overlay);
      } catch (e) {
        setError(e);
      } finally {
        setBusy(null);
      }
    })();

  return (
    <RouteSheet mode={mode} parentHref={parent} size="xl" eyebrow={t('support.desk.title')} title={t('support.settings.title')}>
      <WithOverlay>
        {(overlay) => (
          <div className="stack stack--lg">
            <form
              className="stack"
              onSubmit={(e) => {
                e.preventDefault();
                run('save', () => call((api) => api.PUT('/founder/support/settings', { body: { sla: sla.map(({ priority, firstResponseMinutes, resolutionMinutes, businessHours }) => ({ priority, firstResponseMinutes, resolutionMinutes, businessHours })), config } })), (o) => o.closeAfterSave(), overlay);
              }}
            >
              <h3 className="af-eyebrow">{t('support.settings.sla')}</h3>
              {sla.map((s, i) => (
                <div key={s.priority} className="sp-grid-form">
                  <strong>{t(`support.priority.${s.priority}` as MessageKey)}</strong>
                  <Field label={t('support.settings.firstResponse')} error={fieldError(t, error, `sla.${i}.firstResponseMinutes`)}>
                    <NumberInput value={s.firstResponseMinutes} min={1} max={43_200} disabled={!manage} onValueChange={(v) => setSla((list) => list.map((x, j) => (j === i ? { ...x, firstResponseMinutes: v ?? 1 } : x)))} />
                  </Field>
                  <Field label={t('support.settings.resolution')} error={fieldError(t, error, `sla.${i}.resolutionMinutes`)}>
                    <NumberInput value={s.resolutionMinutes} min={1} max={129_600} disabled={!manage} onValueChange={(v) => setSla((list) => list.map((x, j) => (j === i ? { ...x, resolutionMinutes: v ?? 1 } : x)))} />
                  </Field>
                  <Checkbox label={t('support.settings.businessHours')} disabled={!manage} checked={s.businessHours} onCheckedChange={(v) => setSla((list) => list.map((x, j) => (j === i ? { ...x, businessHours: v } : x)))} />
                </div>
              ))}
              <h3 className="af-eyebrow">{t('support.settings.rules')}</h3>
              <label className="sp-row">
                <Toggle checked={config.assignment === 'round_robin'} disabled={!manage} onCheckedChange={(v) => setConfig((c) => ({ ...c, assignment: v ? 'round_robin' : 'manual' }))} aria-label={t('support.settings.roundRobin')} />
                <span>{t('support.settings.roundRobin')}</span>
              </label>
              <label className="sp-row">
                <Toggle checked={config.autoEscalate} disabled={!manage} onCheckedChange={(v) => setConfig((c) => ({ ...c, autoEscalate: v }))} aria-label={t('support.settings.autoEscalate')} />
                <span>{t('support.settings.autoEscalate')}</span>
              </label>
              <label className="sp-row">
                <Toggle checked={config.autoSuggestOnNewTicket} disabled={!manage} onCheckedChange={(v) => setConfig((c) => ({ ...c, autoSuggestOnNewTicket: v }))} aria-label={t('support.settings.autoSuggest')} />
                <span>{t('support.settings.autoSuggest')}</span>
              </label>
              <Field label={t('support.settings.reopenDays')}>
                <NumberInput value={config.reopenWindowDays} min={1} max={90} disabled={!manage} onValueChange={(v) => setConfig((c) => ({ ...c, reopenWindowDays: v ?? 7 }))} />
              </Field>
              {manage && (
                <div>
                  <Button type="submit" loading={busy === 'save'}>
                    {t('common.save')}
                  </Button>
                </div>
              )}
            </form>

            <section className="stack" aria-labelledby="sp-cats">
              <h3 id="sp-cats" className="af-eyebrow">
                {t('support.settings.categories')}
              </h3>
              <ul className="sp-team">
                {settings.categories.map((c) => (
                  <li key={c.id}>
                    <span>{c.name['pt-BR']}</span>
                    <span className="muted">
                      {c.key} · {t(`support.priority.${c.defaultPriority}` as MessageKey)}
                    </span>
                  </li>
                ))}
              </ul>
              {manageCats && (
                <form
                  className="sp-grid-form"
                  onSubmit={(e) => {
                    e.preventDefault();
                    run('cat', () => call((api) => api.POST('/founder/support/categories', { body: { key: cat.key, name: { 'pt-BR': cat.pt, en: cat.en || cat.pt, es: cat.es || cat.pt }, defaultPriority: cat.priority, displayOrder: settings.categories.length + 1, active: true } })), (o) => o.closeAfterSave(), overlay);
                  }}
                >
                  <Field label={t('support.settings.categoryKey')} error={fieldError(t, error, 'key')}>
                    <TextInput value={cat.key} maxLength={60} onChange={(e) => setCat((c) => ({ ...c, key: e.target.value }))} />
                  </Field>
                  <Field label="Português">
                    <TextInput value={cat.pt} maxLength={120} onChange={(e) => setCat((c) => ({ ...c, pt: e.target.value }))} />
                  </Field>
                  <Field label="English" optional>
                    <TextInput value={cat.en} maxLength={120} onChange={(e) => setCat((c) => ({ ...c, en: e.target.value }))} />
                  </Field>
                  <Field label="Español" optional>
                    <TextInput value={cat.es} maxLength={120} onChange={(e) => setCat((c) => ({ ...c, es: e.target.value }))} />
                  </Field>
                  <Field label={t('support.desk.priority')}>
                    <Select value={cat.priority} onValueChange={(v) => setCat((c) => ({ ...c, priority: v }))} options={PRIORITIES.map((p) => ({ value: p, label: t(`support.priority.${p}` as MessageKey) }))} />
                  </Field>
                  <Button type="submit" variant="ghost" loading={busy === 'cat'} disabled={!cat.key.trim() || !cat.pt.trim()}>
                    {t('support.settings.newCategory')}
                  </Button>
                </form>
              )}
            </section>

            <section className="stack" aria-labelledby="sp-team">
              <h3 id="sp-team" className="af-eyebrow">
                {t('support.settings.team')}
              </h3>
              <ul className="sp-team">
                {team.map((m) => (
                  <li key={m.userId}>
                    <span>
                      <span className={`sp-dot sp-dot--${m.status}`} aria-hidden="true" />
                      {m.name} · {t(`support.desk.level.${m.level}` as MessageKey)}
                    </span>
                    {manage ? (
                      <span className="sp-row">
                        <Select
                          size="sm"
                          aria-label={m.name}
                          value={m.status}
                          onValueChange={(v) => run(`st-${m.userId}`, () => call((api) => api.PUT('/founder/support/team/{userId}', { params: { path: { userId: m.userId } }, body: { status: v as 'available', level: m.level, leadUserId: m.leadUserId, maxOpen: m.maxOpen } })), (o) => o.closeAfterSave(), overlay)}
                          options={(['available', 'paused', 'offline'] as const).map((s) => ({ value: s, label: t(`support.desk.agentStatus.${s}` as MessageKey) }))}
                        />
                        <Button size="sm" variant="quiet" onClick={() => setRemoving(m.userId)}>
                          {t('support.settings.remove')}
                        </Button>
                      </span>
                    ) : (
                      <span className="muted">{t(`support.desk.agentStatus.${m.status}` as MessageKey)}</span>
                    )}
                  </li>
                ))}
              </ul>
              {manage && (
                <form
                  className="sp-grid-form"
                  onSubmit={(e) => {
                    e.preventDefault();
                    run('agent', () => call((api) => api.PUT('/founder/support/team/{userId}', { params: { path: { userId: agent.userId.trim() } }, body: { status: 'available', level: agent.level, leadUserId: agent.leadUserId || null, maxOpen: agent.maxOpen ?? 20 } })), (o) => o.closeAfterSave(), overlay);
                  }}
                >
                  <Field label={t('support.settings.agentUserId')} error={fieldError(t, error, 'userId')}>
                    <TextInput value={agent.userId} maxLength={36} onChange={(e) => setAgent((a) => ({ ...a, userId: e.target.value }))} />
                  </Field>
                  <Field label={t('support.desk.assignee')}>
                    <Select value={agent.level} onValueChange={(v) => setAgent((a) => ({ ...a, level: v }))} options={(['agent', 'lead', 'manager'] as const).map((l) => ({ value: l, label: t(`support.desk.level.${l}` as MessageKey) }))} />
                  </Field>
                  <Field label={t('support.settings.lead')} optional>
                    <Select value={agent.leadUserId} placeholder="—" onValueChange={(v) => setAgent((a) => ({ ...a, leadUserId: v }))} options={team.filter((m) => m.level !== 'agent').map((m) => ({ value: m.userId, label: m.name }))} />
                  </Field>
                  <Field label={t('support.settings.maxOpen')}>
                    <NumberInput value={agent.maxOpen} min={1} max={500} onValueChange={(v) => setAgent((a) => ({ ...a, maxOpen: v }))} />
                  </Field>
                  <Button type="submit" variant="ghost" loading={busy === 'agent'} disabled={!/^[0-9a-f-]{36}$/i.test(agent.userId.trim())}>
                    {t('support.settings.addAgent')}
                  </Button>
                </form>
              )}
            </section>
            <ActionError error={error} />
            <ReasonModal
              open={removing !== null}
              onOpenChange={(o) => !o && setRemoving(null)}
              danger
              title={t('support.settings.remove')}
              description={t('support.settings.removeReason')}
              confirmLabel={t('support.settings.remove')}
              onConfirm={async (reason) => {
                await call((api) => api.POST('/founder/support/team/{userId}/remove', { params: { path: { userId: removing as string } }, body: { reason } }));
                overlay.closeAfterSave();
              }}
            />
          </div>
        )}
      </WithOverlay>
    </RouteSheet>
  );
}
