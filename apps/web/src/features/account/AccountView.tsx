'use client';

import './account.css';
import type { paths } from '@af/sdk';
import { Avatar, Button, Card, Icon, Modal, Pill, TextInput, Title, useToast } from '@af/ui';
import {
  ArrowRight,
  DeviceMobile,
  Fingerprint,
  Key,
  LockKey,
  Password,
  ShieldCheck,
  UserCircle,
} from '@phosphor-icons/react';
import { useRouter } from 'next/navigation';
import { useState, type ReactNode } from 'react';

/** Moves the keyboard focus to the inline rename field when it appears. */
const focusOnMount = (el: HTMLInputElement | null) => el?.focus();
import { ErrorText } from '@/components/ErrorText';
import { useApi } from '@/lib/api/client';
import { useApp } from '@/lib/app-context';
import { formatDate } from './format';
import { plural } from './plural';
import { When } from './When';

export type Profile = paths['/account/profile']['get']['responses']['200']['content']['application/json'];
export type Security = paths['/account/security']['get']['responses']['200']['content']['application/json'];
type Passkey = Security['passkeys'][number];
type SessionsSummary = { active: number; devices: number };

interface Clock {
  readonly now: number;
  readonly locale: string;
  readonly timeZone: string;
}

/** "Minha conta": profile, sign-in security and a summary of sessions. */
export function AccountView({
  profile,
  security,
  sessions,
  now,
  timeZoneLabel,
}: {
  profile: Profile;
  security: Security | null;
  sessions: SessionsSummary | null;
  now: number;
  /** "Horário de Brasília (America/Sao_Paulo)", formatted on the server. */
  timeZoneLabel: string;
}) {
  const { t, locale } = useApp();
  const clock: Clock = { now, locale, timeZone: profile.timeZone };
  return (
    <div className="acct-page">
      <div className="page-split">
        <div className="stack stack--lg">
          <ProfileCard profile={profile} clock={clock} timeZoneLabel={timeZoneLabel} />
          {security && <SecurityCard security={security} clock={clock} />}
        </div>
        <div className="stack stack--lg">
          {sessions && (
            <Card
              id="sessoes"
              className="acct-anchor"
              eyebrow={t('account.sessions.cardTitle')}
              icon={<Icon icon={DeviceMobile} />}
            >
              <div className="stack">
                <p className="acct-stat">
                  <strong>
                    {plural(
                      t,
                      sessions.active,
                      'account.sessions.activeCount.one',
                      'account.sessions.activeCount.other',
                    )}
                  </strong>
                </p>
                <p className="small muted">
                  {plural(
                    t,
                    sessions.devices,
                    'account.sessions.cardBody.one',
                    'account.sessions.cardBody.other',
                  )}
                </p>
                {profile.lastSignInAt && (
                  <p className="small muted">
                    {t('account.profile.lastSignIn')} <When iso={profile.lastSignInAt} {...clock} />
                  </p>
                )}
                <div>
                  <Button
                    href="/conta/sessoes"
                    variant="ghost"
                    size="sm"
                    trailingIcon={<Icon icon={ArrowRight} />}
                  >
                    {t('account.sessions.manage')}
                  </Button>
                </div>
              </div>
            </Card>
          )}
          <Card eyebrow={t('account.about.title')} icon={<Icon icon={ShieldCheck} />}>
            <p className="small muted">{t('account.about.body')}</p>
          </Card>
        </div>
      </div>
    </div>
  );
}

