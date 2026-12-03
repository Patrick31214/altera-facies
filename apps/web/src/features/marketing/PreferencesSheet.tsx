'use client';

import { ApiError } from '@af/sdk';
import { Button, Checkbox, Eyebrow, Field, Pill, Select, Skeleton, Textarea, useToast } from '@af/ui';
import { useCallback, useEffect, useState } from 'react';
import { RouteSheet } from '@/components/overlay/RouteOverlay';
import type { MessageKey } from '@/i18n';
import { useApi } from '@/lib/api/client';
import { useApp } from '@/lib/app-context';
import { errorText, fieldText, P, useMktFormat } from './shared';
import type { Channel } from './types';
import './marketing.css';

const SOURCES = ['in_person', 'signed_form', 'phone', 'import'] as const;
type Source = (typeof SOURCES)[number];
const KNOWN_SOURCES = [...SOURCES, 'patient_portal', 'unsubscribe_link'];
const sourceLabel = (s: string | null): MessageKey =>
  s && KNOWN_SOURCES.includes(s) ? (`marketing.source.${s}` as MessageKey) : 'marketing.source.other';

interface ChannelState {
  channel: Channel;
  status: 'opted_in' | 'opted_out' | 'none';
  source: string | null;
  recordedAt: string | null;
  hasContact: boolean;
  keywordOptOut: boolean;
  reachable: boolean;
}
interface Preferences {
  patientId: string;
  consent: { grantedAt: string; method: string; textVersion: string } | null;
  channels: ChannelState[];
  history: {
    channel: Channel;
    status: 'opted_in' | 'opted_out';
    source: string;
    recordedAt: string;
    current: boolean;
  }[];
  consentText: string;
  consentVersion: string;
}

/**
 * A patient's marketing preferences (sheet): the marketing consent (LGPD), and per channel whether
 * they accepted or refused, where that came from and when. Staff record what the patient said, with
 * its source; an opt-in without consent records the consent text the patient agreed to. A "PARAR"
 * sent on WhatsApp can only be undone by the patient.
 */
export function PreferencesSheet({ mode, patientId }: { mode: 'intercepted' | 'page'; patientId: string }) {
  const { t } = useApp();
  return (
    <RouteSheet
      mode={mode}
      parentHref="/marketing/publicos"
      size="md"
      title={t('marketing.prefs.title')}
      eyebrow={t('marketing.title')}
    >
      <PreferencesBody patientId={patientId} />
    </RouteSheet>
  );
}

