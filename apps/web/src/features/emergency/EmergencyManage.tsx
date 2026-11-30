'use client';

import { Button, Card, Checkbox, EmptyState, Field, NumberInput, Pill, PillTabs, useToast } from '@af/ui';
import { ArrowDown, ArrowUp, Plus, ShieldCheck, Trash } from '@phosphor-icons/react';
import type { paths } from '@af/sdk';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useCallback, useEffect, useState } from 'react';
import { useApi } from '@/lib/api/client';
import { useApp } from '@/lib/app-context';
import type { MessageKey } from '@/i18n';
import './emergency.css';

type Protocols = paths['/emergency/protocols']['get']['responses']['200']['content']['application/json'];
type Templates = paths['/emergency/templates']['get']['responses']['200']['content']['application/json'];
type Contacts = paths['/emergency/contacts']['get']['responses']['200']['content']['application/json'];
type Settings = paths['/emergency/settings']['get']['responses']['200']['content']['application/json'];
type Incidents = paths['/emergency/incidents']['get']['responses']['200']['content']['application/json'];

export const MANAGE_TABS = ['protocolos', 'contatos', 'escala', 'intercorrencias'] as const;
export type ManageTab = (typeof MANAGE_TABS)[number];

export interface ManageCaps {
  readonly protocolRead: boolean;
  readonly protocolManage: boolean;
  readonly contactManage: boolean;
  readonly settingsManage: boolean;
  readonly incidentRead: boolean;
}

/** Emergency Assist management: protocols (install, versions, approval), referral contacts, the rota, history. */
export function EmergencyManage({ tab, caps }: { tab: ManageTab; caps: ManageCaps }) {
  const { t } = useApp();
  const router = useRouter();
  const params = useSearchParams();
  const tabs = [
    caps.protocolRead && { value: 'protocolos', label: t('emergency.manage.protocols') },
    caps.contactManage && { value: 'contatos', label: t('emergency.manage.contacts') },
    caps.settingsManage && { value: 'escala', label: t('emergency.manage.rota') },
    caps.incidentRead && { value: 'intercorrencias', label: t('emergency.manage.incidents') },
  ].filter((x): x is { value: ManageTab; label: string } => !!x);
  const current = tabs.some((x) => x.value === tab) ? tab : (tabs[0]?.value ?? 'protocolos');
  if (tabs.length === 0) return <EmptyState size="roomy" title={t('emergency.manage.denied')} />;
  return (
    <div className="em-manage">
      <PillTabs
        items={tabs}
        value={current}
        onValueChange={(v) => {
          const next = new URLSearchParams(params.toString());
          next.set('tab', v);
          router.replace(`/emergencia/gestao?${next.toString()}`, { scroll: false });
        }}
        aria-label={t('emergency.manage.title')}
      />
      {current === 'protocolos' && <ProtocolsTab canManage={caps.protocolManage} />}
      {current === 'contatos' && <ContactsTab />}
      {current === 'escala' && <RotaTab />}
      {current === 'intercorrencias' && <IncidentsTab />}
    </div>
  );
}