function ProfileCard({
  profile,
  clock,
  timeZoneLabel,
}: {
  profile: Profile;
  clock: Clock;
  timeZoneLabel: string;
}) {
  const { t } = useApp();
  return (
    <Card
      id="perfil"
      className="acct-anchor"
      eyebrow={t('account.profile.title')}
      icon={<Icon icon={UserCircle} />}
      actions={
        <Button href="/conta/perfil" variant="ghost" size="sm">
          {t('common.edit')}
        </Button>
      }
    >
      <div className="stack stack--lg">
        <div className="acct-profile">
          <Avatar name={profile.displayName} size="lg" />
          <div>
            <Title level={2} size="sm" data-testid="account-name">
              {profile.displayName}
            </Title>
            <p className="small muted">{profile.email}</p>
          </div>
        </div>
        <dl className="acct-facts">
          <dt>{t('account.profile.language')}</dt>
          <dd>{t(`account.lang.${profile.locale}`)}</dd>
          <dt>{t('account.profile.timeZone')}</dt>
          <dd>{timeZoneLabel}</dd>
          {profile.lastSignInAt && (
            <>
              <dt>{t('account.profile.lastSignIn')}</dt>
              <dd>
                <When iso={profile.lastSignInAt} {...clock} />
              </dd>
            </>
          )}
        </dl>
      </div>
    </Card>
  );
}

function Row({
  id,
  icon,
  title,
  meta,
  actions,
  children,
}: {
  id: string;
  icon: ReactNode;
  title: ReactNode;
  meta?: ReactNode;
  actions?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <li id={id} className="acct-row acct-anchor">
      <span className="acct-row__icon" aria-hidden="true">
        {icon}
      </span>
      <div className="acct-row__body">
        <h2 className="acct-row__title">{title}</h2>
        {meta && <div className="acct-row__meta">{meta}</div>}
        {children}
      </div>
      {actions && <div className="acct-row__actions">{actions}</div>}
    </li>
  );
}

/** A confirmation dialog for a security change; shows the API's refusal (e.g. `last_factor`) inline. */
function ConfirmModal({
  open,
  title,
  description,
  confirmLabel,
  onConfirm,
  onClose,
}: {
  open: boolean;
  title: string;
  description: string;
  confirmLabel: string;
  onConfirm: () => Promise<void>;
  onClose: () => void;
}) {
  const { t } = useApp();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  return (
    <Modal
      open={open}
      onOpenChange={(o) => {
        if (!o && !busy) {
          setError(null);
          onClose();
        }
      }}
      role="alertdialog"
      size="sm"
      title={title}
      footer={
        <>
          <Button
            variant="ghost"
            disabled={busy}
            onClick={() => {
              setError(null);
              onClose();
            }}
          >
            {t('common.cancel')}
          </Button>
          <Button
            variant="danger"
            loading={busy}
            onClick={() => {
              setBusy(true);
              setError(null);
              onConfirm()
                .then(() => {
                  setBusy(false);
                  onClose();
                })
                .catch((e: unknown) => {
                  setError(e);
                  setBusy(false);
                });
            }}
          >
            {confirmLabel}
          </Button>
        </>
      }
    >
      <div className="stack">
        <p className="small">{description}</p>
        <ErrorText error={error} />
      </div>
    </Modal>
  );
}

