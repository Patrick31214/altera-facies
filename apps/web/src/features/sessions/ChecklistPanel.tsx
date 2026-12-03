'use client';

import { Button, Checkbox, Icon, Pill, SegmentedControl, TextInput, useToast } from '@af/ui';
import { ListChecks, NotePencil } from '@af/ui/icons';
import { useMemo, useState } from 'react';
import { useApi } from '@/lib/api/client';
import { useApp } from '@/lib/app-context';
import { useFmt } from '../founder/shared';
import { checklistLabel } from './checklistLabels';
import { sessionFailure } from './errors';
import { checklistPayload, checklistRows, currentPhase, phaseProgress, type ChecklistRow } from './logic';
import { PHASES, type ChecklistPhase, type ChecklistTemplate, type Session } from './types';

/**
 * The Clinical Checklist (before, during, after) from the unit's template. Each phase is saved on its
 * own, with who and when per item; the save is confirmed ("Alterações salvas") and the screen stays.
 */
export function ChecklistPanel({ session, template, reload }: { session: Session; template: ChecklistTemplate; reload: () => Promise<unknown> }) {
  const { t, can } = useApp();
  const { call } = useApi();
  const toast = useToast();
  const fmt = useFmt();
  const [phase, setPhase] = useState<ChecklistPhase>(currentPhase(session.status));
  const fromServer = useMemo(() => Object.fromEntries(PHASES.map((p) => [p, checklistRows(template.items, session.checklist, p)])) as Record<ChecklistPhase, ChecklistRow[]>, [template, session.checklist]);
  const [rows, setRows] = useState(fromServer);
  const [dirty, setDirty] = useState<Set<ChecklistPhase>>(new Set());
  const [notesOpen, setNotesOpen] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  // The checklist saved on the server (after a save or a reload) replaces what is on screen.
  const [base, setBase] = useState(fromServer);
  if (base !== fromServer) {
    setBase(fromServer);
    setRows(fromServer);
    setDirty(new Set());
  }

  const editable = can('clinical.session.manage') && session.status !== 'cancelled' && session.status !== 'no_show';
  const current = rows[phase];

  const update = (key: string, change: Partial<ChecklistRow>) => {
    setRows((prev) => ({ ...prev, [phase]: prev[phase].map((r) => (r.key === key ? { ...r, ...change } : r)) }));
    setDirty((d) => new Set(d).add(phase));
  };

  const save = async () => {
    setBusy(true);
    try {
      await call((api) => api.PUT('/sessions/{sessionId}/checklist', { params: { path: { sessionId: session.id } }, body: { phase, items: checklistPayload(current) } }));
      toast.success(t('common.saved'));
      setDirty((d) => {
        const n = new Set(d);
        n.delete(phase);
        return n;
      });
      await reload();
    } catch (e) {
      toast.error(sessionFailure(t, e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="session-card" aria-labelledby="session-checklist-title">
      <header className="session-card__head">
        <h3 id="session-checklist-title" className="session-card__title">
          <Icon icon={ListChecks} /> {t('sessions.checklist.title')}
        </h3>
        {can('clinical.checklist.manage') && (
          <Button size="sm" variant="quiet" href="/sessoes/checklist">
            {t('sessions.checklist.editTemplate')}
          </Button>
        )}
      </header>
      <SegmentedControl
        size="sm"
        fullWidth
        aria-label={t('sessions.checklist.phase')}
        value={phase}
        onValueChange={setPhase}
        options={PHASES.map((p) => {
          const pr = phaseProgress(rows[p]);
          return { value: p, label: `${t(`sessions.checklist.phase.${p}`)} · ${pr.done}/${pr.total}` };
        })}
      />
      {current.length === 0 ? (
        <p className="muted small">{t('sessions.checklist.emptyPhase')}</p>
      ) : (
        <ul className="session-checklist" aria-label={t(`sessions.checklist.phase.${phase}`)}>
          {current.map((r) => (
            <li key={r.key} className="session-checklist__row">
              <Checkbox
                checked={r.done}
                disabled={!editable}
                onCheckedChange={(done) => update(r.key, { done })}
                label={
                  <span>
                    {checklistLabel(t, r)}
                    {r.required && (
                      <Pill size="sm" tone="line">
                        {t('sessions.checklist.required')}
                      </Pill>
                    )}
                  </span>
                }
                description={r.at ? t('sessions.checklist.doneAt', { date: fmt.dateTime(r.at) }) : undefined}
              />
              {editable && !notesOpen.has(r.key) && !r.note && (
                <Button size="sm" variant="quiet" leadingIcon={<Icon icon={NotePencil} />} onClick={() => setNotesOpen((s) => new Set(s).add(r.key))} aria-label={t('sessions.checklist.addNoteFor', { item: checklistLabel(t, r) })}>
                  {t('sessions.checklist.addNote')}
                </Button>
              )}
              {(notesOpen.has(r.key) || r.note) && (
                <TextInput
                  size="sm"
                  value={r.note}
                  disabled={!editable}
                  maxLength={500}
                  aria-label={t('sessions.checklist.noteFor', { item: checklistLabel(t, r) })}
                  placeholder={t('sessions.checklist.notePlaceholder')}
                  onChange={(e) => update(r.key, { note: e.target.value })}
                />
              )}
            </li>
          ))}
        </ul>
      )}
      {editable && (
        <div className="session-card__actions">
          {dirty.has(phase) && <span className="muted small">{t('sessions.checklist.unsaved')}</span>}
          <Button size="sm" loading={busy} disabled={!dirty.has(phase)} onClick={() => void save()}>
            {t('sessions.checklist.save', { phase: t(`sessions.checklist.phase.${phase}`) })}
          </Button>
        </div>
      )}
    </section>
  );
}
