'use client';

import './account.css';
import type { paths } from '@af/sdk';
import { Button, Card, DataTable, Icon, Modal, Pill, useToast, type DataTableColumn } from '@af/ui';
import { DesktopTower, DeviceMobile, Devices } from '@phosphor-icons/react';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { ErrorText } from '@/components/ErrorText';
import { useApi } from '@/lib/api/client';
import { useApp } from '@/lib/app-context';
import { formatDate } from './format';
import { plural } from './plural';
import { When } from './When';

type Data = paths['/account/sessions']['get']['responses']['200']['content']['application/json'];
type SessionRow = Data['sessions'][number];
type DeviceRow = Data['devices'][number];

type Pending = { kind: 'session'; row: SessionRow } | { kind: 'others' } | { kind: 'device'; row: DeviceRow } | null;

/** Sessions and devices (/conta/sessoes): end a session, all the others, or forget a device. */
export function SessionsView({ data, now, timeZone }: { data: Data; now: number; timeZone: string }) {
  const { t, locale } = useApp();
  const { call } = useApi();
  const router = useRouter();
  const toast = useToast();
  const [pending, setPending] = useState<Pending>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const clock = { now, locale, timeZone };
  const others = data.sessions.filter((s) => !s.current).length;

  const signedOut = () => {
    router.replace('/entrar');
    router.refresh();
  };

  const run = async () => {
    if (!pending) return;
    setBusy(true);
    setError(null);
    try {
      if (pending.kind === 'session') {
        const id = pending.row.id;
        await call((api) => api.POST('/account/sessions/{sessionId}/revoke', { params: { path: { sessionId: id } }, body: {} }));
        if (pending.row.current) return signedOut();
        toast.success(t('account.sessions.ended'));
      } else if (pending.kind === 'others') {
        const r = await call((api) => api.POST('/account/sessions/revoke-others', { body: {} }));
        toast.success(plural(t, r.revoked, 'account.sessions.endedOthers.one', 'account.sessions.endedOthers.other'));
      } else {
        const id = pending.row.id;
        await call((api) => api.POST('/account/devices/{deviceId}/forget', { params: { path: { deviceId: id } }, body: {} }));
        if (pending.row.current) return signedOut();
        toast.success(t('account.devices.forgotten'));
      }
      setPending(null);
      setBusy(false);
      router.refresh();
    } catch (e) {
      setError(e);
      setBusy(false);
    }
  };

  const deviceLabel = (name: string | null, kind: 'web' | 'mobile' | null) => name ?? (kind === 'mobile' ? t('account.sessions.unknownApp') : t('account.sessions.unknownBrowser'));

  const columns: DataTableColumn<SessionRow>[] = [
    {
      key: 'device',
      header: t('account.sessions.colDevice'),
      cell: (s) => (
        <div className="acct-device">
          <span className="acct-device__name">
            <Icon icon={s.kind === 'mobile' ? DeviceMobile : DesktopTower} />
            {deviceLabel(s.deviceName, s.kind)}
            {s.current && (
              <Pill tone="ok" size="sm" dot>
                {t('account.sessions.thisSession')}
              </Pill>
            )}
          </span>
          <span className="acct-device__meta">
            {s.kind === 'mobile' ? t('account.sessions.kindMobile') : t('account.sessions.kindWeb')}
            {s.mfaMethod ? ` · ${t(methodKey(s.mfaMethod))}` : ''}
          </span>
        </div>
      ),
    },
    { key: 'ip', header: t('account.sessions.colIp'), cell: (s) => s.ip ?? '—', hideOnMobile: true },
    { key: 'created', header: t('account.sessions.colStarted'), cell: (s) => <When iso={s.createdAt} {...clock} />, hideOnMobile: true },
    { key: 'seen', header: t('account.sessions.colLastSeen'), cell: (s) => <When iso={s.lastSeenAt} {...clock} /> },
    {
      key: 'actions',
      header: <span className="visually-hidden">{t('account.sessions.colActions')}</span>,
      align: 'end',
      cell: (s) => (
        <Button
          size="sm"
          variant={s.current ? 'quiet' : 'ghost'}
          onClick={() => {
            setError(null);
            setPending({ kind: 'session', row: s });
          }}
          aria-label={t('account.sessions.endAria', { device: deviceLabel(s.deviceName, s.kind) })}
        >
          {s.current ? t('account.sessions.signOutHere') : t('account.sessions.end')}
        </Button>
      ),
    },
  ];

  const dialog = (() => {
    if (!pending) return null;
    if (pending.kind === 'session')
      return pending.row.current
        ? { title: t('account.sessions.endCurrentTitle'), body: t('account.sessions.endCurrentBody'), confirm: t('account.sessions.signOutHere') }
        : { title: t('account.sessions.endTitle'), body: t('account.sessions.endBody', { device: deviceLabel(pending.row.deviceName, pending.row.kind) }), confirm: t('account.sessions.end') };
    if (pending.kind === 'others') return { title: t('account.sessions.endOthersTitle'), body: plural(t, others, 'account.sessions.endOthersBody.one', 'account.sessions.endOthersBody.other'), confirm: t('account.sessions.endOthers') };
    return {
      title: t('account.devices.forgetTitle', { device: deviceLabel(pending.row.name, null) }),
      body: pending.row.current ? t('account.devices.forgetCurrentBody') : plural(t, pending.row.activeSessions, 'account.devices.forgetBody.one', 'account.devices.forgetBody.other'),
      confirm: t('account.devices.forget'),
    };
  })();

  return (
    <div className="stack stack--lg acct-page">
      <Card
        id="sessoes"
        className="acct-anchor"
        eyebrow={t('account.sessions.tableTitle')}
        icon={<Icon icon={DesktopTower} />}
        count={data.sessions.length}
        actions={
          others > 0 ? (
            <Button size="sm" variant="ghost" onClick={() => setPending({ kind: 'others' })}>
              {t('account.sessions.endOthers')}
            </Button>
          ) : undefined
        }
      >
        <DataTable<SessionRow>
          caption={t('account.sessions.tableTitle')}
          columns={columns}
          rows={data.sessions}
          rowKey={(s) => s.id}
          activeRowKey={data.sessions.find((s) => s.current)?.id}
          empty={<p className="small muted">{t('account.sessions.none')}</p>}
        />
      </Card>

      <Card id="dispositivos" className="acct-anchor" eyebrow={t('account.devices.title')} icon={<Icon icon={Devices} />} count={data.devices.length}>
        {data.devices.length === 0 ? (
          <p className="small muted">{t('account.devices.none')}</p>
        ) : (
          <ul className="acct-list">
            {data.devices.map((d) => (
              <li key={d.id} className="acct-row">
                <span className="acct-row__icon" aria-hidden="true">
                  <Icon icon={d.platform === 'web' ? DesktopTower : DeviceMobile} />
                </span>
                <div className="acct-row__body">
                  <h2 className="acct-row__title">
                    {deviceLabel(d.name, d.platform === 'web' ? 'web' : 'mobile')}
                    {d.current && (
                      <Pill tone="ok" size="sm" dot>
                        {t('account.devices.this')}
                      </Pill>
                    )}
                  </h2>
                  <p className="acct-row__meta">
                    {t('account.devices.firstSeen', { date: formatDate(d.firstSeenAt, locale, timeZone) })} · {t('account.devices.lastSeen')} <When iso={d.lastSeenAt} {...clock} /> ·{' '}
                    {plural(t, d.activeSessions, 'account.devices.activeSessions.one', 'account.devices.activeSessions.other')}
                  </p>
                </div>
                <div className="acct-row__actions">
                  <Button
                    size="sm"
                    variant="quiet"
                    onClick={() => {
                      setError(null);
                      setPending({ kind: 'device', row: d });
                    }}
                    aria-label={t('account.devices.forgetAria', { device: deviceLabel(d.name, null) })}
                  >
                    {t('account.devices.forget')}
                  </Button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </Card>

      <Modal
        open={dialog !== null}
        onOpenChange={(o) => {
          if (!o && !busy) setPending(null);
        }}
        role="alertdialog"
        size="sm"
        title={dialog?.title ?? ''}
        description={dialog?.body}
        footer={
          <>
            <Button variant="ghost" onClick={() => setPending(null)} disabled={busy}>
              {t('common.cancel')}
            </Button>
            <Button variant="danger" loading={busy} onClick={() => void run()}>
              {dialog?.confirm}
            </Button>
          </>
        }
      >
        <ErrorText error={error} />
      </Modal>
    </div>
  );
}

function methodKey(method: string) {
  if (method === 'webauthn') return 'account.sessions.viaPasskey' as const;
  if (method === 'recovery_code') return 'account.sessions.viaRecovery' as const;
  return 'account.sessions.viaTotp' as const;
}