function SecurityCard({ security, clock }: { security: Security; clock: Clock }) {
  const { t } = useApp();
  const { call } = useApi();
  const router = useRouter();
  const toast = useToast();
  const [confirm, setConfirm] = useState<{ kind: 'totp' } | { kind: 'passkey'; passkey: Passkey } | null>(
    null,
  );
  const codesLow = security.recoveryCodes.remaining <= 3;
  const factors = (security.totp ? 1 : 0) + security.passkeys.length;

  const done = () => {
    toast.success();
    router.refresh();
  };

  return (
    <Card
      id="seguranca"
      className="acct-anchor"
      eyebrow={t('account.security.title')}
      icon={<Icon icon={ShieldCheck} />}
      actions={
        security.mfaEnrolledAt ? (
          <Pill tone="ok" size="sm" dot>
            {t('account.security.mfaOn')}
          </Pill>
        ) : (
          <Pill tone="warn" size="sm" dot>
            {t('account.security.mfaOff')}
          </Pill>
        )
      }
    >
      <ul className="acct-list">
        <Row
          id="autenticador"
          icon={<Icon icon={Key} />}
          title={
            <>
              {t('account.totp.title')}
              {security.totp ? (
                <Pill tone="ok" size="sm">
                  {t('account.totp.on')}
                </Pill>
              ) : (
                <Pill tone="line" size="sm">
                  {t('account.totp.off')}
                </Pill>
              )}
            </>
          }
          meta={
            security.totp
              ? t('account.totp.since', {
                  date: formatDate(security.totp.createdAt, clock.locale, clock.timeZone),
                })
              : t('account.totp.offHint')
          }
          actions={
            <>
              <Button href="/conta/seguranca/autenticador" variant="ghost" size="sm">
                {security.totp ? t('account.totp.replace') : t('account.totp.setup')}
              </Button>
              {security.totp && (
                <Button variant="quiet" size="sm" onClick={() => setConfirm({ kind: 'totp' })}>
                  {t('account.totp.remove')}
                </Button>
              )}
            </>
          }
        />
        <Row
          id="passkeys"
          icon={<Icon icon={Fingerprint} />}
          title={
            <>
              {t('account.passkeys.title')}
              {security.passkeys.length > 0 && (
                <Pill tone="ok" size="sm">
                  {plural(
                    t,
                    security.passkeys.length,
                    'account.passkeys.count.one',
                    'account.passkeys.count.other',
                  )}
                </Pill>
              )}
            </>
          }
          meta={security.passkeys.length ? t('account.passkeys.hint') : t('account.passkeys.empty')}
          actions={
            <Button href="/conta/seguranca/passkeys/nova" variant="ghost" size="sm">
              {t('account.passkeys.add')}
            </Button>
          }
        >
          {security.passkeys.length > 0 && (
            <ul className="acct-sublist" aria-label={t('account.passkeys.title')}>
              {security.passkeys.map((p) => (
                <PasskeyItem
                  key={p.id}
                  passkey={p}
                  clock={clock}
                  onRemove={() => setConfirm({ kind: 'passkey', passkey: p })}
                  onRenamed={done}
                  call={call}
                />
              ))}
            </ul>
          )}
        </Row>
        <Row
          id="codigos"
          icon={<Icon icon={LockKey} />}
          title={
            <>
              {t('account.codes.rowTitle')}
              <Pill tone={codesLow ? 'warn' : 'ok'} size="sm">
                {plural(
                  t,
                  security.recoveryCodes.remaining,
                  'account.codes.remaining.one',
                  'account.codes.remaining.other',
                )}
              </Pill>
            </>
          }
          meta={
            <>
              {security.recoveryCodes.generatedAt
                ? t('account.codes.generatedAt', {
                    date: formatDate(security.recoveryCodes.generatedAt, clock.locale, clock.timeZone),
                  })
                : t('account.codes.never')}
              {codesLow ? ` · ${t('account.codes.low')}` : ''}
            </>
          }
          actions={
            <Button href="/conta/seguranca/codigos" variant={codesLow ? 'primary' : 'ghost'} size="sm">
              {t('account.codes.generateNew')}
            </Button>
          }
        />
        <Row
          id="senha"
          icon={<Icon icon={Password} />}
          title={t('account.password.rowTitle')}
          meta={
            security.passwordChangedAt ? (
              <>
                {t('account.password.changed')} <When iso={security.passwordChangedAt} {...clock} />
              </>
            ) : (
              t('account.password.neverChanged')
            )
          }
          actions={
            <Button href="/conta/seguranca/senha" variant="ghost" size="sm">
              {t('account.password.change')}
            </Button>
          }
        />
      </ul>

      <ConfirmModal
        open={confirm?.kind === 'totp'}
        title={t('account.totp.removeTitle')}
        description={factors <= 1 ? t('account.totp.removeLast') : t('account.totp.removeBody')}
        confirmLabel={t('account.totp.remove')}
        onClose={() => setConfirm(null)}
        onConfirm={async () => {
          await call((api) => api.POST('/account/security/totp/remove', { body: {} }));
          done();
        }}
      />
      <ConfirmModal
        open={confirm?.kind === 'passkey'}
        title={t('account.passkeys.removeTitle', {
          name: confirm?.kind === 'passkey' ? confirm.passkey.name : '',
        })}
        description={factors <= 1 ? t('account.totp.removeLast') : t('account.passkeys.removeBody')}
        confirmLabel={t('account.passkeys.remove')}
        onClose={() => setConfirm(null)}
        onConfirm={async () => {
          if (confirm?.kind !== 'passkey') return;
          const id = confirm.passkey.id;
          await call((api) =>
            api.POST('/account/security/passkeys/{passkeyId}/remove', {
              params: { path: { passkeyId: id } },
              body: {},
            }),
          );
          done();
        }}
      />
    </Card>
  );
}

