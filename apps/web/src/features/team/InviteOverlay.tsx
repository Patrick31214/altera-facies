'use client';

import { CheckCircle } from '@phosphor-icons/react';
import { Button, Checkbox, Field, Icon, NumberInput, Select, Textarea, TextInput } from '@af/ui';
import { useRouter } from 'next/navigation';
import { useMemo, useState, type ReactNode } from 'react';
import { ErrorText, fieldErrors } from '@/components/ErrorText';
import { RouteSheet } from '@/components/overlay/RouteOverlay';
import { useApi } from '@/lib/api/client';
import { useApp } from '@/lib/app-context';
import { GrantEditor } from './GrantEditor';
import {
  applyRole,
  canGrant,
  roleSpecs,
  specsFromState,
  specToken,
  tokensOf,
  type EditorState,
  type GrantContext,
  type PermState,
} from './grants';
import { CopyLink, OverlayConsumer, useTeamFormat } from './parts';
import type { CatalogItem, Role, TeamScope } from './types';

interface Props {
  readonly mode: 'intercepted' | 'page';
  readonly scope: TeamScope;
  readonly catalog: CatalogItem[] | null;
  readonly roles: Role[] | null;
}

const NO_ROLE = 'none';
const FORM_ID = 'team-invite-form';

/** Invite someone to the team (organization or platform) with a role template and/or individual permissions. */
export function InviteOverlay({ mode, scope, catalog, roles }: Props) {
  const { t, session } = useApp();
  const { call } = useApi();
  const router = useRouter();
  const fmt = useTeamFormat();
  const ctx: GrantContext = useMemo(
    () => ({ session, space: scope.space, orgId: scope.orgId }),
    [session, scope.space, scope.orgId],
  );
  const org = scope.space === 'organization';
  const fixedUnit = scope.clinicId;

  const [email, setEmail] = useState('');
  const [name, setName] = useState('');
  const [title, setTitle] = useState('');
  const [message, setMessage] = useState('');
  const [units, setUnits] = useState<string[]>(
    fixedUnit ? [fixedUnit] : scope.units.length === 1 && scope.units[0] ? [scope.units[0].id] : [],
  );
  const [days, setDays] = useState<number | null>(7);
  const [roleId, setRoleId] = useState<string>(NO_ROLE);
  const [grants, setGrants] = useState<EditorState>({});
  const [roleNote, setRoleNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [created, setCreated] = useState<{ link: string; expiresAt: string; email: string } | null>(null);
  const activeRoles = (roles ?? []).filter((r) => !r.deleted);
  const role = activeRoles.find((r) => r.id === roleId) ?? null;
  const fields = fieldErrors(error);

  const pickRole = (id: string) => {
    setRoleId(id);
    const next = activeRoles.find((r) => r.id === id);
    if (!next || !catalog) {
      setRoleNote(null);
      return;
    }
    const applied = applyRole(ctx, catalog, next, units);
    setGrants(applied.state);
    setRoleNote(
      applied.skipped
        ? t('team.roleSkipped', { count: applied.skipped })
        : t('team.roleApplied', { role: next.name }),
    );
  };

  /** Unit-level permissions that followed the chosen units keep following them. */
  const changeUnits = (nextUnits: string[]) => {
    if (catalog) {
      const byKey = new Map(catalog.map((c) => [c.key, c]));
      const before = [...units].sort().join(',');
      const out: Record<string, PermState | undefined> = {};
      for (const [key, s] of Object.entries(grants)) {
        const item = byKey.get(key);
        if (s && item && s.level === 'clinic' && [...s.units].sort().join(',') === before) {
          const ok = nextUnits.filter((u) => canGrant(ctx, item, 'clinic', u));
          out[key] = ok.length ? { level: 'clinic', units: ok } : undefined;
        } else out[key] = s;
      }
      setGrants(out);
    }
    setUnits(nextUnits);
  };

  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      const specs = specsFromState(grants).map(({ permissionKey, scopeType, clinicId }) => ({
        permissionKey,
        scopeType,
        clinicId,
      }));
      // Send the role itself when the editor still contains all of it (so grants remember their role);
      // otherwise send exactly what is in the editor.
      let sendRole: string | null = null;
      let sendGrants = specs;
      if (role && catalog) {
        const fromRole = roleSpecs(role, units);
        const have = tokensOf(specs);
        const roleTokens = tokensOf(fromRole);
        const byKey = new Map(catalog.map((c) => [c.key, c]));
        const allGrantable = fromRole.every((s) => {
          const item = byKey.get(s.permissionKey);
          return !!item && canGrant(ctx, item, s.scopeType, s.clinicId);
        });
        if (allGrantable && [...roleTokens].every((tok) => have.has(tok))) {
          sendRole = role.id;
          sendGrants = specs.filter(
            (s) => !roleTokens.has(specToken(s.permissionKey, s.scopeType, s.clinicId)),
          );
        }
      } else if (role) {
        sendRole = role.id;
      }
      const r = await call((api) =>
        api.POST('/team/invitations', {
          body: {
            email: email.trim(),
            ...(name.trim() ? { displayName: name.trim() } : {}),
            ...(title.trim() ? { title: title.trim() } : {}),
            ...(message.trim() ? { message: message.trim() } : {}),
            roleId: sendRole,
            clinicIds: org ? units : [],
            grants: sendGrants,
            expiresInDays: days ?? 7,
          },
        }),
      );
      setCreated({ link: r.link, expiresAt: r.expiresAt, email: email.trim() });
      router.refresh();
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };

  const sheet = (body: ReactNode, footer: ReactNode) => (
    <RouteSheet
      mode={mode}
      parentHref={scope.base}
      size="lg"
      eyebrow={org ? t('team.title') : t('team.platformTitle')}
      title={org ? t('team.inviteTitle') : t('team.inviteTitlePlatform')}
      description={t('team.inviteDescription')}
      footer={footer}
    >
      {body}
    </RouteSheet>
  );

  if (created) {
    return sheet(
      <div className="stack stack--lg" data-testid="invite-created">
        <div className="team-success">
          <Icon icon={CheckCircle} size={28} />
          <div className="stack">
            <h3 className="team-section-title">{t('team.inviteCreatedTitle')}</h3>
            <p className="small">
              {t('team.inviteCreatedBody', { email: created.email, date: fmt.date(created.expiresAt) })}
            </p>
          </div>
        </div>
        <CopyLink label={t('team.inviteLinkLabel')} value={created.link} />
      </div>,
      <OverlayConsumer>
        {(overlay) => (
          <div className="team-footer">
            <span />
            <Button onClick={() => overlay.closeAfterSave()}>{t('team.inviteDone')}</Button>
          </div>
        )}
      </OverlayConsumer>,
    );
  }

  const valid =
    email.trim().length > 3 &&
    (!name.trim() || name.trim().length >= 2) &&
    days !== null &&
    days >= 1 &&
    days <= 30;
  const unitName = (id: string) => scope.units.find((u) => u.id === id)?.name ?? t('team.unitUnknown');

  return sheet(
    <form
      id={FORM_ID}
      className="stack stack--lg"
      onSubmit={(e) => {
        e.preventDefault();
        if (valid) void submit();
      }}
    >
      <div className="team-form-grid">
        <Field label={t('team.fieldEmail')} error={fields.email} required>
          <TextInput
            type="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            autoComplete="off"
            maxLength={320}
          />
        </Field>
        <Field label={t('team.fieldName')} error={fields.displayName} optional>
          <TextInput
            value={name}
            onChange={(e) => setName(e.target.value)}
            maxLength={120}
            autoComplete="off"
          />
        </Field>
        {org && (
          <Field label={t('team.fieldTitle')} hint={t('team.fieldTitleHint')} error={fields.title} optional>
            <TextInput value={title} onChange={(e) => setTitle(e.target.value)} maxLength={100} />
          </Field>
        )}
        <Field
          label={t('team.fieldExpires')}
          hint={t('team.fieldExpiresHint')}
          error={fields.expiresInDays}
          required
        >
          <NumberInput
            value={days}
            onValueChange={setDays}
            min={1}
            max={30}
            unit={t('team.fieldExpiresUnit')}
          />
        </Field>
      </div>

      {org && (
        <fieldset className="team-fieldset">
          <legend className="team-legend">{t('team.fieldUnits')}</legend>
          <p className="small muted">
            {fixedUnit ? t('team.unitsFixed', { unit: unitName(fixedUnit) }) : t('team.fieldUnitsHint')}
          </p>
          <div className="team-units">
            {scope.units.map((u) => (
              <Checkbox
                key={u.id}
                label={u.name}
                checked={units.includes(u.id)}
                disabled={!!fixedUnit}
                onCheckedChange={(c) => changeUnits(c ? [...units, u.id] : units.filter((x) => x !== u.id))}
              />
            ))}
          </div>
          {fields.clinicIds && <p className="af-error-text">{fields.clinicIds}</p>}
        </fieldset>
      )}

      {activeRoles.length > 0 && (
        <Field label={t('team.fieldRole')} hint={t('team.fieldRoleHint')}>
          <Select
            value={roleId}
            onValueChange={pickRole}
            options={[
              { value: NO_ROLE, label: t('team.fieldRoleNone') },
              ...activeRoles.map((r) => ({
                value: r.id,
                label: r.name,
                description: r.description ?? undefined,
              })),
            ]}
          />
        </Field>
      )}
      {roleNote && (
        <p className="small team-note" role="status">
          {roleNote}
        </p>
      )}

      {catalog ? (
        <section className="stack" aria-labelledby="invite-grants">
          <h3 id="invite-grants" className="team-section-title">
            {t('team.grantsTitle')}
          </h3>
          <GrantEditor
            scope={scope}
            catalog={catalog}
            value={grants}
            onChange={setGrants}
            preferredUnits={units}
          />
        </section>
      ) : (
        <p className="small muted">{t('team.inviteNoCatalog')}</p>
      )}

      <Field label={t('team.fieldMessage')} hint={t('team.fieldMessageHint')} error={fields.message} optional>
        <Textarea value={message} onChange={(e) => setMessage(e.target.value)} rows={3} maxLength={1000} />
      </Field>

      <ErrorText error={error && !Object.keys(fields).length ? error : null} />
    </form>,
    <OverlayConsumer>
      {(overlay) => (
        <div className="team-footer">
          <span className="small muted team-footer__msg">{t('team.inviteLaw')}</span>
          <div className="row">
            <Button variant="ghost" type="button" onClick={() => overlay.close()}>
              {t('common.cancel')}
            </Button>
            <Button type="submit" form={FORM_ID} loading={busy} disabled={!valid}>
              {t('team.inviteSubmit')}
            </Button>
          </div>
        </div>
      )}
    </OverlayConsumer>,
  );
}