function ProtocolsTab({ canManage }: { canManage: boolean }) {
  const { t, locale } = useApp();
  const { call } = useApi();
  const toast = useToast();
  const params = useSearchParams();
  const archived = params.get('arquivados') === '1';
  const [list, setList] = useState<Protocols['items'] | null>(null);
  const [templates, setTemplates] = useState<Templates['items'] | null>(null);
  const [busy, setBusy] = useState(false);
  const fetchAll = useCallback(
    () => Promise.all([call((api) => api.GET('/emergency/protocols', { params: { query: archived ? { archived: 'true' } : {} } })), call((api) => api.GET('/emergency/templates'))]),
    [call, archived],
  );
  const load = useCallback(
    () =>
      fetchAll().then(([p, tp]) => {
        setList(p.items);
        setTemplates(tp.items);
      }),
    [fetchAll],
  );
  useEffect(() => {
    let alive = true;
    fetchAll().then(
      ([p, tp]) => {
        if (!alive) return;
        setList(p.items);
        setTemplates(tp.items);
      },
      () => alive && setList([]),
    );
    return () => {
      alive = false;
    };
  }, [fetchAll]);
  const missing = (templates ?? []).filter((x) => !x.installedProtocolId);
  const install = async () => {
    setBusy(true);
    try {
      const r = await call((api) => api.POST('/emergency/templates/install', { body: { templateKeys: missing.map((m) => m.key), locale } }));
      toast.success(t('emergency.manage.installed', { n: r.installed.length }));
      await load();
    } catch {
      toast.error(t('common.errorGeneric'));
    } finally {
      setBusy(false);
    }
  };
  const fmt = new Intl.DateTimeFormat(locale, { dateStyle: 'short' });
  return (
    <Card
      eyebrow={t('emergency.manage.protocols')}
      icon={<ShieldCheck aria-hidden />}
      actions={
        <div className="em-row__actions">
          <Button size="sm" variant="quiet" href={archived ? '/emergencia/gestao?tab=protocolos' : '/emergencia/gestao?tab=protocolos&arquivados=1'}>
            {archived ? t('emergency.manage.showActive') : t('emergency.manage.showArchived')}
          </Button>
          {canManage && !archived && (
            <Button size="sm" variant="ghost" href="/emergencia/protocolos/novo" leadingIcon={<Plus aria-hidden />}>
              {t('emergency.manage.newProtocol')}
            </Button>
          )}
        </div>
      }
    >
      {canManage && !archived && missing.length > 0 && (
        <div className="em-row">
          <div className="em-row__main">
            <strong>{t('emergency.manage.packTitle')}</strong>
            <span className="em-row__meta">{t('emergency.manage.packHint', { list: missing.map((m) => m.title).join(' · ') })}</span>
          </div>
          <Button size="sm" variant="nacre" loading={busy} onClick={() => void install()}>
            {t('emergency.manage.install', { n: missing.length })}
          </Button>
        </div>
      )}
      {list && list.length === 0 && <EmptyState title={archived ? t('emergency.manage.noArchived') : t('emergency.manage.noProtocols')} />}
      <ul className="em-rows">
        {(list ?? []).map((p) => (
          <li key={p.id} className="em-row">
            <Link href={`/emergencia/protocolos/${p.id}`} className="em-row__main" scroll={false}>
              <strong>{p.title}</strong>
              <span className="em-row__meta">
                {p.approved
                  ? t('emergency.manage.approvedVersion', { n: p.approved.number, by: p.approved.approvedByName ?? '—', date: p.approved.approvedAt ? fmt.format(new Date(p.approved.approvedAt)) : '' })
                  : t('emergency.manage.neverApproved')}
              </span>
            </Link>
            {p.needsApproval ? (
              <Pill tone="warn" size="sm">
                {t('emergency.manage.awaiting', { n: p.latest.number })}
              </Pill>
            ) : (
              <Pill tone="ok" size="sm">
                {t('emergency.manage.inUse')}
              </Pill>
            )}
          </li>
        ))}
      </ul>
    </Card>
  );
}

function ContactsTab() {
  const { t } = useApp();
  const { call } = useApi();
  const [data, setData] = useState<Contacts | null>(null);
  useEffect(() => {
    void call((api) => api.GET('/emergency/contacts')).then(setData, () => setData({ items: [], suggestions: [] }));
  }, [call]);
  return (
    <Card
      eyebrow={t('emergency.manage.contacts')}
      actions={
        <Button size="sm" variant="ghost" href="/emergencia/contatos/novo" leadingIcon={<Plus aria-hidden />}>
          {t('emergency.manage.newContact')}
        </Button>
      }
    >
      {data && data.items.length === 0 && <EmptyState title={t('emergency.noContacts')} />}
      <ul className="em-rows">
        {(data?.items ?? []).map((c) => (
          <li key={c.id} className="em-row">
            <Link href={`/emergencia/contatos/${c.id}`} className="em-row__main" scroll={false}>
              <strong>{c.name}</strong>
              <span className="em-row__meta">
                {c.role} · {c.phone}
              </span>
            </Link>
            {c.isPrimary && (
              <Pill tone="ink" size="sm">
                {t('emergency.manage.primary')}
              </Pill>
            )}
          </li>
        ))}
      </ul>
      {data && data.suggestions.length > 0 && (
        <div className="em-row">
          <div className="em-row__main">
            <strong>{t('emergency.manage.suggestions')}</strong>
            <span className="em-row__meta">{data.suggestions.map((s) => `${s.name} ${s.phone}`).join(' · ')}</span>
          </div>
          <div className="em-row__actions">
            {data.suggestions.map((s) => (
              <Button key={s.phone} size="sm" variant="ghost" href={`/emergencia/contatos/novo?nome=${encodeURIComponent(s.name)}&telefone=${encodeURIComponent(s.phone)}&funcao=${encodeURIComponent(s.role)}&tipo=emergency_service`}>
                {t('emergency.manage.addSuggestion', { name: s.name })}
              </Button>
            ))}
          </div>
        </div>
      )}
    </Card>
  );
}

