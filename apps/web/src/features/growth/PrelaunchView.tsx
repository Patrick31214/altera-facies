'use client';

import { unwrap } from '@af/sdk';
import {
  AreaChart,
  Button,
  Card,
  DataTable,
  EmptyState,
  Field,
  Icon,
  IconButton,
  KpiTile,
  NumberInput,
  Pill,
  PillTabs,
  SegmentedControl,
  Select,
  TextInput,
  Textarea,
  TopBar,
  useToast,
  type PillTone,
} from '@af/ui';
import { ArrowSquareOut, DownloadSimple, Plus, Trash } from '@af/ui/icons';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useState, type ReactNode } from 'react';
import { FounderTopActions } from '@/components/shell/FounderShell';
import { downloadText } from '@/features/auth/useCopy';
import type { MessageKey } from '@/i18n';
import { useApi } from '@/lib/api/client';
import { useApp } from '@/lib/app-context';
import { ActionError, fieldError, useFmt, usePaged } from '../founder/shared';
import { ReasonModal } from '../founder/ReasonModal';
import type {
  SiteAnalytics,
  SiteContent,
  SiteContentState,
  WaitlistEntry,
  WaitlistPage,
} from '../founder/types';
import '../founder/founder.css';
import './growth.css';

export type PrelaunchTab = 'conteudo' | 'lista' | 'metricas';
export type SiteLocaleCode = 'pt-BR' | 'en' | 'es';
export type WaitlistStatus = 'pending' | 'confirmed' | 'invited' | 'converted' | 'unsubscribed' | 'erased';
export interface PrelaunchParams {
  readonly tab: PrelaunchTab;
  readonly country: string;
  readonly countryFilter: string | null;
  readonly locale: SiteLocaleCode;
  readonly status: WaitlistStatus | null;
  readonly days: number;
}

const LOCALE_NAMES: Record<SiteLocaleCode, string> = {
  'pt-BR': 'Português (Brasil)',
  en: 'English',
  es: 'Español',
};
export const WAITLIST_TONE: Record<WaitlistStatus, PillTone> = {
  pending: 'warn',
  confirmed: 'ok',
  invited: 'toxin',
  converted: 'ink',
  unsubscribed: 'line',
  erased: 'line',
};
/** Phosphor icon names the public site renders on the feature cards. */
const FEATURE_ICONS = [
  'Cube',
  'ScanSmiley',
  'IdentificationCard',
  'Heartbeat',
  'ChatCircle',
  'Wallet',
  'Sparkle',
  'Camera',
  'CalendarCheck',
  'ShieldCheck',
  'Users',
  'ChartLineUp',
];

/** Keeps the page's state in the URL (law 11): tab, country, language and filters. */
function useUrlState() {
  const router = useRouter();
  const pathname = usePathname();
  const search = useSearchParams();
  return (changes: Record<string, string | null>) => {
    const sp = new URLSearchParams(search.toString());
    for (const [k, v] of Object.entries(changes)) {
      if (v) sp.set(k, v);
      else sp.delete(k);
    }
    const qs = sp.toString();
    router.replace(qs ? `${pathname}?${qs}` : pathname, { scroll: false });
  };
}

export function PrelaunchView({
  params,
  content,
  waitlist,
  analytics,
  countries,
}: {
  params: PrelaunchParams;
  content: SiteContentState | null;
  waitlist: WaitlistPage | null;
  analytics: SiteAnalytics | null;
  countries: readonly { code: string; name: string }[];
}) {
  const { t } = useApp();
  const go = useUrlState();
  return (
    <div className="page">
      <TopBar
        title={t('growth.prelaunch.title')}
        subtitle={t('growth.prelaunch.subtitle')}
        actions={<FounderTopActions />}
      />
      <PillTabs
        aria-label={t('growth.prelaunch.title')}
        value={params.tab}
        onValueChange={(v) => go({ aba: v === 'conteudo' ? null : v, estado: null })}
        items={[
          { value: 'conteudo', label: t('growth.tab.content') },
          { value: 'lista', label: t('growth.tab.waitlist') },
          { value: 'metricas', label: t('growth.tab.metrics') },
        ]}
      />
      <div className="stack stack--lg growth-tab-body">
        {params.tab === 'conteudo' && content && (
          <ContentTab
            key={`${content.countryCode}-${content.locale}-${content.draft?.id ?? ''}-${content.draft?.updatedAt ?? ''}-${content.published?.id ?? ''}`}
            data={content}
            params={params}
            countries={countries}
          />
        )}
        {params.tab === 'lista' && waitlist && (
          <WaitlistTab first={waitlist} params={params} countries={countries} />
        )}
        {params.tab === 'metricas' && analytics && (
          <MetricsTab data={analytics} params={params} countries={countries} />
        )}
      </div>
    </div>
  );
}

