'use client';

import { LockSimple } from '@phosphor-icons/react';
import { Checkbox, Icon, Pill, SegmentedControl, Toggle } from '@af/ui';
import { useId, useMemo } from 'react';
import type { MessageKey } from '@/i18n';
import { useApp } from '@/lib/app-context';
import {
  canGrant,
  defaultState,
  levelGrantable,
  levelsOf,
  specToken,
  switchLevel,
  type EditorState,
  type GrantContext,
  type PermState,
} from './grants';
import { useLevelLabel, useTeamFormat } from './parts';
import type { CatalogItem, ScopeType, TeamScope } from './types';

const MODULE_LABELS: Record<string, MessageKey> = {
  team: 'team.moduleTeam',
  org: 'team.moduleOrg',
  billing: 'team.moduleBilling',
  spend: 'team.moduleSpend',
  ai: 'team.moduleAi',
  platform: 'team.modulePlatform',
};

export interface GrantEditorProps {
  readonly scope: TeamScope;
  readonly catalog: readonly CatalogItem[];
  readonly value: EditorState;
  readonly onChange: (next: EditorState) => void;
  /** Existing grant tokens the person cannot take away (law 6): they stay as they are. */
  readonly locked?: ReadonlySet<string>;
  /** Expiry of existing grants, by token. */
  readonly expiries?: ReadonlyMap<string, string | null>;
  /** Units the grantee works in (default for unit-level permissions). */
  readonly preferredUnits: readonly string[];
  readonly readOnly?: boolean;
}

/**
 * The per-permission editor: every permission of the catalog grouped by module, with an on/off and
 * a scope among those it allows here. What the person cannot grant is visibly disabled, with the
 * reason (law 6). The API checks everything again when saving.
 */