function PasskeyItem({
  passkey,
  clock,
  onRemove,
  onRenamed,
  call,
}: {
  passkey: Passkey;
  clock: Clock;
  onRemove: () => void;
  onRenamed: () => void;
  call: ReturnType<typeof useApi>['call'];
}) {
  const { t } = useApp();
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(passkey.name);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const synced = passkey.backedUp || passkey.deviceType === 'multiDevice';

  if (editing) {
    return (
      <li className="acct-passkey">
        <form
          className="stack"
          onSubmit={(e) => {
            e.preventDefault();
            if (!name.trim() || name.trim() === passkey.name) {
              setEditing(false);
              return;
            }
            setBusy(true);
            setError(null);
            void call((api) =>
              api.PATCH('/account/security/passkeys/{passkeyId}', {
                params: { path: { passkeyId: passkey.id } },
                body: { name: name.trim() },
              }),
            )
              .then(() => {
                setEditing(false);
                onRenamed();
              })
              .catch(setError)
              .finally(() => setBusy(false));
          }}
        >
          <div className="acct-passkey__edit">
            <TextInput
              size="sm"
              value={name}
              onChange={(e) => setName(e.target.value)}
              maxLength={60}
              aria-label={t('account.passkeys.renameLabel')}
              ref={focusOnMount}

              onKeyDown={(e) => {
                if (e.key === 'Escape') {
                  e.preventDefault();
                  setName(passkey.name);
                  setEditing(false);
                }
              }}
            />
            <Button type="submit" size="sm" loading={busy} disabled={!name.trim()}>
              {t('common.save')}
            </Button>
            <Button
              size="sm"
              variant="quiet"
              disabled={busy}
              onClick={() => {
                setName(passkey.name);
                setEditing(false);
              }}
            >
              {t('common.cancel')}
            </Button>
          </div>
          <ErrorText error={error} />
        </form>
      </li>
    );
  }

  return (
    <li className="acct-passkey">
      <div>
        <p className="acct-passkey__name">
          {passkey.name}
          <Pill tone={synced ? 'neutral' : 'line'} size="sm">
            {synced ? t('account.passkeys.synced') : t('account.passkeys.deviceBound')}
          </Pill>
        </p>
        <p className="acct-passkey__meta">
          {t('account.passkeys.created', {
            date: formatDate(passkey.createdAt, clock.locale, clock.timeZone),
          })}{' '}
          ·{' '}
          {passkey.lastUsedAt ? (
            <>
              {t('account.passkeys.lastUsed')} <When iso={passkey.lastUsedAt} {...clock} />
            </>
          ) : (
            t('account.passkeys.neverUsed')
          )}
        </p>
      </div>
      <div className="acct-row__actions">
        <Button
          size="sm"
          variant="quiet"
          onClick={() => setEditing(true)}
          aria-label={t('account.passkeys.renameAria', { name: passkey.name })}
        >
          {t('account.passkeys.rename')}
        </Button>
        <Button
          size="sm"
          variant="quiet"
          onClick={onRemove}
          aria-label={t('account.passkeys.removeAria', { name: passkey.name })}
        >
          {t('account.passkeys.remove')}
        </Button>
      </div>
    </li>
  );
}
