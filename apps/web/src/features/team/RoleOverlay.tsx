'use client';

import { ArrowCounterClockwise, Trash } from '@phosphor-icons/react';
import { Button, Field, Icon, Pill, SegmentedControl, Textarea, TextInput, Toggle } from '@af/ui';
import { useMemo, useState } from 'react';
import type { MessageKey } from '@/i18n';
import { ErrorText, fieldErrors } from '@/components/ErrorText';
import { RouteSheet } from '@/components/overlay/RouteOverlay';
import { useApi } from '@/lib/api/client';
import { useApp } from '@/lib/app-context';
import { levelsOf } from './grants';
import { ConfirmDialog, OverlayConsumer, useLevelLabel, type OverlayApi } from './parts';
import type { CatalogItem, Role, ScopeType, TeamScope } from './types';

interface Props {
  readonly mode: 'intercepted' | 'page';
  readonly scope: TeamScope;
  /** null = a new role. */
  readonly template: Role | null;
  readonly catalog: CatalogItem[];
}

const FORM_ID = 'team-role-form';

const MODULE_LABELS: Record<string, MessageKey> = {
  team: 'team.moduleTeam',
  org: 'team.moduleOrg',
  billing: 'team.moduleBilling',
  spend: 'team.moduleSpend',
  ai: 'team.moduleAi',
  platform: 'team.modulePlatform',
};

