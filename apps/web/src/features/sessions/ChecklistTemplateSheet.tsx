'use client';

import { ApiError } from '@af/sdk';
import { Button, Checkbox, EmptyState, Field, Icon, IconButton, Pill, SegmentedControl, Select, Skeleton, TextInput } from '@af/ui';
import { ArrowDown, ArrowUp, Plus, Trash } from '@af/ui/icons';
import { useCallback, useEffect, useState } from 'react';
import { RouteSheet, useOverlay } from '@/components/overlay/RouteOverlay';
import { useApi } from '@/lib/api/client';
import { useApp } from '@/lib/app-context';
import { BUILTIN_LABELS, checklistLabel } from './checklistLabels';
import { sessionFailure } from './errors';
import { addTemplateItem, moveTemplateItem, type EditableItem } from './templateEdit';
import { PHASES, type ChecklistPhase, type ChecklistTemplate } from './types';
import './sessions.css';

type Level = 'clinic' | 'organization';

/**
 * The unit's Clinical Checklist template (`/sessoes/checklist`): the items of each phase, which are
 * required, the clinic's own items, and the built-in ones back with one tap. A unit can follow the
 * organization's default or have its own.
 */
export function ChecklistTemplateSheet({ mode }: { mode: 'intercepted' | 'page' }) {
  const { t } = useApp();
  return (
    <RouteSheet mode={mode} parentHref="/agenda" size="lg" title={t('sessions.template.title')} description={t('sessions.template.description')}>
      <TemplateEditor />
    </RouteSheet>
  );
}

function TemplateEditor() {
  const { t, can, selection } = useApp();
  const { call } = useApi();
  const overlay = useOverlay();
  const orgWide = !!selection.orgId && can('clinical.checklist.manage', { kind: 'organization', orgId: selection.orgId });
  const [level, setLevel] = useState<Level>('clinic');
  const [loaded, setLoaded] = useState<{ level: Level; template: ChecklistTemplate } | null>(null);
  const [items, setItems] = useState<EditableItem[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const allowed = can('clinical.checklist.manage');

  const load = useCallback(
    (l: Level) =>
      call((api) => api.GET('/checklist-template', { params: { query: { level: l } } })).then((tpl) => {
        setLoaded({ level: l, template: tpl });
        setItems(tpl.items.map((i) => ({ ...i, uid: `${i.phase}:${i.key}` })));
      }),
    [call],
  );
  useEffect(() => {
    load(level).catch(() => setError(t('sessions.template.loadFailed')));
  }, [load, level, t]);

  if (!allowed) return <EmptyState size="compact" title={t('sessions.template.noAccess')} />;
  if (!loaded || loaded.level !== level) return <Skeleton height={320} />;

  const update = (uid: string, change: Partial<EditableItem>) => setItems((prev) => prev.map((i) => (i.uid === uid ? { ...i, ...change } : i)));
  const usedKeys = new Set(items.map((i) => i.key));
  const missingBuiltins = Object.keys(BUILTIN_LABELS).filter((k) => !usedKeys.has(k));

  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      await call((api) =>
        api.PUT('/checklist-template', {
          body: {
            level,
            version: loaded.template.source === level ? loaded.template.version : 0,
            items: items.map((i) => ({ key: i.key, phase: i.phase, label: i.builtin ? null : i.label?.trim() || null, required: i.required })),
          },
        }),
      );
      overlay.closeAfterSave();
    } catch (e) {
      setError(sessionFailure(t, e) ?? null);
      if (e instanceof ApiError && e.code === 'conflict') await load(level);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="session-stack">
      {orgWide && (
        <SegmentedControl<Level>
          aria-label={t('sessions.template.level')}
          value={level}
          onValueChange={setLevel}
          options={[
            { value: 'clinic', label: t('sessions.template.level.clinic') },
            { value: 'organization', label: t('sessions.template.level.organization') },
          ]}
        />
      )}
      <p className="muted small">{t(`sessions.template.source.${loaded.template.source}`)}</p>
      {PHASES.map((phase) => (
        <PhaseEditor
          key={phase}
          phase={phase}
          items={items.filter((i) => i.phase === phase)}
          onChange={update}
          onRemove={(uid) => setItems((prev) => prev.filter((i) => i.uid !== uid))}
          onMove={(uid, dir) => setItems((prev) => moveTemplateItem(prev, uid, dir))}
          onAdd={(label) => setItems((prev) => addTemplateItem(prev, phase, label))}
        />
      ))}
      {missingBuiltins.length > 0 && (
        <Field label={t('sessions.template.addBuiltin')}>
          <Select
            value=""
            placeholder={t('sessions.template.pickBuiltin')}
            options={missingBuiltins.map((k) => ({ value: k, label: checklistLabel(t, { key: k, label: null }) }))}
            onValueChange={(key) => setItems((prev) => [...prev, { key, phase: builtinPhase(key), label: null, required: false, position: prev.length, builtin: true, uid: `${builtinPhase(key)}:${key}` }])}
          />
        </Field>
      )}
      {error && (
        <p className="af-error-text" role="alert">
          {error}
        </p>
      )}
      <div className="session-card__actions">
        <Button variant="ghost" onClick={() => overlay.close()}>
          {t('records.cancel')}
        </Button>
        <Button loading={busy} disabled={items.length === 0} onClick={() => void save()}>
          {t('sessions.template.save')}
        </Button>
      </div>
    </div>
  );
}