export function GrantEditor({
  scope,
  catalog,
  value,
  onChange,
  locked = new Set(),
  expiries = new Map(),
  preferredUnits,
  readOnly,
}: GrantEditorProps) {
  const { t, session } = useApp();
  const ctx: GrantContext = useMemo(
    () => ({ session, space: scope.space, orgId: scope.orgId }),
    [session, scope.space, scope.orgId],
  );
  const groups = useMemo(() => {
    const map = new Map<string, CatalogItem[]>();
    for (const item of catalog) map.set(item.module, [...(map.get(item.module) ?? []), item]);
    return [...map.entries()];
  }, [catalog]);
  const allUnits = useMemo(() => scope.units.map((u) => u.id), [scope.units]);
  const on = catalog.filter((c) => value[c.key]).length;
  const anyDisabled =
    !readOnly &&
    catalog.some((c) => !levelsOf(c, scope.space).some((l) => levelGrantable(ctx, c, l, allUnits)));

  const set = (key: string, next: PermState | undefined) => onChange({ ...value, [key]: next });

  return (
    <div className="team-grants" data-testid="grant-editor">
      <div className="row row--between">
        <span className="small muted">{t('team.grantsCount', { on, total: catalog.length })}</span>
        {anyDisabled && (
          <span className="team-law small">
            <Icon icon={LockSimple} />
            {t('team.grantsLaw')}
          </span>
        )}
      </div>
      {groups.map(([module, items]) => (
        <section key={module} className="team-grants__group" aria-labelledby={`grp-${module}`}>
          <h3 id={`grp-${module}`} className="team-grants__title">
            {MODULE_LABELS[module] ? t(MODULE_LABELS[module]) : t('team.moduleOther')}
          </h3>
          <ul className="team-grants__list">
            {items.map((item) => (
              <PermissionRow
                key={item.key}
                item={item}
                ctx={ctx}
                state={value[item.key]}
                onChange={(s) => set(item.key, s)}
                locked={locked}
                expiries={expiries}
                units={scope.units}
                preferredUnits={preferredUnits}
                allUnits={allUnits}
                readOnly={readOnly}
              />
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}

function PermissionRow({
  item,
  ctx,
  state,
  onChange,
  locked,
  expiries,
  units,
  preferredUnits,
  allUnits,
  readOnly,
}: {
  item: CatalogItem;
  ctx: GrantContext;
  state: PermState | undefined;
  onChange: (s: PermState | undefined) => void;
  locked: ReadonlySet<string>;
  expiries: ReadonlyMap<string, string | null>;
  units: TeamScope['units'];
  preferredUnits: readonly string[];
  allUnits: readonly string[];
  readOnly?: boolean;
}) {
  const { t } = useApp();
  const fmt = useTeamFormat();
  const levelLabel = useLevelLabel();
  const hintId = useId();
  const levels = levelsOf(item, ctx.space);
  const grantableLevels = levels.filter((l) => levelGrantable(ctx, item, l, allUnits));
  const tokens = state ? tokensFor(item.key, state) : [];
  const lockedHere = [...locked].some((tok) => tok.startsWith(`${item.key}|`));
  const toggleDisabled =
    readOnly || (state ? lockedHere : !defaultState(ctx, item, preferredUnits, allUnits));
  const blocked = !readOnly && (state ? lockedHere : grantableLevels.length === 0);
  const expiry = tokens.map((tok) => expiries.get(tok)).find((e) => !!e);
  const unitChoices = state ? [...new Set([...allUnits, ...state.units])] : [];
  const unitName = (id: string) => units.find((u) => u.id === id)?.name ?? t('team.unitUnknown');

  const toggleUnit = (level: 'clinic' | 'own', unit: string, checked: boolean) => {
    if (!state) return;
    const next = checked ? [...state.units, unit] : state.units.filter((u) => u !== unit);
    onChange({ level, units: next });
  };

  return (
    <li className="team-perm" data-permission={item.key} data-on={state ? 'true' : 'false'}>
      <div className="team-perm__main">
        <Toggle
          size="sm"
          checked={!!state}
          disabled={toggleDisabled}
          aria-label={item.label}
          aria-describedby={blocked ? hintId : undefined}
          onCheckedChange={(checked) =>
            onChange(checked ? (defaultState(ctx, item, preferredUnits, allUnits) ?? undefined) : undefined)
          }
        />
        <div className="team-perm__text">
          <span className="team-perm__label">
            {item.label}
            {item.sensitive && (
              <Pill tone="warn" size="sm">
                {t('team.grantsSensitive')}
              </Pill>
            )}
            {expiry && (
              <Pill tone="line" size="sm">
                {t('team.grantsUntil', { date: fmt.date(expiry) })}
              </Pill>
            )}
          </span>
          <code className="team-perm__key">{item.key}</code>
          {blocked && (
            <span id={hintId} className="team-perm__hint">
              <Icon icon={LockSimple} />
              {state ? t('team.grantsLockedKeep') : t('team.grantsLaw')}
            </span>
          )}
        </div>
      </div>
      {state && levels.length > 1 && (
        <div className="team-perm__scope">
          <SegmentedControl<ScopeType>
            size="sm"
            aria-label={t('team.grantsScopeOf', { permission: item.label })}
            value={state.level}
            disabled={readOnly}
            onValueChange={(level) =>
              onChange(switchLevel(ctx, item, state, level, preferredUnits, allUnits))
            }
            options={levels.map((l) => ({
              value: l,
              label: levelLabel(l),
              disabled: l !== state.level && (lockedHere || !levelGrantable(ctx, item, l, allUnits)),
            }))}
          />
          {state.level === 'clinic' && (
            <div
              className="team-perm__units"
              role="group"
              aria-label={t('team.grantsUnitsOf', { permission: item.label })}
            >
              {unitChoices.map((u) => {
                const checked = state.units.includes(u);
                const tok = specToken(item.key, 'clinic', u);
                const disabled =
                  readOnly ||
                  (checked ? locked.has(tok) || state.units.length === 1 : !canGrant(ctx, item, 'clinic', u));
                return (
                  <Checkbox
                    key={u}
                    label={unitName(u)}
                    checked={checked}
                    disabled={disabled}
                    onCheckedChange={(c) => toggleUnit('clinic', u, c)}
                  />
                );
              })}
            </div>
          )}
          {state.level === 'own' && (
            <div
              className="team-perm__units"
              role="group"
              aria-label={t('team.grantsUnitsOf', { permission: item.label })}
            >
              <Checkbox
                label={t('team.ownEverywhere')}
                checked={state.units.length === 0}
                disabled={
                  readOnly ||
                  state.units.length === 0 ||
                  !canGrant(ctx, item, 'own', null) ||
                  state.units.some((u) => locked.has(specToken(item.key, 'own', u)))
                }
                onCheckedChange={(c) => c && onChange({ level: 'own', units: [] })}
              />
              {unitChoices.map((u) => {
                const checked = state.units.includes(u);
                const tok = specToken(item.key, 'own', u);
                const disabled =
                  readOnly ||
                  (checked
                    ? locked.has(tok) || state.units.length === 1
                    : !canGrant(ctx, item, 'own', u) ||
                      (state.units.length === 0 && locked.has(specToken(item.key, 'own', null))));
                return (
                  <Checkbox
                    key={u}
                    label={unitName(u)}
                    checked={checked}
                    disabled={disabled}
                    onCheckedChange={(c) => toggleUnit('own', u, c)}
                  />
                );
              })}
            </div>
          )}
        </div>
      )}
    </li>
  );
}

function tokensFor(key: string, s: PermState): string[] {
  if (s.level === 'clinic' || (s.level === 'own' && s.units.length))
    return s.units.map((u) => specToken(key, s.level, u));
  return [specToken(key, s.level, null)];
}