function PreferencesBody({ patientId }: { patientId: string }) {
  const { t, can } = useApp();
  const { call } = useApi();
  const f = useMktFormat();
  const [prefs, setPrefs] = useState<Preferences | null>(null);
  const [name, setName] = useState<string | null>(null);
  const [missing, setMissing] = useState(false);

  const load = useCallback(
    () =>
      call((api) => api.GET('/patients/{patientId}/marketing', { params: { path: { patientId } } })).then(
        setPrefs,
        (e: unknown) => {
          if (e instanceof ApiError && (e.status === 403 || e.status === 404)) setMissing(true);
        },
      ),
    [call, patientId],
  );
  useEffect(() => {
    void load();
    call((api) => api.GET('/patients/{patientId}', { params: { path: { patientId } } })).then(
      (p) => setName(p.displayName),
      () => setName(null),
    );
  }, [load, call, patientId]);

  if (missing) return <p>{t('marketing.err.notFound')}</p>;
  if (!prefs) return <Skeleton height={300} />;

  return (
    <div className="mkt-form">
      {name && <p className="mkt-row__title">{name}</p>}
      <p className="mkt-note" data-tone={prefs.consent ? 'ok' : 'warn'}>
        {prefs.consent
          ? t('marketing.prefs.consentOn', {
              date: f.date(prefs.consent.grantedAt),
              version: prefs.consent.textVersion,
            })
          : t('marketing.prefs.consentOff')}
      </p>
      {prefs.channels.map((c) => (
        <ChannelCard key={c.channel} c={c} prefs={prefs} canManage={can(P.prefManage)} onSaved={setPrefs} />
      ))}
      {prefs.history.length > 0 && (
        <section aria-label={t('marketing.prefs.history')}>
          <Eyebrow>{t('marketing.prefs.history')}</Eyebrow>
          <ul className="mkt-list">
            {prefs.history.map((h, i) => (
              <li key={`${h.recordedAt}-${i}`} className="mkt-row">
                <span className="mkt-row__main">
                  <span>
                    {t(`marketing.channel.${h.channel}`)} · {t(`marketing.pref.${h.status}`)}
                  </span>
                  <span className="mkt-muted">
                    {t(sourceLabel(h.source))} · {f.dateTime(h.recordedAt)}
                  </span>
                </span>
                {h.current && (
                  <Pill size="sm" tone="neutral">
                    {t('marketing.prefs.current')}
                  </Pill>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

function ChannelCard({
  c,
  prefs,
  canManage,
  onSaved,
}: {
  c: ChannelState;
  prefs: Preferences;
  canManage: boolean;
  onSaved: (p: Preferences) => void;
}) {
  const { t } = useApp();
  const { call } = useApi();
  const toast = useToast();
  const f = useMktFormat();
  const [editing, setEditing] = useState<'opted_in' | 'opted_out' | null>(null);
  const [source, setSource] = useState<Source | ''>('');
  const [note, setNote] = useState('');
  const [agreed, setAgreed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const needsConsent = editing === 'opted_in' && !prefs.consent;

  const save = async () => {
    if (!editing || !source) return;
    setBusy(true);
    setError(null);
    try {
      const next = await call((api) =>
        api.PUT('/patients/{patientId}/marketing/{channel}', {
          params: { path: { patientId: prefs.patientId, channel: c.channel } },
          body: {
            status: editing,
            source,
            note: note.trim() || null,
            ...(needsConsent ? { textVersion: prefs.consentVersion } : {}),
          },
        }),
      );
      onSaved(next);
      setEditing(null);
      setNote('');
      setAgreed(false);
      toast.success();
    } catch (e) {
      setError(e);
      toast.error(errorText(t, e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="mkt-fieldset" aria-label={t(`marketing.channel.${c.channel}`)}>
      <div className="mkt-actions">
        <strong>{t(`marketing.channel.${c.channel}`)}</strong>
        <Pill size="sm" tone={c.status === 'opted_in' ? 'ok' : c.status === 'opted_out' ? 'err' : 'line'}>
          {t(`marketing.pref.${c.status}`)}
        </Pill>
        <Pill size="sm" tone={c.reachable ? 'ok' : 'neutral'}>
          {c.reachable ? t('marketing.prefs.reachable') : t('marketing.prefs.notReachable')}
        </Pill>
      </div>
      {c.recordedAt && (
        <p className="mkt-muted">
          {t(sourceLabel(c.source))} · {f.dateTime(c.recordedAt)}
        </p>
      )}
      {!c.hasContact && (
        <p className="mkt-muted">
          {t(c.channel === 'whatsapp' ? 'marketing.prefs.noWhatsapp' : 'marketing.prefs.noEmail')}
        </p>
      )}
      {c.keywordOptOut && (
        <p className="mkt-note" data-tone="warn">
          {t('marketing.prefs.keywordOptOut')}
        </p>
      )}
      {canManage && !editing && (
        <div className="mkt-actions">
          {c.status !== 'opted_in' && !c.keywordOptOut && (
            <Button size="sm" variant="ghost" onClick={() => setEditing('opted_in')}>
              {t('marketing.prefs.recordIn')}
            </Button>
          )}
          {c.status !== 'opted_out' && (
            <Button size="sm" variant="ghost" onClick={() => setEditing('opted_out')}>
              {t('marketing.prefs.recordOut')}
            </Button>
          )}
        </div>
      )}
      {editing && (
        <div className="mkt-form">
          <Field label={t('marketing.prefs.source')} required>
            <Select
              value={source}
              onValueChange={(v) => setSource(v)}
              options={SOURCES.map((s) => ({ value: s, label: t(`marketing.source.${s}`) }))}
            />
          </Field>
          <Field label={t('marketing.prefs.note')} optional>
            <Textarea value={note} rows={2} maxLength={500} onChange={(e) => setNote(e.target.value)} />
          </Field>
          {needsConsent && (
            <>
              <blockquote className="mkt-note">{prefs.consentText}</blockquote>
              <Checkbox
                checked={agreed}
                onCheckedChange={setAgreed}
                label={t('marketing.prefs.consentAgreed', { version: prefs.consentVersion })}
              />
              {fieldText(t, error, 'textVersion') && (
                <p className="mkt-note" data-tone="err">
                  {fieldText(t, error, 'textVersion')}
                </p>
              )}
            </>
          )}
          <div className="mkt-actions">
            <Button
              size="sm"
              loading={busy}
              disabled={!source || (needsConsent && !agreed)}
              onClick={() => void save()}
            >
              {editing === 'opted_in' ? t('marketing.prefs.saveIn') : t('marketing.prefs.saveOut')}
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setEditing(null)}>
              {t('common.cancel')}
            </Button>
          </div>
        </div>
      )}
    </section>
  );
}