function RotaTab() {
  const { t } = useApp();
  const { call } = useApi();
  const toast = useToast();
  const [s, setS] = useState<Settings | null>(null);
  const [rota, setRota] = useState<string[]>([]);
  const [minutes, setMinutes] = useState<number | null>(3);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    void call((api) => api.GET('/emergency/settings')).then((r) => {
      setS(r);
      setRota(r.responders.map((x) => x.userId));
      setMinutes(r.escalationMinutes);
    });
  }, [call]);
  if (!s) return null;
  const name = (id: string) => s.candidates.find((c) => c.userId === id)?.displayName ?? s.responders.find((r) => r.userId === id)?.displayName ?? '—';
  const move = (i: number, d: -1 | 1) => setRota((r) => {
    const n = [...r];
    const j = i + d;
    if (j < 0 || j >= n.length) return r;
    [n[i], n[j]] = [n[j]!, n[i]!];
    return n;
  });
  const save = async () => {
    setBusy(true);
    try {
      const r = await call((api) => api.PUT('/emergency/settings', { body: { responderUserIds: rota, escalationMinutes: minutes ?? 3 } }));
      setS(r);
      toast.success(t('common.saved'));
    } catch {
      toast.error(t('common.errorGeneric'));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Card eyebrow={t('emergency.manage.rota')} footer={<Button loading={busy} onClick={() => void save()}>{t('common.save')}</Button>}>
      <p className="em-muted">{t('emergency.manage.rotaHint')}</p>
      <ol className="em-rota">
        {rota.map((id, i) => (
          <li key={id}>
            <span>
              {i + 1}. {name(id)}
            </span>
            <span className="em-row__actions">
              <Button size="sm" variant="quiet" aria-label={t('emergency.manage.up')} onClick={() => move(i, -1)} disabled={i === 0}>
                <ArrowUp aria-hidden />
              </Button>
              <Button size="sm" variant="quiet" aria-label={t('emergency.manage.down')} onClick={() => move(i, 1)} disabled={i === rota.length - 1}>
                <ArrowDown aria-hidden />
              </Button>
              <Button size="sm" variant="quiet" aria-label={t('emergency.manage.remove')} onClick={() => setRota((r) => r.filter((x) => x !== id))}>
                <Trash aria-hidden />
              </Button>
            </span>
          </li>
        ))}
      </ol>
      <fieldset className="em-dose">
        <legend>{t('emergency.manage.candidates')}</legend>
        {s.candidates.map((c) => (
          <Checkbox key={c.userId} checked={rota.includes(c.userId)} onCheckedChange={(on) => setRota((r) => (on ? [...r, c.userId] : r.filter((x) => x !== c.userId)))} label={c.displayName} />
        ))}
      </fieldset>
      <Field label={t('emergency.manage.minutes')} hint={t('emergency.manage.minutesHint')}>
        <NumberInput value={minutes} onValueChange={setMinutes} min={1} max={60} decimals={0} unit="min" />
      </Field>
    </Card>
  );
}

function IncidentsTab() {
  const { t, locale } = useApp();
  const { call } = useApi();
  const [data, setData] = useState<Incidents['items'] | null>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  const fetchPage = useCallback((after?: string) => call((api) => api.GET('/emergency/incidents', { params: { query: { limit: 30, ...(after ? { cursor: after } : {}) } } })), [call]);
  const load = (after: string) =>
    fetchPage(after).then((r) => {
      setData((prev) => [...(prev ?? []), ...r.items]);
      setCursor(r.nextCursor);
    });
  useEffect(() => {
    let alive = true;
    fetchPage().then(
      (r) => {
        if (!alive) return;
        setData(r.items);
        setCursor(r.nextCursor);
      },
      () => alive && setData([]),
    );
    return () => {
      alive = false;
    };
  }, [fetchPage]);
  const fmt = new Intl.DateTimeFormat(locale, { dateStyle: 'short', timeStyle: 'short' });
  return (
    <Card eyebrow={t('emergency.manage.incidents')}>
      {data && data.length === 0 && <EmptyState title={t('emergency.manage.noIncidents')} />}
      <ul className="em-rows">
        {(data ?? []).map((i) => (
          <li key={i.id} className="em-row">
            <Link href={`/emergencia/intercorrencias/${i.id}`} className="em-row__main">
              <strong>{i.protocolTitle}</strong>
              <span className="em-row__meta">
                {fmt.format(new Date(i.startedAt))} · {i.startedByName ?? '—'} · {t('emergency.manage.events', { n: i.eventCount })}
              </span>
            </Link>
            <Pill tone={i.status === 'open' ? 'err' : 'line'} size="sm">
              {i.status === 'open' ? t('emergency.manage.open') : i.outcome ? t(`emergency.outcome.${i.outcome}` as MessageKey) : t('emergency.manage.closed')}
            </Pill>
          </li>
        ))}
      </ul>
      {cursor && (
        <Button variant="ghost" onClick={() => void load(cursor)}>
          {t('emergency.manage.more')}
        </Button>
      )}
    </Card>
  );
}
