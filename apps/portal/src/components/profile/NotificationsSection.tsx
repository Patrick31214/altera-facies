'use client';

import { EnablePushButton, type PushApi } from '@af/pwa/react';
import { Button, Card, Field, Icon, Pill, TextInput, ToggleRow, useToast } from '@af/ui';
import { Bell, Clock } from '@af/ui/icons';
import { useMemo, useState } from 'react';
import { validTime } from '@/lib/device';
import { errorText, usePortal } from '@/lib/portal';

interface PushDevice {
  readonly id: string;
  readonly label: string;
  readonly current: boolean;
  readonly status: 'active' | 'expired' | 'removed';
}

interface Prefs {
  readonly categories: readonly { key: string; label: string; description: string; push: boolean; required: boolean }[];
  readonly quietHours: { enabled: boolean; start: string; end: string };
}

/**
 * Push notifications for patients (law 20): turn them on for this phone (with the install guide
 * on iPhone), the devices that receive them, which kinds of notice to receive, and quiet hours.
 * Lock-screen previews show only the kind of notice, never health content.
 */
export function NotificationsSection({ devices, prefs }: { devices: readonly PushDevice[]; prefs: Prefs | null }) {
  const { t, call } = usePortal();
  const toast = useToast();
  const [list, setList] = useState(devices);
  const [current, setCurrent] = useState(prefs);
  const [quiet, setQuiet] = useState(prefs?.quietHours ?? { enabled: false, start: '22:00', end: '07:00' });
  const [busy, setBusy] = useState<string | null>(null);

  const pushApi = useMemo<PushApi>(
    () => ({
      config: () => call((api) => api.GET('/portal/push/config')),
      subscribe: (sub) => call((api, idem) => api.POST('/portal/push/devices', { body: { endpoint: sub.endpoint, keys: sub.keys, app: 'portal' }, headers: idem })),
    }),
    [call],
  );

  const refreshDevices = async () => {
    try {
      setList((await call((api) => api.GET('/portal/push/devices'))).items);
    } catch {
      /* the list stays as it was */
    }
  };

  const removeDevice = async (id: string) => {
    setBusy(id);
    try {
      await call((api, idem) => api.POST('/portal/push/devices/{subscriptionId}/remove', { params: { path: { subscriptionId: id } }, body: {}, headers: idem }));
      setList((l) => l.filter((d) => d.id !== id));
      toast.success(t('profile.pushRemoved'));
    } catch (error) {
      toast.error(errorText(t, error));
    } finally {
      setBusy(null);
    }
  };

  const save = async (body: { categories?: Record<string, boolean>; quietHours?: Prefs['quietHours'] }, key: string) => {
    setBusy(key);
    try {
      const next = await call((api, idem) => api.PUT('/portal/notifications/preferences', { body, headers: idem }));
      setCurrent(next);
      setQuiet(next.quietHours);
      toast.success();
    } catch (error) {
      toast.error(errorText(t, error));
    } finally {
      setBusy(null);
    }
  };

  const quietValid = validTime(quiet.start) !== null && validTime(quiet.end) !== null;
  const quietChanged = !!current && (quiet.enabled !== current.quietHours.enabled || quiet.start !== current.quietHours.start || quiet.end !== current.quietHours.end);

  return (
    <Card padding="md" title={t('profile.notifications')} icon={<Icon icon={Bell} />}>
      <p className="muted small">{t('profile.notificationsHint')}</p>
      <EnablePushButton api={pushApi} app="portal" onEnabled={() => void refreshDevices()} />

      {list.length > 0 && (
        <div className="stack">
          <h3 className="portal-eyebrow">{t('profile.pushDevices')}</h3>
          <ul className="portal-list">
            {list.map((d) => (
              <li key={d.id} className="portal-row">
                <span className="portal-row__title">
                  {d.label}
                  {d.current && (
                    <Pill size="sm" tone="ok">
                      {t('profile.thisDevice')}
                    </Pill>
                  )}
                  {d.status === 'expired' && (
                    <Pill size="sm" tone="warn">
                      {t('profile.pushExpired')}
                    </Pill>
                  )}
                </span>
                <Button size="sm" variant="ghost" loading={busy === d.id} onClick={() => void removeDevice(d.id)}>
                  {t('profile.removePushDevice')}
                </Button>
              </li>
            ))}
          </ul>
        </div>
      )}

      {current && (
        <>
          <div className="stack">
            {current.categories.map((c) => (
              <ToggleRow key={c.key} label={c.label} description={c.description} checked={c.push} disabled={busy === c.key} onCheckedChange={(on) => void save({ categories: { [c.key]: on } }, c.key)} />
            ))}
          </div>
          <div className="stack">
            <ToggleRow label={t('profile.quietHours')} description={t('profile.quietHoursHint')} checked={quiet.enabled} onCheckedChange={(enabled) => setQuiet((q) => ({ ...q, enabled }))} />
            {quiet.enabled && (
              <div className="quiet-hours">
                <Field label={t('profile.quietFrom')}>
                  <TextInput type="time" leadingIcon={<Icon icon={Clock} />} value={quiet.start} onChange={(e) => setQuiet((q) => ({ ...q, start: e.target.value }))} />
                </Field>
                <Field label={t('profile.quietTo')}>
                  <TextInput type="time" leadingIcon={<Icon icon={Clock} />} value={quiet.end} onChange={(e) => setQuiet((q) => ({ ...q, end: e.target.value }))} />
                </Field>
              </div>
            )}
            {quietChanged && (
              <Button loading={busy === 'quiet'} disabled={!quietValid} onClick={() => void save({ quietHours: quiet }, 'quiet')}>
                {t('common.save')}
              </Button>
            )}
          </div>
        </>
      )}
    </Card>
  );
}
