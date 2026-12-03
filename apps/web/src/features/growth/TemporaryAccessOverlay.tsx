'use client';

import { Button, Checkbox, Field, NumberInput, Pill, SearchField, TextInput, useToast } from '@af/ui';
import { useRouter, useSearchParams } from 'next/navigation';
import { useState } from 'react';
import { RouteSheet } from '@/components/overlay/RouteOverlay';
import { useApi } from '@/lib/api/client';
import { useApp } from '@/lib/app-context';
import { ActionError, WithOverlay, fieldError, useFmt } from '../founder/shared';
import { CopyField } from '../founder/CopyField';
import { ReasonModal } from '../founder/ReasonModal';
import type { PermissionItem, TemporaryAccessList } from '../founder/types';
import { TEMP_TONE } from './AgentsView';
import './growth.css';

/**
 * "Acesso temporário por link" (screen 17): name and contact, expires in hours, only what the
 * person creating it holds and may grant at platform scope (law 6 — the server checks it again).
 */
export function TemporaryAccessOverlay({
  mode,
  catalog,
  list,
}: {
  mode: 'intercepted' | 'page';
  catalog: readonly PermissionItem[];
  list: TemporaryAccessList['items'];
}) {
  const { t, can } = useApp();
  const search = useSearchParams();
  const qs = search.toString();
  const grantable = catalog.filter((p) => p.grantableScopes.includes('platform'));
  return (
    <RouteSheet
      mode={mode}
      parentHref={`/founder/agentes${qs ? `?${qs}` : ''}`}
      size="lg"
      eyebrow={t('growth.agents.title')}
      title={t('growth.agents.temp.title')}
      description={t('growth.agents.temp.body')}
    >
      <div className="stack stack--lg">
        {can('team.member.invite', { kind: 'platform' }) && <CreateForm grantable={grantable} />}
        {list.length > 0 && <ActiveList items={list} />}
      </div>
    </RouteSheet>
  );
}

function CreateForm({ grantable }: { grantable: readonly PermissionItem[] }) {
  const { t } = useApp();
  const fmt = useFmt();
  const { call } = useApi();
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [hours, setHours] = useState<number | null>(8);
  const [keys, setKeys] = useState<string[]>([]);
  const [filter, setFilter] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [created, setCreated] = useState<{ link: string; accessExpiresAt: string } | null>(null);
  const q = filter.trim().toLowerCase();
  const shown = q
    ? grantable.filter((p) => p.label.toLowerCase().includes(q) || p.key.includes(q))
    : grantable;

  if (created) {
    return (
      <WithOverlay>
        {(overlay) => (
          <div className="stack">
            <CopyField label={t('growth.agents.temp.link')} value={created.link} />
            <p className="muted small">
              {t('growth.agents.temp.linkHint', { name, time: fmt.dateTime(created.accessExpiresAt) })}
            </p>
            <div className="growth-actions">
              <Button onClick={() => overlay.closeAfterSave()}>{t('common.close')}</Button>
            </div>
          </div>
        )}
      </WithOverlay>
    );
  }

  return (
    <form
      className="stack"
      onSubmit={(e) => {
        e.preventDefault();
        void (async () => {
          setBusy(true);
          setError(null);
          try {
            const out = await call((api) =>
              api.POST('/founder/temporary-access', {
                body: {
                  name: name.trim(),
                  email: email.trim(),
                  ...(phone.trim() ? { phone: phone.trim() } : {}),
                  hours: hours ?? 8,
                  permissions: keys,
                },
              }),
            );
            setCreated(out);
          } catch (err) {
            setError(err);
          } finally {
            setBusy(false);
          }
        })();
      }}
    >
      <div className="founder-fields">
        <Field label={t('growth.agents.temp.name')} required error={fieldError(t, error, 'name')}>
          <TextInput
            value={name}
            maxLength={120}
            onChange={(e) => setName(e.target.value)}
            autoComplete="off"
          />
        </Field>
        <Field label={t('growth.agents.temp.email')} required error={fieldError(t, error, 'email')}>
          <TextInput
            type="email"
            value={email}
            maxLength={320}
            onChange={(e) => setEmail(e.target.value)}
            autoComplete="off"
          />
        </Field>
      </div>
      <div className="founder-fields">
        <Field label={t('growth.agents.temp.phone')} optional error={fieldError(t, error, 'phone')}>
          <TextInput type="tel" value={phone} maxLength={40} onChange={(e) => setPhone(e.target.value)} />
        </Field>
        <Field label={t('growth.agents.temp.hours')} error={fieldError(t, error, 'hours')}>
          <NumberInput value={hours} min={1} max={24} onValueChange={setHours} />
        </Field>
      </div>
      <fieldset className="growth-fieldset">
        <legend className="af-eyebrow">
          {t('growth.agents.temp.permissions')} · {keys.length}
        </legend>
        <SearchField
          value={filter}
          onValueChange={setFilter}
          placeholder={t('growth.agents.temp.search')}
          aria-label={t('growth.agents.temp.search')}
        />
        <div className="growth-perms">
          {shown.map((p) => (
            <Checkbox
              key={p.key}
              checked={keys.includes(p.key)}
              onCheckedChange={(on) =>
                setKeys((cur) => (on ? [...cur, p.key] : cur.filter((k) => k !== p.key)))
              }
              label={p.label}
              description={p.key}
            />
          ))}
        </div>
        {fieldError(t, error, 'permissions') && (
          <p className="af-error-text">{fieldError(t, error, 'permissions')}</p>
        )}
      </fieldset>
      <ActionError error={error} />
      <div className="growth-actions">
        <Button
          type="submit"
          loading={busy}
          disabled={name.trim().length < 2 || !email.trim() || keys.length === 0}
        >
          {t('growth.agents.temp.create')}
        </Button>
      </div>
    </form>
  );
}