/** Role templates: name, description and a permission/scope matrix. Editing a role never changes grants already given. */
export function RoleOverlay({ mode, scope, template: role, catalog }: Props) {
  const { t } = useApp();
  const { call } = useApi();
  const levelLabel = useLevelLabel();
  const editable = scope.caps.roleManage && !role?.deleted;
  const [name, setName] = useState(role?.name ?? '');
  const [description, setDescription] = useState(role?.description ?? '');
  const [perms, setPerms] = useState<Record<string, ScopeType | undefined>>(() =>
    Object.fromEntries((role?.permissions ?? []).map((p) => [p.permissionKey, p.scopeType])),
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [dialog, setDialog] = useState<'delete' | 'restore' | null>(null);
  const fields = fieldErrors(error);
  const groups = useMemo(() => {
    const map = new Map<string, CatalogItem[]>();
    for (const item of catalog) map.set(item.module, [...(map.get(item.module) ?? []), item]);
    return [...map.entries()];
  }, [catalog]);
  const known = new Set(catalog.map((c) => c.key));
  const list = Object.entries(perms)
    .filter((e): e is [string, ScopeType] => !!e[1] && known.has(e[0]))
    .map(([permissionKey, scopeType]) => ({ permissionKey, scopeType }));
  const valid = name.trim().length >= 2;

  const save = async (overlay: OverlayApi) => {
    setBusy(true);
    setError(null);
    try {
      if (role) {
        await call((api) =>
          api.PATCH('/team/roles/{roleId}', {
            params: { path: { roleId: role.id } },
            body: { name: name.trim(), description: description.trim() || null, permissions: list },
          }),
        );
      } else {
        await call((api) =>
          api.POST('/team/roles', {
            body: { name: name.trim(), description: description.trim() || null, permissions: list },
          }),
        );
      }
      overlay.closeAfterSave();
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };

  const defaultLevel = (item: CatalogItem): ScopeType => {
    const levels = levelsOf(item, scope.space);
    return (levels.includes('clinic') ? 'clinic' : levels[0]) ?? 'organization';
  };

  const footer = scope.caps.roleManage ? (
    <OverlayConsumer>
      {(overlay) => (
        <div className="team-footer">
          <div className="row">
            {role && !role.deleted && (
              <Button
                type="button"
                variant="quiet"
                leadingIcon={<Icon icon={Trash} />}
                onClick={() => setDialog('delete')}
              >
                {t('team.roleDelete')}
              </Button>
            )}
            {role?.deleted && (
              <Button
                type="button"
                variant="ghost"
                leadingIcon={<Icon icon={ArrowCounterClockwise} />}
                onClick={() => setDialog('restore')}
              >
                {t('common.restore')}
              </Button>
            )}
          </div>
          <div className="row">
            <Button type="button" variant="ghost" onClick={() => overlay.close()}>
              {t('common.cancel')}
            </Button>
            {editable && (
              <Button type="submit" form={FORM_ID} loading={busy} disabled={!valid}>
                {role ? t('common.save') : t('team.roleCreate')}
              </Button>
            )}
          </div>
        </div>
      )}
    </OverlayConsumer>
  ) : undefined;

  return (
    <RouteSheet
      mode={mode}
      parentHref={`${scope.base}?tab=funcoes`}
      size="lg"
      eyebrow={t('team.roleEyebrow')}
      title={role ? role.name : t('team.roleNewTitle')}
      description={t('team.rolesTemplateNote')}
      headerAside={role?.deleted ? <Pill tone="line">{t('team.rolesTrash')}</Pill> : undefined}
      footer={footer}
    >
      <OverlayConsumer>
        {(overlay) => (
          <form
            id={FORM_ID}
            className="stack stack--lg"
            onSubmit={(e) => {
              e.preventDefault();
              if (editable && valid) void save(overlay);
            }}
          >
            {role?.deleted && <p className="small muted">{t('team.roleDeletedNote')}</p>}
            {!scope.caps.roleManage && <p className="small muted">{t('team.roleReadOnly')}</p>}
            <div className="team-form-grid">
              <Field label={t('team.fieldRoleName')} error={fields.name} required>
                <TextInput
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  maxLength={100}
                  readOnly={!editable}
                />
              </Field>
              <Field label={t('team.fieldRoleDescription')} error={fields.description} optional>
                <Textarea
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  maxLength={500}
                  rows={2}
                  readOnly={!editable}
                />
              </Field>
            </div>

            <section className="stack" aria-labelledby="role-matrix">
              <div className="row row--between">
                <h3 id="role-matrix" className="team-section-title">
                  {t('team.roleMatrix')}
                </h3>
                <span className="small muted">
                  {t('team.grantsCount', { on: list.length, total: catalog.length })}
                </span>
              </div>
              {scope.space === 'organization' && <p className="small muted">{t('team.roleMatrixHint')}</p>}
              <div className="team-grants" data-testid="role-matrix">
                {groups.map(([module, items]) => (
                  <section key={module} className="team-grants__group" aria-labelledby={`rgrp-${module}`}>
                    <h4 id={`rgrp-${module}`} className="team-grants__title">
                      {MODULE_LABELS[module] ? t(MODULE_LABELS[module]) : t('team.moduleOther')}
                    </h4>
                    <ul className="team-grants__list">
                      {items.map((item) => {
                        const levels = levelsOf(item, scope.space);
                        const current = perms[item.key];
                        return (
                          <li
                            key={item.key}
                            className="team-perm"
                            data-permission={item.key}
                            data-on={current ? 'true' : 'false'}
                          >
                            <div className="team-perm__main">
                              <Toggle
                                size="sm"
                                checked={!!current}
                                disabled={!editable}
                                aria-label={item.label}
                                onCheckedChange={(c) =>
                                  setPerms((p) => ({ ...p, [item.key]: c ? defaultLevel(item) : undefined }))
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
                                </span>
                                <code className="team-perm__key">{item.key}</code>
                              </div>
                            </div>
                            {current && levels.length > 1 && (
                              <div className="team-perm__scope">
                                <SegmentedControl<ScopeType>
                                  size="sm"
                                  aria-label={t('team.grantsScopeOf', { permission: item.label })}
                                  value={current}
                                  disabled={!editable}
                                  onValueChange={(v) => setPerms((p) => ({ ...p, [item.key]: v }))}
                                  options={levels.map((l) => ({
                                    value: l,
                                    label: l === 'clinic' ? t('team.levelClinicRole') : levelLabel(l),
                                  }))}
                                />
                              </div>
                            )}
                          </li>
                        );
                      })}
                    </ul>
                  </section>
                ))}
              </div>
            </section>

            {error && !fields.name && !fields.description ? <ErrorText error={error} /> : null}

            {role && (
              <>
                <ConfirmDialog
                  open={dialog === 'delete'}
                  onOpenChange={(o) => !o && setDialog(null)}
                  title={t('team.roleDeleteTitle', { name: role.name })}
                  description={t('common.trashNote')}
                  confirmLabel={t('common.delete')}
                  danger
                  withReason
                  onConfirm={async (reason) => {
                    await call((api) =>
                      api.POST('/team/roles/{roleId}/delete', {
                        params: { path: { roleId: role.id } },
                        body: { reason },
                      }),
                    );
                    setDialog(null);
                    overlay.closeAfterSave(t('team.roleDeletedToast'));
                  }}
                />
                <ConfirmDialog
                  open={dialog === 'restore'}
                  onOpenChange={(o) => !o && setDialog(null)}
                  title={t('team.roleRestoreTitle', { name: role.name })}
                  confirmLabel={t('common.restore')}
                  onConfirm={async () => {
                    await call((api) =>
                      api.POST('/team/roles/{roleId}/restore', {
                        params: { path: { roleId: role.id } },
                        body: {},
                      }),
                    );
                    setDialog(null);
                    overlay.closeAfterSave(t('team.roleRestoredToast'));
                  }}
                />
              </>
            )}
          </form>
        )}
      </OverlayConsumer>
    </RouteSheet>
  );
}