/** Where a built-in item belongs when added back (its usual phase). */
function builtinPhase(key: string): ChecklistPhase {
  if (['asepsis_done', 'lots_recorded', 'alert_signs_monitored'].includes(key)) return 'during';
  if (['aftercare_given', 'care_followup_active', 'photos_after', 'return_scheduled'].includes(key)) return 'after';
  return 'before';
}

function PhaseEditor({
  phase,
  items,
  onChange,
  onRemove,
  onMove,
  onAdd,
}: {
  phase: ChecklistPhase;
  items: EditableItem[];
  onChange: (uid: string, change: Partial<EditableItem>) => void;
  onRemove: (uid: string) => void;
  onMove: (uid: string, dir: -1 | 1) => void;
  onAdd: (label: string) => void;
}) {
  const { t } = useApp();
  const [text, setText] = useState('');
  return (
    <section className="session-card" aria-labelledby={`tpl-${phase}`}>
      <h3 id={`tpl-${phase}`} className="session-card__title">
        {t(`sessions.checklist.phase.${phase}`)}
      </h3>
      <ul className="template-items">
        {items.map((i, idx) => (
          <li key={i.uid} className="template-item">
            {i.builtin ? (
              <span className="template-item__label">
                {checklistLabel(t, i)}{' '}
                <Pill size="sm" tone="line">
                  {t('sessions.template.builtin')}
                </Pill>
              </span>
            ) : (
              <TextInput size="sm" value={i.label ?? ''} maxLength={160} aria-label={t('sessions.template.itemText')} onChange={(e) => onChange(i.uid, { label: e.target.value })} />
            )}
            <Checkbox checked={i.required} onCheckedChange={(v) => onChange(i.uid, { required: v })} label={t('sessions.checklist.required')} />
            <span className="template-item__tools">
              <IconButton size="sm" variant="plain" icon={<Icon icon={ArrowUp} />} aria-label={t('sessions.template.moveUp')} disabled={idx === 0} onClick={() => onMove(i.uid, -1)} />
              <IconButton size="sm" variant="plain" icon={<Icon icon={ArrowDown} />} aria-label={t('sessions.template.moveDown')} disabled={idx === items.length - 1} onClick={() => onMove(i.uid, 1)} />
              <IconButton size="sm" variant="plain" icon={<Icon icon={Trash} />} aria-label={t('sessions.template.remove')} onClick={() => onRemove(i.uid)} />
            </span>
          </li>
        ))}
      </ul>
      <form
        className="template-add"
        onSubmit={(e) => {
          e.preventDefault();
          if (text.trim().length < 2) return;
          onAdd(text.trim());
          setText('');
        }}
      >
        <TextInput size="sm" value={text} maxLength={160} aria-label={t('sessions.template.newItem', { phase: t(`sessions.checklist.phase.${phase}`) })} placeholder={t('sessions.template.newItemPlaceholder')} onChange={(e) => setText(e.target.value)} />
        <Button size="sm" variant="ghost" type="submit" leadingIcon={<Icon icon={Plus} />} disabled={text.trim().length < 2}>
          {t('sessions.template.add')}
        </Button>
      </form>
    </section>
  );
}

