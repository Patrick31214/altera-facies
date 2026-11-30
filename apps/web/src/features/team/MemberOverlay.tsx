'use client';

import { ArrowCounterClockwise, SignOut, UserMinus } from '@phosphor-icons/react';
import { ApiError } from '@af/sdk';
import {
  Avatar,
  Button,
  Checkbox,
  Divider,
  Field,
  Icon,
  Pill,
  SegmentedControl,
  Select,
  TextInput,
} from '@af/ui';
import { useMemo, useState } from 'react';
import { ErrorText, fieldErrors } from '@/components/ErrorText';
import { RouteSheet } from '@/components/overlay/RouteOverlay';
import { useApi } from '@/lib/api/client';
import { useApp } from '@/lib/app-context';
import { GrantEditor } from './GrantEditor';
import {
  applyRole,
  canGrant,
  specToken,
  specsFromState,
  stateFromGrants,
  tokensOf,
  type EditorState,
  type ExistingGrant,
  type GrantContext,
} from './grants';
import {
  ConfirmDialog,
  MemberStatusPill,
  MfaPill,
  OverlayConsumer,
  useTeamFormat,
  type OverlayApi,
} from './parts';
import type { CatalogItem, MemberDetail, Role, TeamScope } from './types';

interface Props {
  readonly mode: 'intercepted' | 'page';
  readonly scope: TeamScope;
  readonly member: MemberDetail;
  readonly catalog: CatalogItem[] | null;
  readonly roles: Role[] | null;
}

const sameSet = (a: Iterable<string>, b: Iterable<string>) => {
  const x = new Set(a);
  const y = new Set(b);
  return x.size === y.size && [...x].every((v) => y.has(v));
};