function CountrySelect({
  value,
  countries,
  onChange,
  allLabel,
}: {
  value: string | null;
  countries: readonly { code: string; name: string }[];
  onChange: (code: string | null) => void;
  allLabel?: string;
}) {
  const { t } = useApp();
  return (
    <Select
      aria-label={t('growth.content.country')}
      value={value ?? 'all'}
      onValueChange={(v) => onChange(v === 'all' ? null : v)}
      options={[
        ...(allLabel ? [{ value: 'all', label: allLabel }] : []),
        ...countries.map((c) => ({ value: c.code, label: `${c.name} · ${c.code}` })),
      ]}
    />
  );
}

// ── Content ──────────────────────────────────────────────────────────────────────
function toLocalInput(iso: string | null): string {
  if (!iso) return '';
  const d = new Date(iso);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function ContentTab({
  data,
  params,
  countries,
}: {
  data: SiteContentState;
  params: PrelaunchParams;
  countries: readonly { code: string; name: string }[];
}) {
  const { t, can } = useApp();
  const fmt = useFmt();
  const toast = useToast();
  const router = useRouter();
  const { call } = useApi();
  const go = useUrlState();
  const manage = can('platform.site.manage', { kind: 'platform' });
  const base = data.draft ?? data.published;
  const [c, setC] = useState<SiteContent>(base?.content ?? data.defaults);
  const [launchAt, setLaunchAt] = useState(toLocalInput(base?.launchAt ?? null));
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState<'save' | 'publish' | null>(null);
  const [error, setError] = useState<unknown>(null);

  const set = <K extends keyof SiteContent>(k: K, v: SiteContent[K]) => setC((cur) => ({ ...cur, [k]: v }));
  const hero = <K extends keyof SiteContent['hero']>(k: K, v: SiteContent['hero'][K]) =>
    setC((cur) => ({ ...cur, hero: { ...cur.hero, [k]: v } }));
  const err = (...paths: string[]) => fieldError(t, error, ...paths.map((p) => `content.${p}`));

  const saveDraft = async () => {
    const launch = launchAt ? new Date(launchAt).toISOString() : null;
    return call((api) =>
      api.PUT('/founder/site/{countryCode}/{locale}/draft', {
        params: { path: { countryCode: data.countryCode, locale: data.locale } },
        body: { content: c, launchAt: launch, ...(note.trim() ? { note: note.trim() } : {}) },
      }),
    );
  };
  const run = async (kind: 'save' | 'publish') => {
    setBusy(kind);
    setError(null);
    try {
      const draft = await saveDraft();
      if (kind === 'publish') {
        await call((api) =>
          api.POST('/founder/site/{countryCode}/{locale}/publish', {
            params: { path: { countryCode: data.countryCode, locale: data.locale } },
            body: { versionId: draft.id },
          }),
        );
        toast.success(t('growth.content.published'));
      } else {
        toast.success(t('common.saved'));
      }
      setNote('');
      router.refresh();
    } catch (e) {
      setError(e);
    } finally {
      setBusy(null);
    }
  };

  const status = data.draft
    ? { tone: 'warn' as PillTone, label: t('growth.content.status.draft', { v: data.draft.version }) }
    : data.published
      ? { tone: 'ok' as PillTone, label: t('growth.content.status.published', { v: data.published.version }) }
      : { tone: 'line' as PillTone, label: t('growth.content.status.default') };

  return (
    <>
      <div className="growth-toolbar">
        <CountrySelect value={params.country} countries={countries} onChange={(v) => go({ pais: v })} />
        <SegmentedControl
          aria-label={t('growth.content.locale')}
          value={params.locale}
          onValueChange={(v) => go({ idioma: v === 'pt-BR' ? null : v })}
          options={(['pt-BR', 'en', 'es'] as const).map((l) => ({ value: l, label: LOCALE_NAMES[l] }))}
        />
        <Pill tone={status.tone}>{status.label}</Pill>
        <div className="growth-toolbar__end">
          <Button
            variant="ghost"
            href={data.siteUrl}
            target="_blank"
            rel="noopener"
            leadingIcon={<Icon icon={ArrowSquareOut} />}
          >
            {t('growth.content.openSite')}
          </Button>
        </div>
      </div>
      <div className="growth-editor">
        <form
          className="stack stack--lg"
          onSubmit={(e) => {
            e.preventDefault();
            void run('save');
          }}
        >
          <Card eyebrow={t('growth.content.hero')}>
            <fieldset className="growth-fieldset" disabled={!manage}>
              <Field label={t('growth.content.title')} required error={err('hero.title')}>
                <TextInput
                  value={c.hero.title}
                  maxLength={120}
                  onChange={(e) => hero('title', e.target.value)}
                />
              </Field>
              <div className="founder-fields">
                <Field label={t('growth.content.emphasis')} optional error={err('hero.emphasis')}>
                  <TextInput
                    value={c.hero.emphasis}
                    maxLength={60}
                    onChange={(e) => hero('emphasis', e.target.value)}
                  />
                </Field>
                <Field label={t('growth.content.cta')} required error={err('hero.ctaLabel')}>
                  <TextInput
                    value={c.hero.ctaLabel}
                    maxLength={60}
                    onChange={(e) => hero('ctaLabel', e.target.value)}
                  />
                </Field>
              </div>
              <Field label={t('growth.content.subtitle')} required error={err('hero.subtitle')}>
                <Textarea
                  value={c.hero.subtitle}
                  maxLength={400}
                  rows={3}
                  onChange={(e) => hero('subtitle', e.target.value)}
                />
              </Field>
              <div className="founder-fields">
                <Field label={t('growth.content.film')} optional error={err('hero.filmUrl')}>
                  <TextInput
                    type="url"
                    value={c.hero.filmUrl ?? ''}
                    maxLength={500}
                    onChange={(e) => hero('filmUrl', e.target.value.trim() || null)}
                  />
                </Field>
                <Field label={t('growth.content.filmDuration')} optional error={err('hero.filmDuration')}>
                  <TextInput
                    value={c.hero.filmDuration ?? ''}
                    maxLength={5}
                    inputMode="numeric"
                    placeholder="1:12"
                    onChange={(e) => hero('filmDuration', e.target.value.trim() || null)}
                  />
                </Field>
                <Field label={t('growth.content.launchAt')} optional error={fieldError(t, error, 'launchAt')}>
                  <TextInput
                    type="datetime-local"
                    value={launchAt}
                    onChange={(e) => setLaunchAt(e.target.value)}
                  />
                </Field>
              </div>
            </fieldset>
          </Card>

          <Card eyebrow={t('growth.content.features')} count={c.features.length}>
            <fieldset className="growth-fieldset" disabled={!manage}>
              {c.features.map((f, i) => (
                <div key={i} className="growth-pair">
                  <Field
                    label={t('growth.content.featureTitle', { n: i + 1 })}
                    error={err(`features.${i}.title`)}
                  >
                    <TextInput
                      value={f.title}
                      maxLength={60}
                      onChange={(e) =>
                        set(
                          'features',
                          c.features.map((x, j) => (j === i ? { ...x, title: e.target.value } : x)),
                        )
                      }
                      prefix={
                        <select
                          aria-label="Icon"
                          className="growth-icon-select"
                          value={f.icon}
                          onChange={(e) =>
                            set(
                              'features',
                              c.features.map((x, j) => (j === i ? { ...x, icon: e.target.value } : x)),
                            )
                          }
                        >
                          {[...new Set([f.icon, ...FEATURE_ICONS])].map((n) => (
                            <option key={n} value={n}>
                              {n}
                            </option>
                          ))}
                        </select>
                      }
                    />
                  </Field>
                  <Field
                    label={t('growth.content.featureBody', { n: i + 1 })}
                    error={err(`features.${i}.body`)}
                  >
                    <TextInput
                      value={f.body}
                      maxLength={200}
                      onChange={(e) =>
                        set(
                          'features',
                          c.features.map((x, j) => (j === i ? { ...x, body: e.target.value } : x)),
                        )
                      }
                      trailing={
                        <IconButton
                          size="sm"
                          variant="ghost"
                          aria-label={t('common.delete')}
                          icon={<Icon icon={Trash} />}
                          onClick={() =>
                            set(
                              'features',
                              c.features.filter((_, j) => j !== i),
                            )
                          }
                        />
                      }
                    />
                  </Field>
                </div>
              ))}
              {c.features.length < 12 && (
                <div>
                  <Button
                    size="sm"
                    variant="ghost"
                    leadingIcon={<Icon icon={Plus} />}
                    onClick={() => set('features', [...c.features, { icon: 'Sparkle', title: '', body: '' }])}
                  >
                    {t('common.create')}
                  </Button>
                </div>
              )}
              <Field label={t('growth.content.audiences')} error={err('audiences')}>
                <TextInput
                  value={c.audiences.join(', ')}
                  maxLength={600}
                  onChange={(e) =>
                    set(
                      'audiences',
                      e.target.value
                        .split(',')
                        .map((s) => s.trimStart())
                        .filter((s, i, all) => s.length > 0 || i === all.length - 1),
                    )
                  }
                  onBlur={() => set('audiences', c.audiences.map((s) => s.trim()).filter(Boolean))}
                />
              </Field>
            </fieldset>
          </Card>

          <Card eyebrow={t('growth.content.videos')} count={c.videos.length}>
            <fieldset className="growth-fieldset" disabled={!manage}>
              {c.videos.map((v, i) => (
                <div key={i} className="growth-pair">
                  <Field
                    label={t('growth.content.videoTitle', { n: i + 1 })}
                    error={err(`videos.${i}.title`)}
                  >
                    <TextInput
                      value={v.title}
                      maxLength={80}
                      onChange={(e) =>
                        set(
                          'videos',
                          c.videos.map((x, j) => (j === i ? { ...x, title: e.target.value } : x)),
                        )
                      }
                    />
                  </Field>
                  <Field
                    label={t('growth.content.videoUrl', { n: i + 1 })}
                    optional
                    error={err(`videos.${i}.url`)}
                  >
                    <TextInput
                      type="url"
                      value={v.url ?? ''}
                      maxLength={500}
                      onChange={(e) =>
                        set(
                          'videos',
                          c.videos.map((x, j) =>
                            j === i ? { ...x, url: e.target.value.trim() || null } : x,
                          ),
                        )
                      }
                      trailing={
                        <IconButton
                          size="sm"
                          variant="ghost"
                          aria-label={t('common.delete')}
                          icon={<Icon icon={Trash} />}
                          onClick={() =>
                            set(
                              'videos',
                              c.videos.filter((_, j) => j !== i),
                            )
                          }
                        />
                      }
                    />
                  </Field>
                </div>
              ))}
              {c.videos.length < 6 && (
                <div>
                  <Button
                    size="sm"
                    variant="ghost"
                    leadingIcon={<Icon icon={Plus} />}
                    onClick={() => set('videos', [...c.videos, { title: '', url: null, posterUrl: null }])}
                  >
                    {t('common.create')}
                  </Button>
                </div>
              )}
            </fieldset>
          </Card>

          <Card eyebrow={t('growth.content.referral')}>
            <fieldset className="growth-fieldset" disabled={!manage}>
              <Field label={t('growth.content.referralTitle')} required error={err('referral.title')}>
                <TextInput
                  value={c.referral.title}
                  maxLength={80}
                  onChange={(e) => set('referral', { ...c.referral, title: e.target.value })}
                />
              </Field>
              <Field
                label={t('growth.content.referralBody', { n: '{n}' })}
                required
                error={err('referral.body')}
              >
                <TextInput
                  value={c.referral.body}
                  maxLength={240}
                  onChange={(e) => set('referral', { ...c.referral, body: e.target.value })}
                />
              </Field>
              <Field label={t('growth.content.offer')} optional error={err('founderOffer')}>
                <TextInput
                  value={c.founderOffer ?? ''}
                  maxLength={200}
                  onChange={(e) => set('founderOffer', e.target.value.trim() ? e.target.value : null)}
                />
              </Field>
              <div className="founder-fields">
                <Field label={t('growth.content.privacy')} required error={err('legal.privacyUrl')}>
                  <TextInput
                    value={c.legal.privacyUrl}
                    maxLength={500}
                    onChange={(e) => set('legal', { ...c.legal, privacyUrl: e.target.value.trim() })}
                  />
                </Field>
                <Field label={t('growth.content.terms')} required error={err('legal.termsUrl')}>
                  <TextInput
                    value={c.legal.termsUrl}
                    maxLength={500}
                    onChange={(e) => set('legal', { ...c.legal, termsUrl: e.target.value.trim() })}
                  />
                </Field>
              </div>
            </fieldset>
          </Card>

          {manage && (
            <Card>
              <div className="stack">
                <Field label={t('growth.content.history')} hint={t('growth.content.noteHint')} optional>
                  <TextInput value={note} maxLength={500} onChange={(e) => setNote(e.target.value)} />
                </Field>
                <ActionError error={error} />
                <div className="growth-actions">
                  <Button type="submit" variant="ghost" loading={busy === 'save'} disabled={busy !== null}>
                    {t('growth.content.saveDraft')}
                  </Button>
                  <Button
                    variant="nacre"
                    loading={busy === 'publish'}
                    disabled={busy !== null}
                    onClick={() => void run('publish')}
                  >
                    {t('growth.content.publish')}
                  </Button>
                </div>
              </div>
            </Card>
          )}
        </form>

        <div className="stack stack--lg">
          <SitePreview
            content={c}
            launchAt={launchAt ? new Date(launchAt).toISOString() : null}
            bonus={data.settings.referralBonusPositions}
          />
          <Card eyebrow={t('growth.content.history')} count={data.history.length}>
            {data.history.length === 0 ? (
              <p className="muted small">{t('growth.content.status.default')}</p>
            ) : (
              <ul className="growth-history">
                {data.history.slice(0, 10).map((h) => (
                  <li key={h.id}>
                    <span>
                      <strong>v{h.version}</strong>{' '}
                      <Pill
                        size="sm"
                        tone={h.status === 'published' ? 'ok' : h.status === 'draft' ? 'warn' : 'line'}
                      >
                        {t(`growth.content.version.${h.status}` as MessageKey)}
                      </Pill>
                    </span>
                    <span className="muted small">
                      {fmt.dateTime(h.publishedAt ?? h.updatedAt)}
                      {h.note ? ` · ${h.note}` : ''}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </Card>
          <RulesCard settings={data.settings} manage={manage} />
        </div>
      </div>
    </>
  );
}

/** A faithful miniature of the public page (screen 14) built from the form state. */
function SitePreview({
  content: c,
  launchAt,
  bonus,
}: {
  content: SiteContent;
  launchAt: string | null;
  bonus: number;
}) {
  const { t } = useApp();
  const title = (() => {
    const e = c.hero.emphasis.trim();
    const i = e ? c.hero.title.indexOf(e) : -1;
    if (i < 0) return c.hero.title;
    return (
      <>
        {c.hero.title.slice(0, i)}
        <em>{e}</em>
        {c.hero.title.slice(i + e.length)}
      </>
    );
  })();
  const [now] = useState(() => Date.now());
  const left = launchAt ? Math.max(0, new Date(launchAt).getTime() - now) : null;
  return (
    <Card eyebrow={t('growth.content.preview')} className="growth-preview">
      <div className="growth-preview__frame" aria-label={t('growth.content.preview')}>
        <div className="growth-preview__hero">
          <h3 className="growth-preview__title">{title}</h3>
          <p className="small">{c.hero.subtitle}</p>
          <div>
            <Button size="sm" variant="nacre" tabIndex={-1}>
              {c.hero.ctaLabel}
            </Button>
          </div>
          {left !== null && (
            <div className="growth-preview__countdown" aria-hidden="true">
              <span className="growth-preview__tile">
                <strong>{Math.floor(left / 86_400_000)}</strong>
                <span className="muted small">{t('growth.content.previewDays')}</span>
              </span>
              <span className="growth-preview__tile">
                <strong>{Math.floor((left % 86_400_000) / 3_600_000)}</strong>
                <span className="muted small">{t('growth.content.previewHours')}</span>
              </span>
            </div>
          )}
          {c.founderOffer && <p className="muted small">{c.founderOffer}</p>}
        </div>
        <div className="growth-preview__body">
          <div className="growth-preview__features">
            {c.features.map((f, i) => (
              <span key={i} className="growth-preview__feature">
                <strong>{f.title}</strong>
                <span className="muted">{f.body}</span>
              </span>
            ))}
          </div>
          {c.audiences.length > 0 && (
            <div className="growth-preview__tags">
              {c.audiences.map((a, i) => (
                <Pill key={i} size="sm" tone="neutral">
                  {a}
                </Pill>
              ))}
            </div>
          )}
          <div className="stack">
            <strong>{c.referral.title}</strong>
            <span className="muted small">{c.referral.body.replace('{n}', String(bonus))}</span>
          </div>
        </div>
      </div>
    </Card>
  );
}

function RulesCard({ settings, manage }: { settings: SiteContentState['settings']; manage: boolean }) {
  const { t } = useApp();
  const toast = useToast();
  const router = useRouter();
  const { call } = useApi();
  const [s, setS] = useState(settings);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const num =
    (k: 'referralBonusPositions' | 'confirmReminderHours' | 'maxReminders' | 'purgeUnconfirmedDays') =>
    (v: number | null) =>
      setS((cur) => ({ ...cur, [k]: v ?? 0 }));
  return (
    <Card eyebrow={t('growth.content.rules')}>
      <form
        className="stack"
        onSubmit={(e) => {
          e.preventDefault();
          void (async () => {
            setBusy(true);
            setError(null);
            try {
              await call((api) => api.PUT('/founder/site/settings', { body: s }));
              toast.success(t('common.saved'));
              router.refresh();
            } catch (err) {
              setError(err);
            } finally {
              setBusy(false);
            }
          })();
        }}
      >
        <fieldset className="growth-fieldset" disabled={!manage}>
          <Field label={t('growth.content.bonus')} error={fieldError(t, error, 'referralBonusPositions')}>
            <NumberInput
              value={s.referralBonusPositions}
              min={0}
              max={100}
              onValueChange={num('referralBonusPositions')}
            />
          </Field>
          <div className="founder-fields">
            <Field
              label={t('growth.content.reminderHours')}
              error={fieldError(t, error, 'confirmReminderHours')}
            >
              <NumberInput
                value={s.confirmReminderHours}
                min={1}
                max={720}
                onValueChange={num('confirmReminderHours')}
              />
            </Field>
            <Field label={t('growth.content.maxReminders')} error={fieldError(t, error, 'maxReminders')}>
              <NumberInput value={s.maxReminders} min={0} max={5} onValueChange={num('maxReminders')} />
            </Field>
          </div>
          <Field label={t('growth.content.purgeDays')} error={fieldError(t, error, 'purgeUnconfirmedDays')}>
            <NumberInput
              value={s.purgeUnconfirmedDays}
              min={1}
              max={365}
              onValueChange={num('purgeUnconfirmedDays')}
            />
          </Field>
          <Field label={t('growth.content.consentVersion')} error={fieldError(t, error, 'consentVersion')}>
            <TextInput
              value={s.consentVersion}
              maxLength={40}
              onChange={(e) => setS((cur) => ({ ...cur, consentVersion: e.target.value }))}
            />
          </Field>
        </fieldset>
        <ActionError error={error} />
        {manage && (
          <div className="growth-actions">
            <Button type="submit" variant="ghost" loading={busy}>
              {t('growth.content.saveRules')}
            </Button>
          </div>
        )}
      </form>
    </Card>
  );
}

// ── Waitlist ─────────────────────────────────────────────────────────────────────
function WaitlistTab({
  first,
  params,
  countries,
}: {
  first: WaitlistPage;
  params: PrelaunchParams;
  countries: readonly { code: string; name: string }[];
}) {
  const { t, can } = useApp();
  const fmt = useFmt();
  const toast = useToast();
  const router = useRouter();
  const { api, call } = useApi();
  const go = useUrlState();
  const manage = can('platform.waitlist.manage', { kind: 'platform' });
  const query = {
    ...(params.status ? { status: params.status } : {}),
    ...(params.countryFilter ? { countryCode: params.countryFilter } : {}),
  };
  const paged = usePaged(first, (cursor) =>
    unwrap(api.GET('/founder/waitlist', { params: { query: { cursor, limit: 50, ...query } } })),
  );
  const [exporting, setExporting] = useState(false);
  const [erasing, setErasing] = useState<WaitlistEntry | null>(null);
  const [inviting, setInviting] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);
  const total = Object.values(first.totals).reduce((n, v) => n + v, 0);

  const invite = async (e: WaitlistEntry) => {
    setInviting(e.id);
    setError(null);
    try {
      await call((a) =>
        a.POST('/founder/waitlist/{entryId}/invite', { params: { path: { entryId: e.id } }, body: {} }),
      );
      toast.success(t('growth.waitlist.invited'));
      router.refresh();
    } catch (err) {
      setError(err);
    } finally {
      setInviting(null);
    }
  };

  return (
    <>
      <div className="founder-kpis">
        <KpiTile label={t('growth.waitlist.kpi.total')} value={fmt.int(total)} />
        <KpiTile label={t('growth.waitlist.status.confirmed')} value={fmt.int(first.totals.confirmed ?? 0)} />
        <KpiTile label={t('growth.waitlist.status.pending')} value={fmt.int(first.totals.pending ?? 0)} />
        <KpiTile
          label={t('growth.waitlist.status.invited')}
          value={fmt.int((first.totals.invited ?? 0) + (first.totals.converted ?? 0))}
        />
      </div>
      <Card>
        <div className="growth-toolbar">
          <CountrySelect
            value={params.countryFilter}
            countries={countries}
            allLabel={t('growth.waitlist.allCountries')}
            onChange={(v) => go({ pais: v })}
          />
          <Select
            aria-label={t('growth.waitlist.col.status')}
            value={params.status ?? 'all'}
            onValueChange={(v) => go({ estado: v === 'all' ? null : v })}
            options={[
              { value: 'all', label: t('growth.waitlist.allStatuses') },
              ...(['pending', 'confirmed', 'invited', 'converted', 'unsubscribed', 'erased'] as const).map(
                (s) => ({ value: s, label: t(`growth.waitlist.status.${s}`) }),
              ),
            ]}
          />
          {manage && (
            <div className="growth-toolbar__end">
              <Button
                variant="ghost"
                leadingIcon={<Icon icon={DownloadSimple} />}
                onClick={() => setExporting(true)}
              >
                {t('growth.waitlist.export')}
              </Button>
            </div>
          )}
        </div>
        <ActionError error={error ?? paged.error} />
        <DataTable<WaitlistEntry>
          caption={t('growth.tab.waitlist')}
          rows={paged.rows}
          rowKey={(e) => e.id}
          nextCursor={paged.nextCursor}
          onLoadMore={() => void paged.loadMore()}
          loadingMore={paged.loadingMore}
          empty={<EmptyState size="compact" description={t('growth.waitlist.empty')} />}
          columns={[
            {
              key: 'person',
              header: t('growth.waitlist.col.person'),
              cell: (e) => (
                <span className="founder-cell-stack">
                  <strong>{e.name ?? '—'}</strong>
                  <span className="muted small">
                    {e.email ?? '—'} · {e.countryCode}
                    {!e.marketingConsent && e.status !== 'erased'
                      ? ` · ${t('growth.waitlist.marketingNo')}`
                      : ''}
                  </span>
                </span>
              ),
            },
            {
              key: 'profession',
              header: t('growth.waitlist.col.profession'),
              hideOnMobile: true,
              cell: (e) => e.profession ?? e.clinicName ?? '—',
            },
            {
              key: 'status',
              header: t('growth.waitlist.col.status'),
              cell: (e) => (
                <Pill size="sm" tone={WAITLIST_TONE[e.status as WaitlistStatus] ?? 'line'}>
                  {t(`growth.waitlist.status.${e.status}` as MessageKey)}
                </Pill>
              ),
            },
            {
              key: 'referrals',
              header: t('growth.waitlist.col.referrals'),
              numeric: true,
              hideOnMobile: true,
              cell: (e) => fmt.int(e.referrals),
            },
            {
              key: 'source',
              header: t('growth.waitlist.col.source'),
              hideOnMobile: true,
              cell: (e) => e.utmSource ?? '—',
            },
            {
              key: 'date',
              header: t('growth.waitlist.col.date'),
              hideOnMobile: true,
              cell: (e) => fmt.date(e.createdAt),
            },
            {
              key: 'actions',
              header: <span className="af-visually-hidden">{t('growth.waitlist.col.actions')}</span>,
              align: 'end',
              cell: (e): ReactNode => (
                <span className="growth-actions">
                  {e.leadId && can('sales.lead.work', { kind: 'platform' }) && (
                    <Button size="sm" variant="ghost" href={`/founder/agentes/leads/${e.leadId}`}>
                      {t('growth.waitlist.openLead')}
                    </Button>
                  )}
                  {manage && e.status === 'confirmed' && (
                    <Button
                      size="sm"
                      variant="ghost"
                      loading={inviting === e.id}
                      onClick={() => void invite(e)}
                    >
                      {t('growth.waitlist.invite')}
                    </Button>
                  )}
                  {manage && e.status !== 'erased' && (
                    <IconButton
                      size="sm"
                      variant="ghost"
                      aria-label={t('growth.waitlist.erase')}
                      icon={<Icon icon={Trash} />}
                      onClick={() => setErasing(e)}
                    />
                  )}
                </span>
              ),
            },
          ]}
        />
      </Card>
      <ReasonModal
        open={exporting}
        onOpenChange={setExporting}
        title={t('growth.waitlist.exportTitle')}
        description={t('growth.waitlist.exportBody')}
        confirmLabel={t('growth.waitlist.export')}
        onConfirm={async (reason) => {
          const out = await call((a) => a.POST('/founder/waitlist/export', { body: { reason, ...query } }));
          downloadText(out.filename, out.csv);
        }}
      />
      <ReasonModal
        open={erasing !== null}
        onOpenChange={(o) => {
          if (!o) setErasing(null);
        }}
        danger
        title={t('growth.waitlist.eraseTitle')}
        description={t('growth.waitlist.eraseBody')}
        confirmLabel={t('growth.waitlist.erase')}
        onConfirm={async (reason) => {
          if (!erasing) return;
          await call((a) =>
            a.POST('/founder/waitlist/{entryId}/erase', {
              params: { path: { entryId: erasing.id } },
              body: { reason },
            }),
          );
          toast.success(t('common.saved'));
          router.refresh();
        }}
      />
    </>
  );
}

// ── Metrics ──────────────────────────────────────────────────────────────────────
function MetricsTab({
  data,
  params,
  countries,
}: {
  data: SiteAnalytics;
  params: PrelaunchParams;
  countries: readonly { code: string; name: string }[];
}) {
  const { t } = useApp();
  const fmt = useFmt();
  const go = useUrlState();
  const tt = data.totals;
  return (
    <>
      <div className="growth-toolbar">
        <CountrySelect
          value={params.countryFilter}
          countries={countries}
          allLabel={t('growth.waitlist.allCountries')}
          onChange={(v) => go({ pais: v })}
        />
        <SegmentedControl
          aria-label={t('growth.metrics.period')}
          value={String(params.days)}
          onValueChange={(v) => go({ dias: v === '30' ? null : v })}
          options={['7', '30', '90'].map((d) => ({ value: d, label: t('growth.metrics.days', { n: d }) }))}
        />
      </div>
      <div className="founder-kpis">
        <KpiTile
          label={t('growth.metrics.pageviews')}
          value={fmt.int(tt.pageviews)}
          caption={t('growth.metrics.visitorsCaption', { n: fmt.int(tt.visitors) })}
        />
        <KpiTile
          label={t('growth.metrics.signups')}
          value={fmt.int(tt.signups)}
          caption={t('growth.metrics.formsCaption', { n: fmt.int(tt.formSubmits) })}
        />
        <KpiTile label={t('growth.metrics.confirmed')} value={fmt.int(tt.confirmed)} />
        <KpiTile
          label={t('growth.metrics.conversion')}
          value={tt.conversionBp === null ? '—' : fmt.pct(tt.conversionBp, 1)}
          caption={t('growth.metrics.ctaCaption', { n: fmt.int(tt.ctaClicks) })}
        />
      </div>
      <Card eyebrow={t('growth.metrics.daily')}>
        {data.daily.length === 0 ? (
          <EmptyState size="compact" description={t('growth.metrics.none')} />
        ) : (
          <AreaChart
            title={t('growth.metrics.pageviews')}
            data={data.daily.map((d) => ({ label: fmt.date(`${d.day}T12:00:00Z`), value: d.pageviews }))}
            formatValue={(v) => fmt.int(v)}
            height={200}
          />
        )}
      </Card>
      <div className="page-split founder-align-start">
        <Card eyebrow={t('growth.metrics.byCountry')}>
          <DataTable
            caption={t('growth.metrics.byCountry')}
            rows={data.byCountry}
            rowKey={(r) => r.countryCode}
            empty={<EmptyState size="compact" description={t('growth.metrics.none')} />}
            columns={[
              { key: 'c', header: t('growth.content.country'), cell: (r) => r.countryCode },
              {
                key: 'v',
                header: t('growth.metrics.pageviews'),
                numeric: true,
                cell: (r) => fmt.int(r.pageviews),
              },
              {
                key: 'f',
                header: t('growth.metrics.formSubmits'),
                numeric: true,
                cell: (r) => fmt.int(r.formSubmits),
              },
              {
                key: 'k',
                header: t('growth.metrics.confirmed'),
                numeric: true,
                cell: (r) => fmt.int(r.confirmed),
              },
            ]}
          />
        </Card>
        <Card eyebrow={t('growth.metrics.bySource')}>
          <DataTable
            caption={t('growth.metrics.bySource')}
            rows={data.bySource}
            rowKey={(r) => `${r.source}|${r.campaign}`}
            empty={<EmptyState size="compact" description={t('growth.metrics.none')} />}
            columns={[
              {
                key: 's',
                header: t('growth.waitlist.col.source'),
                cell: (r) => (r.campaign ? `${r.source} · ${r.campaign}` : r.source),
              },
              {
                key: 'v',
                header: t('growth.metrics.pageviews'),
                numeric: true,
                cell: (r) => fmt.int(r.pageviews),
              },
              {
                key: 'f',
                header: t('growth.metrics.formSubmits'),
                numeric: true,
                cell: (r) => fmt.int(r.formSubmits),
              },
            ]}
          />
        </Card>
      </div>
      <p className="muted small">{t('growth.metrics.privacy')}</p>
    </>
  );
}
