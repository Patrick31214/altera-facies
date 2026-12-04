'use client';

import { Button, Card, Icon, useToast } from '@af/ui';
import { Fingerprint } from '@af/ui/icons';
import { useEffect, useState } from 'react';
import { deviceName } from '@/lib/device';
import { formatDate, formatDayTime } from '@/lib/format';
import { isPasskeyCancel, passkeyAttestation, passkeysSupported } from '@/lib/passkey';
import { errorText, usePortal } from '@/lib/portal';

interface Passkey {
  readonly id: string;
  readonly name: string;
  readonly createdAt: string;
  readonly lastUsedAt: string | null;
}

/** Passkeys of the account: sign in with Face ID, fingerprint or screen lock, with no code. */
export function PasskeysSection({ items, timeZone }: { items: readonly Passkey[]; timeZone: string }) {
  const { t, locale, call } = usePortal();
  const toast = useToast();
  const [keys, setKeys] = useState(items);
  const [supported, setSupported] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);

  useEffect(() => {
    void passkeysSupported().then(setSupported);
  }, []);

  const add = async () => {
    setBusy('add');
    try {
      const { options } = await call((api) => api.POST('/portal/passkeys/options', { body: {} }));
      const response = await passkeyAttestation(options);
      const name = t('profile.passkeyName', { device: deviceName(navigator.userAgent) ?? t('profile.thisDevice') });
      const created = await call((api, idem) => api.POST('/portal/passkeys', { body: { response, name }, headers: idem }));
      setKeys((k) => [...k, created]);
      toast.success(t('profile.passkeyAdded'));
    } catch (error) {
      if (!isPasskeyCancel(error)) toast.error(error instanceof Error && error.name !== 'ApiError' ? t('auth.passkeyFailed') : errorText(t, error));
    } finally {
      setBusy(null);
    }
  };

  const remove = async (id: string) => {
    setBusy(id);
    try {
      await call((api, idem) => api.POST('/portal/passkeys/{passkeyId}/remove', { params: { path: { passkeyId: id } }, body: {}, headers: idem }));
      setKeys((k) => k.filter((x) => x.id !== id));
      toast.success(t('profile.passkeyRemoved'));
    } catch (error) {
      toast.error(errorText(t, error));
    } finally {
      setBusy(null);
    }
  };

  return (
    <Card padding="md" title={t('profile.passkeys')} icon={<Icon icon={Fingerprint} />}>
      <p className="muted small">{t('profile.passkeysHint')}</p>
      {keys.length === 0 ? (
        <p className="muted">{t('profile.noPasskeys')}</p>
      ) : (
        <ul className="portal-list">
          {keys.map((k) => (
            <li key={k.id} className="portal-row">
              <span className="portal-row__text">
                <span className="portal-row__title">{k.name}</span>
                <span className="portal-row__meta">
                  {t('profile.passkeyCreated', { date: formatDate(k.createdAt, locale, timeZone) })}
                  {k.lastUsedAt ? ` · ${t('profile.passkeyUsed', { date: formatDayTime(k.lastUsedAt, locale, timeZone) })}` : ''}
                </span>
              </span>
              <Button size="sm" variant="ghost" loading={busy === k.id} onClick={() => void remove(k.id)}>
                {t('profile.removePasskey')}
              </Button>
            </li>
          ))}
        </ul>
      )}
      {supported ? (
        <Button variant="ghost" leadingIcon={<Icon icon={Fingerprint} />} loading={busy === 'add'} onClick={() => void add()}>
          {t('profile.addPasskey')}
        </Button>
      ) : (
        <p className="muted small">{t('auth.passkeyUnsupported')}</p>
      )}
    </Card>
  );
}
