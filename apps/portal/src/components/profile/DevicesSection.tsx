'use client';

import { Button, Card, Icon, Pill, useToast } from '@af/ui';
import { DeviceMobile } from '@af/ui/icons';
import { useState } from 'react';
import { formatDayTime } from '@/lib/format';
import { errorText, usePortal } from '@/lib/portal';

interface Device {
  readonly id: string;
  readonly label: string;
  readonly method: 'code_whatsapp' | 'code_email' | 'passkey';
  readonly current: boolean;
  readonly lastSeenAt: string;
}

/** Where the portal is open: each device can be disconnected (this one with "Sair"). */
export function DevicesSection({ items, timeZone }: { items: readonly Device[]; timeZone: string }) {
  const { t, locale, call } = usePortal();
  const toast = useToast();
  const [devices, setDevices] = useState(items);
  const [busy, setBusy] = useState<string | null>(null);

  const revoke = async (id: string) => {
    setBusy(id);
    try {
      await call((api, idem) => api.POST('/portal/devices/{sessionId}/revoke', { params: { path: { sessionId: id } }, body: {}, headers: idem }));
      setDevices((d) => d.filter((x) => x.id !== id));
      toast.success(t('profile.deviceRemoved'));
    } catch (error) {
      toast.error(errorText(t, error));
    } finally {
      setBusy(null);
    }
  };

  return (
    <Card padding="md" title={t('profile.devices')} icon={<Icon icon={DeviceMobile} />}>
      <p className="muted small">{t('profile.devicesHint')}</p>
      <ul className="portal-list">
        {devices.map((d) => (
          <li key={d.id} className="portal-row">
            <span className="portal-row__text">
              <span className="portal-row__title">
                {d.label}
                {d.current && (
                  <Pill size="sm" tone="ok">
                    {t('profile.thisDevice')}
                  </Pill>
                )}
              </span>
              <span className="portal-row__meta">
                {t(`profile.signedInWith.${d.method}`)} · {t('profile.lastSeen', { date: formatDayTime(d.lastSeenAt, locale, timeZone) })}
              </span>
            </span>
            {!d.current && (
              <Button size="sm" variant="ghost" loading={busy === d.id} onClick={() => void revoke(d.id)}>
                {t('profile.removeDevice')}
              </Button>
            )}
          </li>
        ))}
      </ul>
    </Card>
  );
}
