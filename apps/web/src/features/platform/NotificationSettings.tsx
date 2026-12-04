'use client';

import { Button, Card, EmptyState, Pill, TextInput, Toggle, useToast } from '@af/ui';
import { EnablePushButton } from '@af/pwa/react';
import { useEffect, useState } from 'react';
import { useApi } from '@/lib/api/client';
import { useApp } from '@/lib/app-context';

interface Pref {
  category: string;
  label: string;
  description: string;
  required: boolean;
  urgent: boolean;
  inApp: boolean;
  push: boolean;
  email: boolean;
}
interface Device {
  id: string;
  label: string;
  status: string;
  current: boolean;
  lastSuccessAt: string | null;
}

/** /conta/notificacoes: push on this device, devices ("remover este aparelho"), categories and quiet hours. */
export function NotificationSettings() {
  const { t, locale, session } = useApp();
  const { call, api } = useApi();
  const toast = useToast();
  const [prefs, setPrefs] = useState<Pref[] | null>(null);
  const [quiet, setQuiet] = useState({ enabled: false, start: '22:00', end: '07:00', timeZone: session?.user.timeZone ?? 'America/Sao_Paulo' });
  const [devices, setDevices] = useState<Device[] | null>(null);
  const [saving, setSaving] = useState(false);

  const loadDevices = () => void call((a) => a.GET('/notifications/devices')).then((r) => setDevices(r.items));
  useEffect(() => {
    void call((a) => a.GET('/notifications/preferences')).then((r) => {
      setPrefs(r.categories);
      setQuiet(r.quietHours);
    });
    loadDevices();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const save = async () => {
    setSaving(true);
    try {
      const r = await call((a) => a.PUT('/notifications/preferences', { body: { categories: (prefs ?? []).map(({ category, inApp, push, email }) => ({ category, inApp, push, email })), quietHours: quiet } }));
      setPrefs(r.categories);
      toast.success();
    } finally {
      setSaving(false);
    }
  };
  const set = (category: string, key: 'inApp' | 'push' | 'email', value: boolean) => setPrefs((ps) => (ps ?? []).map((p) => (p.category === category ? { ...p, [key]: value } : p)));
  const fmt = new Intl.DateTimeFormat(locale, { dateStyle: 'short', timeStyle: 'short', timeZone: quiet.timeZone });

  return (
    <div className="page-grid page-grid--2">
      <Card eyebrow={t('platform.settings.devices')} id="aparelhos">
        <div className="stack">
          <EnablePushButton
            api={{
              config: () => call(() => api.GET('/notifications/push/config')),
              subscribe: (sub) => call(() => api.POST('/notifications/devices', { body: sub })),
            }}
            onEnabled={loadDevices}
          />
          {devices && devices.length === 0 && <EmptyState title={t('platform.settings.devicesEmpty')} />}
          <ul className="device-list">
            {(devices ?? []).map((d) => (
              <li key={d.id} className="device-row">
                <div>
                  <strong>{d.label}</strong> {d.current && <Pill tone="ok">{t('platform.settings.thisDevice')}</Pill>}
                  <div className="small muted">
                    {d.status === 'expired' ? t('platform.settings.expired') : d.lastSuccessAt ? t('platform.settings.lastSuccess', { when: fmt.format(new Date(d.lastSuccessAt)) }) : null}
                  </div>
                </div>
                <div className="row">
                  {d.status === 'active' && (
                    <Button size="sm" variant="ghost" onClick={() => void call((a) => a.POST('/notifications/devices/{subscriptionId}/test', { params: { path: { subscriptionId: d.id } }, body: {} })).then(() => toast.info(t('platform.settings.testSent')))}>
                      {t('platform.settings.test')}
                    </Button>
                  )}
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() =>
                      void call((a) => a.POST('/notifications/devices/{subscriptionId}/remove', { params: { path: { subscriptionId: d.id } }, body: {} })).then(() => {
                        toast.success(t('platform.settings.removed'));
                        loadDevices();
                      })
                    }
                  >
                    {t('platform.settings.remove')}
                  </Button>
                </div>
              </li>
            ))}
          </ul>
        </div>
      </Card>

      <Card eyebrow={t('platform.settings.quiet')} id="silencio">
        <div className="stack">
          <label className="row">
            <Toggle checked={quiet.enabled} onCheckedChange={(v) => setQuiet((q) => ({ ...q, enabled: v }))} aria-label={t('platform.settings.quietEnabled')} />
            <span>{t('platform.settings.quietEnabled')}</span>
          </label>
          <div className="row">
            <TextInput type="time" aria-label={t('platform.settings.quietFrom')} value={quiet.start} onChange={(e) => setQuiet((q) => ({ ...q, start: e.target.value }))} />
            <TextInput type="time" aria-label={t('platform.settings.quietTo')} value={quiet.end} onChange={(e) => setQuiet((q) => ({ ...q, end: e.target.value }))} />
          </div>
        </div>
      </Card>

      <Card eyebrow={t('platform.settings.categories')} id="categorias" className="span-2">
        <table className="pref-table">
          <thead>
            <tr>
              <th scope="col" />
              <th scope="col">{t('platform.settings.inApp')}</th>
              <th scope="col">{t('platform.settings.push')}</th>
              <th scope="col">{t('platform.settings.email')}</th>
            </tr>
          </thead>
          <tbody>
            {(prefs ?? []).map((p) => (
              <tr key={p.category}>
                <th scope="row">
                  <span>{p.label}</span> {p.urgent && <Pill tone="err">{t('platform.settings.urgent')}</Pill>}
                  <div className="small muted">{p.description}</div>
                </th>
                <td>
                  <Toggle checked={p.inApp} disabled={p.required} onCheckedChange={(v) => set(p.category, 'inApp', v)} aria-label={`${p.label} · ${t('platform.settings.inApp')}`} />
                </td>
                <td>
                  <Toggle checked={p.push} onCheckedChange={(v) => set(p.category, 'push', v)} aria-label={`${p.label} · ${t('platform.settings.push')}`} />
                </td>
                <td>
                  <Toggle checked={p.email} onCheckedChange={(v) => set(p.category, 'email', v)} aria-label={`${p.label} · ${t('platform.settings.email')}`} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        <div className="row row--end">
          <Button loading={saving} onClick={() => void save()}>
            {t('platform.settings.save')}
          </Button>
        </div>
      </Card>
    </div>
  );
}