function ActiveList({ items }: { items: TemporaryAccessList['items'] }) {
  const { t, can } = useApp();
  const fmt = useFmt();
  const toast = useToast();
  const router = useRouter();
  const { call } = useApi();
  const [revoking, setRevoking] = useState<string | null>(null);
  const manage = can('team.grant.manage', { kind: 'platform' });
  return (
    <section className="stack" aria-labelledby="temp-active">
      <h3 id="temp-active" className="af-eyebrow">
        {t('growth.agents.temp.active')}
      </h3>
      <ul className="growth-history">
        {items.map((i) => (
          <li key={i.id}>
            <span className="growth-toolbar">
              <strong>{i.acceptedName ?? i.name}</strong>
              <Pill size="sm" tone={TEMP_TONE[i.status] ?? 'line'}>
                {t(`growth.agents.temp.status.${i.status}`)}
              </Pill>
              {manage && (i.status === 'active' || i.status === 'pending') && (
                <span className="growth-toolbar__end">
                  <Button size="sm" variant="ghost" onClick={() => setRevoking(i.id)}>
                    {t('growth.agents.temp.revoke')}
                  </Button>
                </span>
              )}
            </span>
            <span className="muted small">
              {t('growth.agents.tempUntil', { time: fmt.dateTime(i.accessExpiresAt) })} ·{' '}
              {t('growth.agents.temp.count', { n: i.permissions.length })}
            </span>
          </li>
        ))}
      </ul>
      <ReasonModal
        open={revoking !== null}
        onOpenChange={(o) => {
          if (!o) setRevoking(null);
        }}
        danger
        title={t('growth.agents.temp.revoke')}
        confirmLabel={t('growth.agents.temp.revoke')}
        onConfirm={async (reason) => {
          if (!revoking) return;
          await call((api) =>
            api.POST('/founder/temporary-access/{accessId}/revoke', {
              params: { path: { accessId: revoking } },
              body: { reason },
            }),
          );
          toast.success(t('common.saved'));
          router.refresh();
        }}
      />
    </section>
  );
}