/** A member of the team: details, the per-permission editor, sessions, removal and restore. */
export function MemberOverlay({ mode, scope, member, catalog, roles }: Props) {
  const { t, session } = useApp();
  const { call } = useApi();
  const fmt = useTeamFormat();
  const ctx: GrantContext = useMemo(
    () => ({ session, space: scope.space, orgId: scope.orgId }),
    [session, scope.space, scope.orgId],
  );
  const isSelf = member.userId === scope.actorId;
  const removed = member.status === 'removed';
  const protectedMember = member.isFounder;
  const org = scope.space === 'organization';

  // ── Details (organization space) ──
  const [title, setTitle] = useState(member.title ?? '');
  const [units, setUnits] = useState<string[]>(member.clinicIds);
  const [status, setStatus] = useState<'active' | 'suspended'>(
    member.status === 'suspended' ? 'suspended' : 'active',
  );
  const canEditDetails = org && scope.caps.memberUpdate && !protectedMember && !removed;
  const unitChoices = useMemo(
    () => [...new Set([...scope.units.map((u) => u.id), ...member.clinicIds])],
    [scope.units, member.clinicIds],
  );
  const unitName = (id: string) => scope.units.find((u) => u.id === id)?.name ?? t('team.unitUnknown');
  const detailsDirty =
    canEditDetails &&
    (title.trim() !== (member.title ?? '') ||
      !sameSet(units, member.clinicIds) ||
      status !== (member.status === 'suspended' ? 'suspended' : 'active'));

  // ── Grants ──
  const catalogKeys = useMemo(() => new Set((catalog ?? []).map((c) => c.key)), [catalog]);
  const existing: ExistingGrant[] = useMemo(
    () =>
      member.grants.map((g) => ({
        key: g.key,
        scopeType: g.scopeType,
        clinicId: g.clinicId,
        expiresAt: g.expiresAt,
      })),
    [member.grants],
  );
  const initial = useMemo(() => {
    const visible = existing.filter((g) => catalogKeys.has(g.key));
    const hidden = existing.filter((g) => !catalogKeys.has(g.key));
    const { state, extras } = stateFromGrants(visible);
    return { state, extras: [...extras, ...hidden] };
  }, [existing, catalogKeys]);
  const locked = useMemo(() => {
    const byKey = new Map((catalog ?? []).map((c) => [c.key, c]));
    const set = new Set<string>();
    for (const g of existing) {
      const item = byKey.get(g.key);
      if (!item || !canGrant(ctx, item, g.scopeType, g.clinicId))
        set.add(specToken(g.key, g.scopeType, g.clinicId));
    }
    return set;
  }, [existing, catalog, ctx]);
  const expiries = useMemo(
    () => new Map(existing.map((g) => [specToken(g.key, g.scopeType, g.clinicId), g.expiresAt])),
    [existing],
  );
  const [grants, setGrants] = useState<EditorState>(initial.state);
  const [appliedRole, setAppliedRole] = useState<{ id: string; state: EditorState } | null>(null);
  const [roleChoice, setRoleChoice] = useState('');
  const [roleNote, setRoleNote] = useState<string | null>(null);
  const grantsEditable = !!catalog && scope.caps.grantManage && !protectedMember && !isSelf && !removed;
  const specs = specsFromState(grants, initial.extras, existing);
  const grantsDirty =
    grantsEditable && !sameSet(tokensOf(specs), tokensOf(specsFromState(initial.state, initial.extras)));
  const activeRoles = (roles ?? []).filter((r) => !r.deleted);

  const applyRoleNow = () => {
    const role = activeRoles.find((r) => r.id === roleChoice);
    if (!role || !catalog) return;
    const { state, skipped } = applyRole(ctx, catalog, role, units);
    // Rows holding grants this person cannot take away stay as they are.
    const next: Record<string, EditorState[string]> = { ...state };
    for (const tok of locked) {
      const [key = ''] = tok.split('|');
      next[key] = grants[key];
    }
    setGrants(next);
    setAppliedRole({ id: role.id, state: next });
    setRoleNote(
      skipped ? t('team.roleSkipped', { count: skipped }) : t('team.roleApplied', { role: role.name }),
    );
  };

  // ── Save ──
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const save = async (overlay: OverlayApi) => {
    setSaving(true);
    setError(null);
    try {
      if (detailsDirty) {
        await call((api) =>
          api.PATCH('/team/members/{userId}', {
            params: { path: { userId: member.userId } },
            body: {
              title: title.trim() ? title.trim() : null,
              ...(sameSet(units, member.clinicIds) ? {} : { clinicIds: units }),
              ...(status !== (member.status === 'suspended' ? 'suspended' : 'active') ? { status } : {}),
            },
          }),
        );
      }
      if (grantsDirty) {
        await call((api) =>
          api.PUT('/team/members/{userId}/grants', {
            params: { path: { userId: member.userId } },
            body: {
              grants: specs,
              roleId: appliedRole && appliedRole.state === grants ? appliedRole.id : null,
            },
          }),
        );
      }
      overlay.closeAfterSave();
    } catch (e) {
      setError(e);
    } finally {
      setSaving(false);
    }
  };
  const cannotGrantKey =
    error instanceof ApiError && error.code === 'cannot_grant'
      ? (error.details.permissionKey as string | undefined)
      : undefined;
  const cannotGrantLabel = cannotGrantKey
    ? (catalog?.find((c) => c.key === cannotGrantKey)?.label ?? cannotGrantKey)
    : null;
  const fields = fieldErrors(error);

  // ── Sensitive actions ──
  const [dialog, setDialog] = useState<'signout' | 'remove' | 'restore' | null>(null);
  const canSignOut = scope.caps.sessionRevoke && !protectedMember && !isSelf && !removed;
  const canRemove = scope.caps.memberRemove && !protectedMember && !isSelf && !removed;
  const canRestore = scope.caps.memberRemove && removed && !isSelf;

  const grantsNote = protectedMember
    ? t('team.founderNote')
    : isSelf
      ? t('team.grantsSelf')
      : removed
        ? t('team.memberRemovedNote')
        : !scope.caps.grantManage
          ? t('team.grantsReadOnly')
          : null;

  const editable = canEditDetails || grantsEditable;
  const footer = editable ? (
    <OverlayConsumer>
      {(overlay) => (
        <div className="team-footer">
          <div className="team-footer__msg">
            {error ? (
              <>
                <ErrorText error={error} />
                {cannotGrantLabel && (
                  <p className="small">{t('team.cannotGrantDetail', { permission: cannotGrantLabel })}</p>
                )}
              </>
            ) : detailsDirty || grantsDirty ? (
              <span className="small muted">{t('team.unsaved')}</span>
            ) : null}
          </div>
          <div className="row">
            <Button variant="ghost" onClick={() => overlay.close()}>
              {t('common.cancel')}
            </Button>
            <Button
              loading={saving}
              disabled={!detailsDirty && !grantsDirty}
              onClick={() => void save(overlay)}
            >
              {t('team.saveChanges')}
            </Button>
          </div>
        </div>
      )}
    </OverlayConsumer>
  ) : undefined;

  return (
    <RouteSheet
      mode={mode}
      parentHref={scope.base}
      size="xl"
      eyebrow={t('team.memberEyebrow')}
      title={member.displayName}
      description={member.email}
      headerAside={<MemberStatusPill status={member.status} />}
      footer={footer}
    >
      <div className="stack stack--lg team-member">
        <div className="team-member__head">
          <Avatar name={member.displayName} size="lg" />
          <div className="stack team-member__facts">
            <div className="row">
              {member.isFounder && <Pill tone="ink">{t('team.founder')}</Pill>}
              {isSelf && <Pill tone="line">{t('team.you')}</Pill>}
              <MfaPill enrolled={member.mfaEnrolled} long />
              <Pill tone="line">{t('team.memberSessions', { count: member.activeSessions })}</Pill>
            </div>
            <dl className="team-facts small">
              {org && (
                <>
                  <dt>{t('team.colTitle')}</dt>
                  <dd>{member.title ?? '—'}</dd>
                  <dt>{t('team.colUnits')}</dt>
                  <dd>{member.clinicIds.length ? member.clinicIds.map(unitName).join(' · ') : '—'}</dd>
                </>
              )}
              <dt>{t('team.memberSince')}</dt>
              <dd>{fmt.date(member.joinedAt)}</dd>
              <dt>{t('team.colLastSignIn')}</dt>
              <dd>{member.lastSignInAt ? fmt.dateTime(member.lastSignInAt) : t('team.never')}</dd>
            </dl>
          </div>
        </div>

        {canEditDetails && (
          <section className="stack" aria-labelledby="member-details">
            <h3 id="member-details" className="team-section-title">
              {t('team.memberDetails')}
            </h3>
            <div className="team-form-grid">
              <Field
                label={t('team.fieldTitle')}
                hint={t('team.fieldTitleHint')}
                error={fields.title}
                optional
              >
                <TextInput value={title} onChange={(e) => setTitle(e.target.value)} maxLength={100} />
              </Field>
              {!isSelf && (
                <Field label={t('team.fieldStatus')} error={fields.status}>
                  <SegmentedControl<'active' | 'suspended'>
                    aria-label={t('team.fieldStatus')}
                    size="sm"
                    value={status}
                    onValueChange={setStatus}
                    options={[
                      { value: 'active', label: t('team.statusActiveLong') },
                      { value: 'suspended', label: t('team.statusSuspendedLong') },
                    ]}
                  />
                </Field>
              )}
            </div>
            <fieldset className="team-fieldset">
              <legend className="team-legend">{t('team.fieldUnits')}</legend>
              <p className="small muted">
                {scope.clinicId ? t('team.unitsOnlySelected') : t('team.fieldUnitsHint')}
              </p>
              <div className="team-units">
                {unitChoices.map((u) => (
                  <Checkbox
                    key={u}
                    label={unitName(u)}
                    checked={units.includes(u)}
                    disabled={!!scope.clinicId && u !== scope.clinicId}
                    onCheckedChange={(c) => setUnits((cur) => (c ? [...cur, u] : cur.filter((x) => x !== u)))}
                  />
                ))}
              </div>
              {fields.clinicIds && <p className="af-error-text">{fields.clinicIds}</p>}
            </fieldset>
          </section>
        )}

        <section className="stack" aria-labelledby="member-grants">
          <div className="row row--between">
            <h3 id="member-grants" className="team-section-title">
              {t('team.grantsTitle')}
            </h3>
            {grantsEditable && activeRoles.length > 0 && (
              <div className="row team-apply-role">
                <Select
                  aria-label={t('team.applyRoleLabel')}
                  placeholder={t('team.applyRolePlaceholder')}
                  size="sm"
                  value={roleChoice}
                  onValueChange={setRoleChoice}
                  options={activeRoles.map((r) => ({ value: r.id, label: r.name }))}
                />
                <Button size="sm" variant="ghost" disabled={!roleChoice} onClick={applyRoleNow}>
                  {t('team.applyRole')}
                </Button>
              </div>
            )}
          </div>
          {grantsNote && <p className="small muted">{grantsNote}</p>}
          {roleNote && (
            <p className="small team-note" role="status">
              {roleNote}
            </p>
          )}
          {catalog ? (
            protectedMember || removed ? null : (
              <GrantEditor
                scope={scope}
                catalog={catalog}
                value={grants}
                onChange={setGrants}
                locked={locked}
                expiries={expiries}
                preferredUnits={units}
                readOnly={!grantsEditable}
              />
            )
          ) : (
            <p className="small muted">{t('team.grantsHidden', { count: member.grants.length })}</p>
          )}
          {initial.extras.length > 0 && catalog && !protectedMember && (
            <p className="small muted">{t('team.grantsExtras', { count: initial.extras.length })}</p>
          )}
        </section>

        {(canSignOut || canRemove || canRestore) && (
          <>
            <Divider />
            <section className="stack" aria-labelledby="member-access">
              <h3 id="member-access" className="team-section-title">
                {t('team.memberAccess')}
              </h3>
              <div className="row">
                {canSignOut && (
                  <Button
                    variant="ghost"
                    size="sm"
                    leadingIcon={<Icon icon={SignOut} />}
                    onClick={() => setDialog('signout')}
                  >
                    {t('team.signOut')}
                  </Button>
                )}
                {canRemove && (
                  <Button
                    variant="danger"
                    size="sm"
                    leadingIcon={<Icon icon={UserMinus} />}
                    onClick={() => setDialog('remove')}
                  >
                    {t('team.remove')}
                  </Button>
                )}
                {canRestore && (
                  <Button
                    variant="primary"
                    size="sm"
                    leadingIcon={<Icon icon={ArrowCounterClockwise} />}
                    onClick={() => setDialog('restore')}
                  >
                    {t('common.restore')}
                  </Button>
                )}
              </div>
            </section>
          </>
        )}

        <OverlayConsumer>
          {(overlay) => (
            <>
              <ConfirmDialog
                open={dialog === 'signout'}
                onOpenChange={(o) => !o && setDialog(null)}
                title={t('team.signOutTitle', { name: member.displayName })}
                description={t('team.signOutBody')}
                confirmLabel={t('team.signOut')}
                danger
                withReason
                onConfirm={async (reason) => {
                  const r = await call((api) =>
                    api.POST('/team/members/{userId}/sign-out', {
                      params: { path: { userId: member.userId } },
                      body: { reason },
                    }),
                  );
                  setDialog(null);
                  overlay.closeAfterSave(t('team.signedOutToast', { count: r.revoked }));
                }}
              />
              <ConfirmDialog
                open={dialog === 'remove'}
                onOpenChange={(o) => !o && setDialog(null)}
                title={t('team.removeTitle', { name: member.displayName })}
                description={org ? t('team.removeBody') : t('team.removeBodyPlatform')}
                confirmLabel={t('team.remove')}
                danger
                withReason
                onConfirm={async (reason) => {
                  await call((api) =>
                    api.POST('/team/members/{userId}/remove', {
                      params: { path: { userId: member.userId } },
                      body: { reason },
                    }),
                  );
                  setDialog(null);
                  overlay.closeAfterSave(t('team.removedToast'));
                }}
              />
              <ConfirmDialog
                open={dialog === 'restore'}
                onOpenChange={(o) => !o && setDialog(null)}
                title={t('team.restoreTitle', { name: member.displayName })}
                description={t('team.restoreBody')}
                confirmLabel={t('common.restore')}
                onConfirm={async () => {
                  const r = await call((api) =>
                    api.POST('/team/members/{userId}/restore', {
                      params: { path: { userId: member.userId } },
                      body: {},
                    }),
                  );
                  setDialog(null);
                  overlay.closeAfterSave(t('team.restoredToast', { count: r.restoredGrants }));
                }}
              />
            </>
          )}
        </OverlayConsumer>
      </div>
    </RouteSheet>
  );
}
