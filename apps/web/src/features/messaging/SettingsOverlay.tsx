'use client';

import { ApiError } from '@af/sdk';
import {
  Button,
  Checkbox,
  EmptyState,
  Eyebrow,
  Field,
  NumberInput,
  Pill,
  PillTabs,
  SegmentedControl,
  Select,
  Skeleton,
  Textarea,
  TextInput,
  Toggle,
  ToggleRow,
  useToast,
} from '@af/ui';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useCallback, useEffect, useState } from 'react';
import { RouteSheet, useOverlay } from '@/components/overlay/RouteOverlay';
import { useApi } from '@/lib/api/client';
import { useApp } from '@/lib/app-context';
import {
  SETTINGS_SECTIONS,
  type Channel,
  type Person,
  type QuickReply,
  type Settings,
  type SettingsSection,
  type Template,
} from './types';

const DAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] as const;

/**
 * Messaging settings (sheet over the inbox): the WhatsApp channel, owners and escalation, opening
 * hours, the only automations allowed, templates and quick replies. `?secao=` opens the exact
 * section (law 13: notifications point here).
 */
export function SettingsOverlay({ mode }: { mode: 'intercepted' | 'page' }) {
  const { t } = useApp();
  return (
    <RouteSheet
      mode={mode}
      parentHref="/mensagens"
      size="xl"
      title={t('messaging.settings.title')}
      description={t('messaging.settings.description')}
    >
      <SettingsBody />
    </RouteSheet>
  );
}

function SettingsBody() {
  const { t, can } = useApp();
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const section = (SETTINGS_SECTIONS as readonly string[]).includes(params.get('secao') ?? '')
    ? (params.get('secao') as SettingsSection)
    : 'canal';
  const go = (s: string) => {
    const p = new URLSearchParams(params.toString());
    p.set('secao', s);
    router.replace(`${pathname}?${p.toString()}`, { scroll: false });
  };
  return (
    <div className="msg-settings">
      <PillTabs
        aria-label={t('messaging.settings.sections')}
        size="sm"
        value={section}
        onValueChange={go}
        items={SETTINGS_SECTIONS.map((s) => ({ value: s, label: t(`messaging.settings.section.${s}`) }))}
      />
      {section === 'canal' && <ChannelSection canManage={can('messaging.channel.manage')} />}
      {(section === 'atendimento' || section === 'horarios' || section === 'automacoes') && (
        <SettingsForm section={section} canManage={can('messaging.settings.manage')} />
      )}
      {section === 'modelos' && <TemplatesSection canManage={can('messaging.template.manage')} />}
      {section === 'respostas' && <QuickRepliesSection canManage={can('messaging.quick_reply.manage')} />}
    </div>
  );
}

function useFail() {
  const toast = useToast();
  return useCallback((e: unknown) => toast.error(e instanceof ApiError ? e.message : undefined), [toast]);
}

// ── Channel ──────────────────────────────────────────────────────────────────────
function ChannelSection({ canManage }: { canManage: boolean }) {
  const { t } = useApp();
  const { call } = useApi();
  const overlay = useOverlay();
  const fail = useFail();
  const [ch, setCh] = useState<Channel | null>(null);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  useEffect(() => {
    call((api) => api.GET('/messaging/channel')).then(setCh, fail);
  }, [call, fail]);
  if (!ch) return <Skeleton height={200} />;
  const run = async (key: string, fn: () => Promise<unknown>) => {
    setBusy(key);
    try {
      await fn();
      overlay.closeAfterSave();
    } catch (e) {
      fail(e);
      setBusy(null);
    }
  };
  const connected = ch.status === 'connected';
  return (
    <section className="msg-section" aria-label={t('messaging.settings.section.canal')}>
      <div className="conv-card">
        <p className="conv-card__title">
          {ch.mode === 'own'
            ? t('messaging.channel.ownMeta')
            : ch.mode === 'platform'
              ? t('messaging.channel.viaPlatform')
              : t('messaging.channel.none')}{' '}
          {ch.status && (
            <Pill size="sm" tone={connected ? 'ok' : ch.status === 'error' ? 'err' : 'warn'}>
              {t(`messaging.channel.status.${ch.status}`)}
            </Pill>
          )}
        </p>
        {ch.displayPhoneNumber && (
          <p>
            {ch.displayPhoneNumber}
            {ch.verifiedName ? ` · ${ch.verifiedName}` : ''}
          </p>
        )}
        {ch.mode === 'platform' && ch.startLink && (
          <p className="conv-card__muted">
            {t('messaging.channel.startLink')} <code className="msg-code">{ch.startLink}</code>
          </p>
        )}
        {ch.lastError && <p className="inbox-error">{ch.lastError}</p>}
        <p className="conv-card__muted">
          {ch.mode === 'own' ? t('messaging.side.costOwn') : t('messaging.side.costPlatform')}
        </p>
      </div>
      {ch.candidateNumbers.length > 1 && ch.status === 'pending' && canManage && (
        <div className="conv-card">
          <p>{t('messaging.channel.pickNumber')}</p>
          {ch.candidateNumbers.map((n) => (
            <Button
              key={n.id}
              variant="ghost"
              loading={busy === n.id}
              onClick={() =>
                void run(n.id, () =>
                  call((api) => api.POST('/messaging/channel/number', { body: { phoneNumberId: n.id } })),
                )
              }
            >
              {n.display}
              {n.name ? ` · ${n.name}` : ''}
            </Button>
          ))}
        </div>
      )}
      {canManage && (
        <div className="msg-actions">
          <Button
            variant={ch.mode === 'platform' && connected ? 'ghost' : 'primary'}
            disabled={!ch.platformAvailable || (ch.mode === 'platform' && connected)}
            loading={busy === 'platform'}
            onClick={() =>
              void run('platform', () => call((api) => api.POST('/messaging/channel/platform', { body: {} })))
            }
          >
            {t('messaging.channel.usePlatform')}
          </Button>
          <Button
            variant="nacre"
            disabled={!ch.embeddedSignupAvailable}
            loading={busy === 'own'}
            onClick={() => {
              setBusy('own');
              call((api) => api.POST('/messaging/channel/embedded-signup', { body: {} })).then(
                (r) => window.location.assign(r.url),
                (e: unknown) => {
                  fail(e);
                  setBusy(null);
                },
              );
            }}
          >
            {t('messaging.channel.connectOwn')}
          </Button>
          {!ch.platformAvailable && (
            <p className="conv-card__muted">{t('messaging.channel.platformUnavailable')}</p>
          )}
          {!ch.embeddedSignupAvailable && (
            <p className="conv-card__muted">{t('messaging.channel.ownUnavailable')}</p>
          )}
        </div>
      )}
      {canManage && ch.status && ch.status !== 'disconnected' && (
        <div className="msg-danger">
          <Field label={t('messaging.channel.disconnectReason')} hint={t('common.reasonHint')}>
            <TextInput value={reason} onChange={(e) => setReason(e.target.value)} />
          </Field>
          <Button
            variant="danger"
            disabled={reason.trim().length < 3}
            loading={busy === 'off'}
            onClick={() =>
              void run('off', () =>
                call((api) => api.POST('/messaging/channel/disconnect', { body: { reason: reason.trim() } })),
              )
            }
          >
            {t('messaging.channel.disconnect')}
          </Button>
        </div>
      )}
    </section>
  );
}

// ── Owners, SLA, hours and automations (one form) ──────────────────────────────────
type Form = Omit<Settings, 'defaultAssignee' | 'escalationUsers' | 'updatedAt'> & {
  defaultAssigneeId: string | null;
  escalationUserIds: string[];
};

function SettingsForm({
  section,
  canManage,
}: {
  section: 'atendimento' | 'horarios' | 'automacoes';
  canManage: boolean;
}) {
  const { t } = useApp();
  const { call } = useApi();
  const overlay = useOverlay();
  const fail = useFail();
  const [form, setForm] = useState<Form | null>(null);
  const [people, setPeople] = useState<Person[]>([]);
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    call((api) => api.GET('/messaging/settings')).then(
      ({ defaultAssignee, escalationUsers, updatedAt: _u, ...s }) =>
        setForm({
          ...s,
          defaultAssigneeId: defaultAssignee?.id ?? null,
          escalationUserIds: escalationUsers.map((u) => u.id),
        } as Form),
      fail,
    );
    call((api) => api.GET('/messaging/assignees')).then(
      (r) => setPeople(r.items),
      () => setPeople([]),
    );
  }, [call, fail]);
  if (!form) return <Skeleton height={240} />;
  const set = <K extends keyof Form>(k: K, v: Form[K]) => setForm((f) => (f ? { ...f, [k]: v } : f));
  const save = async () => {
    setSaving(true);
    try {
      await call((api) =>
        api.PATCH('/messaging/settings', {
          body: {
            assignmentMode: form.assignmentMode,
            defaultAssigneeId: form.defaultAssigneeId,
            slaFirstResponseMinutes: form.slaFirstResponseMinutes,
            slaEscalationMinutes: form.slaEscalationMinutes,
            escalationUserIds: form.escalationUserIds,
            openingHours: form.openingHours,
            autoDraft: form.autoDraft,
            outsideHoursAckEnabled: form.outsideHoursAckEnabled,
            outsideHoursAckText: form.outsideHoursAckText,
            faqs: form.faqs,
            emergencyPhone: form.emergencyPhone || null,
            addressText: form.addressText || null,
            emailFallback: form.emailFallback,
            portalFallback: form.portalFallback,
          },
        }),
      );
      overlay.closeAfterSave();
    } catch (e) {
      fail(e);
      setSaving(false);
    }
  };
  return (
    <section className="msg-section">
      <fieldset className="msg-fieldset" disabled={!canManage}>
        {section === 'atendimento' && (
          <>
            <Field
              label={t('messaging.settings.assignment')}
              hint={t(`messaging.settings.assignment.${form.assignmentMode}.hint`)}
            >
              <SegmentedControl
                aria-label={t('messaging.settings.assignment')}
                value={form.assignmentMode}
                onValueChange={(v) => set('assignmentMode', v)}
                options={(['manual', 'round_robin', 'default_user'] as const).map((v) => ({
                  value: v,
                  label: t(`messaging.settings.assignment.${v}`),
                }))}
              />
            </Field>
            {form.assignmentMode === 'default_user' && (
              <Field label={t('messaging.settings.defaultAssignee')}>
                <Select
                  value={form.defaultAssigneeId ?? ''}
                  onValueChange={(v) => set('defaultAssigneeId', v)}
                  options={people.map((p) => ({ value: p.id, label: p.name }))}
                />
              </Field>
            )}
            <div className="msg-grid2">
              <Field label={t('messaging.settings.slaFirst')} hint={t('messaging.settings.minutes')}>
                <NumberInput
                  value={form.slaFirstResponseMinutes}
                  min={1}
                  max={1440}
                  onValueChange={(v) => set('slaFirstResponseMinutes', v ?? 15)}
                />
              </Field>
              <Field label={t('messaging.settings.slaEscalation')} hint={t('messaging.settings.minutes')}>
                <NumberInput
                  value={form.slaEscalationMinutes}
                  min={1}
                  max={1440}
                  onValueChange={(v) => set('slaEscalationMinutes', v ?? 30)}
                />
              </Field>
            </div>
            <Field
              label={t('messaging.settings.escalationUsers')}
              hint={t('messaging.settings.escalationUsersHint')}
            >
              <div className="msg-checks">
                {people.map((p) => (
                  <Checkbox
                    key={p.id}
                    label={p.name}
                    checked={form.escalationUserIds.includes(p.id)}
                    onCheckedChange={(on) =>
                      set(
                        'escalationUserIds',
                        on
                          ? [...form.escalationUserIds, p.id]
                          : form.escalationUserIds.filter((x) => x !== p.id),
                      )
                    }
                  />
                ))}
              </div>
            </Field>
            <ToggleRow
              label={t('messaging.settings.emailFallback')}
              checked={form.emailFallback}
              onCheckedChange={(v) => set('emailFallback', v)}
            />
            <ToggleRow
              label={t('messaging.settings.portalFallback')}
              checked={form.portalFallback}
              onCheckedChange={(v) => set('portalFallback', v)}
            />
          </>
        )}
        {section === 'horarios' && (
          <div className="msg-hours">
            <p className="conv-card__muted">{t('messaging.settings.hoursHint')}</p>
            {DAYS.map((d) => {
              const range = form.openingHours[d]?.[0] ?? null;
              return (
                <div key={d} className="msg-hours__row">
                  <Toggle
                    aria-label={t(`messaging.day.${d}`)}
                    checked={!!range}
                    onCheckedChange={(on) =>
                      set('openingHours', { ...form.openingHours, [d]: on ? [['08:00', '18:00']] : [] })
                    }
                  />
                  <span className="msg-hours__day">{t(`messaging.day.${d}`)}</span>
                  {range ? (
                    <>
                      <TextInput
                        aria-label={t('messaging.settings.opens')}
                        inputMode="numeric"
                        value={range[0]}
                        onChange={(e) =>
                          set('openingHours', { ...form.openingHours, [d]: [[e.target.value, range[1]]] })
                        }
                      />
                      <span aria-hidden>–</span>
                      <TextInput
                        aria-label={t('messaging.settings.closes')}
                        inputMode="numeric"
                        value={range[1]}
                        onChange={(e) =>
                          set('openingHours', { ...form.openingHours, [d]: [[range[0], e.target.value]] })
                        }
                      />
                    </>
                  ) : (
                    <span className="conv-card__muted">{t('messaging.settings.closed')}</span>
                  )}
                </div>
              );
            })}
          </div>
        )}
        {section === 'automacoes' && (
          <>
            <p className="conv-card__muted">{t('messaging.settings.automationsIntro')}</p>
            <ToggleRow
              label={t('messaging.settings.autoDraft')}
              description={t('messaging.settings.autoDraftHint')}
              checked={form.autoDraft}
              onCheckedChange={(v) => set('autoDraft', v)}
            />
            <ToggleRow
              label={t('messaging.settings.outsideHours')}
              description={t('messaging.settings.outsideHoursHint')}
              checked={form.outsideHoursAckEnabled}
              onCheckedChange={(v) => set('outsideHoursAckEnabled', v)}
            />
            {form.outsideHoursAckEnabled && (
              <Field label={t('messaging.settings.outsideHoursText')}>
                <Textarea
                  autoGrow
                  value={form.outsideHoursAckText ?? ''}
                  onChange={(e) => set('outsideHoursAckText', e.target.value)}
                />
              </Field>
            )}
            <div className="msg-grid2">
              <Field
                label={t('messaging.settings.emergencyPhone')}
                hint={t('messaging.settings.emergencyPhoneHint')}
              >
                <TextInput
                  inputMode="tel"
                  value={form.emergencyPhone ?? ''}
                  onChange={(e) => set('emergencyPhone', e.target.value)}
                />
              </Field>
              <Field label={t('messaging.settings.address')}>
                <TextInput
                  value={form.addressText ?? ''}
                  onChange={(e) => set('addressText', e.target.value)}
                />
              </Field>
            </div>
            <Eyebrow>{t('messaging.settings.faqs')}</Eyebrow>
            <p className="conv-card__muted">{t('messaging.settings.faqsHint')}</p>
            {form.faqs.map((f, i) => (
              <div key={i} className="conv-card msg-faq">
                <Field label={t('messaging.settings.faqQuestion')}>
                  <TextInput
                    value={f.question}
                    onChange={(e) =>
                      set(
                        'faqs',
                        form.faqs.map((x, j) => (j === i ? { ...x, question: e.target.value } : x)),
                      )
                    }
                  />
                </Field>
                <Field label={t('messaging.settings.faqAnswer')}>
                  <Textarea
                    autoGrow
                    value={f.answer}
                    onChange={(e) =>
                      set(
                        'faqs',
                        form.faqs.map((x, j) => (j === i ? { ...x, answer: e.target.value } : x)),
                      )
                    }
                  />
                </Field>
                <Field
                  label={t('messaging.settings.faqKeywords')}
                  hint={t('messaging.settings.faqKeywordsHint')}
                >
                  <TextInput
                    value={f.keywords.join(', ')}
                    onChange={(e) =>
                      set(
                        'faqs',
                        form.faqs.map((x, j) =>
                          j === i
                            ? {
                                ...x,
                                keywords: e.target.value
                                  .split(',')
                                  .map((k) => k.trim())
                                  .filter(Boolean),
                              }
                            : x,
                        ),
                      )
                    }
                  />
                </Field>
                <ToggleRow
                  label={t('messaging.settings.faqAuto')}
                  checked={f.autoAnswer}
                  onCheckedChange={(v) =>
                    set(
                      'faqs',
                      form.faqs.map((x, j) => (j === i ? { ...x, autoAnswer: v } : x)),
                    )
                  }
                />
                <Button
                  variant="quiet"
                  size="sm"
                  onClick={() =>
                    set(
                      'faqs',
                      form.faqs.filter((_, j) => j !== i),
                    )
                  }
                >
                  {t('messaging.settings.faqRemove')}
                </Button>
              </div>
            ))}
            <Button
              variant="ghost"
              size="sm"
              onClick={() =>
                set('faqs', [
                  ...form.faqs,
                  {
                    id: `faq_${Date.now().toString(36)}`,
                    question: '',
                    answer: '',
                    keywords: [],
                    autoAnswer: false,
                  },
                ])
              }
            >
              {t('messaging.settings.faqAdd')}
            </Button>
          </>
        )}
      </fieldset>
      {canManage && (
        <div className="overlay-form__actions">
          <Button loading={saving} onClick={() => void save()}>
            {t('common.save')}
          </Button>
        </div>
      )}
    </section>
  );
}

// ── Templates ────────────────────────────────────────────────────────────────────
function TemplatesSection({ canManage }: { canManage: boolean }) {
  const { t } = useApp();
  const { call } = useApi();
  const overlay = useOverlay();
  const toast = useToast();
  const fail = useFail();
  const params = useSearchParams();
  const focus = params.get('modelo');
  const [items, setItems] = useState<Template[] | null>(null);
  const [draft, setDraft] = useState({
    key: '',
    name: '',
    language: 'pt_BR',
    category: 'utility' as 'utility' | 'marketing' | 'authentication',
    bodyText: '',
  });
  const [busy, setBusy] = useState<string | null>(null);
  const load = useCallback(
    () =>
      call((api) => api.GET('/messaging/templates', { params: { query: {} } })).then(
        (r) => setItems(r.items),
        fail,
      ),
    [call, fail],
  );
  useEffect(() => void load(), [load]);
  return (
    <section className="msg-section">
      <p className="conv-card__muted">{t('messaging.templates.intro')}</p>
      {items === null ? (
        <Skeleton height={120} />
      ) : items.length === 0 ? (
        <EmptyState title={t('messaging.templates.empty')} />
      ) : (
        <ul className="msg-list">
          {items.map((x) => (
            <li
              key={x.id}
              className="conv-card"
              data-focus={focus === x.id || undefined}
              id={`modelo-${x.id}`}
            >
              <p className="conv-card__title">
                {x.name} · {x.language}{' '}
                <Pill
                  size="sm"
                  tone={
                    x.status === 'approved'
                      ? 'ok'
                      : x.status === 'rejected' || x.status === 'disabled'
                        ? 'err'
                        : 'warn'
                  }
                >
                  {t(`messaging.templates.status.${x.status}`)}
                </Pill>{' '}
                <Pill size="sm" tone="line">
                  {t(`messaging.templates.category.${x.category}`)}
                </Pill>
              </p>
              <p>{x.bodyText}</p>
              {x.rejectionReason && <p className="inbox-error">{x.rejectionReason}</p>}
              {canManage && (x.status === 'draft' || x.status === 'rejected') && x.owner === 'clinic' && (
                <Button
                  size="sm"
                  loading={busy === x.id}
                  onClick={() => {
                    setBusy(x.id);
                    call((api) =>
                      api.POST('/messaging/templates/{templateId}/submit', {
                        params: { path: { templateId: x.id } },
                        body: {},
                      }),
                    ).then(
                      () => overlay.closeAfterSave(t('messaging.templates.submitted')),
                      (e: unknown) => {
                        fail(e);
                        setBusy(null);
                      },
                    );
                  }}
                >
                  {t('messaging.templates.submit')}
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
      {canManage && (
        <>
          <Button
            variant="ghost"
            size="sm"
            loading={busy === 'sync'}
            onClick={() => {
              setBusy('sync');
              call((api) => api.POST('/messaging/templates/sync', { body: {} })).then(
                (r) => {
                  setItems(r.items);
                  toast.success(t('messaging.templates.synced', { n: r.updated + r.created }));
                  setBusy(null);
                },
                (e: unknown) => {
                  fail(e);
                  setBusy(null);
                },
              );
            }}
          >
            {t('messaging.templates.sync')}
          </Button>
          <div className="conv-card">
            <Eyebrow>{t('messaging.templates.new')}</Eyebrow>
            <div className="msg-grid2">
              <Field label={t('messaging.templates.key')} hint={t('messaging.templates.keyHint')}>
                <TextInput value={draft.key} onChange={(e) => setDraft({ ...draft, key: e.target.value })} />
              </Field>
              <Field label={t('messaging.templates.name')} hint={t('messaging.templates.nameHint')}>
                <TextInput
                  value={draft.name}
                  onChange={(e) => setDraft({ ...draft, name: e.target.value })}
                />
              </Field>
              <Field label={t('messaging.templates.language')}>
                <Select
                  value={draft.language}
                  onValueChange={(v) => setDraft({ ...draft, language: v })}
                  options={[
                    { value: 'pt_BR', label: 'Português (Brasil)' },
                    { value: 'en', label: 'English' },
                    { value: 'es', label: 'Español' },
                  ]}
                />
              </Field>
              <Field label={t('messaging.templates.categoryLabel')}>
                <Select
                  value={draft.category}
                  onValueChange={(v) => setDraft({ ...draft, category: v })}
                  options={(['utility', 'marketing', 'authentication'] as const).map((c) => ({
                    value: c,
                    label: t(`messaging.templates.category.${c}`),
                  }))}
                />
              </Field>
            </div>
            <Field label={t('messaging.templates.body')} hint={t('messaging.templates.bodyHint')}>
              <Textarea
                autoGrow
                value={draft.bodyText}
                onChange={(e) => setDraft({ ...draft, bodyText: e.target.value })}
              />
            </Field>
            <Button
              loading={busy === 'new'}
              disabled={!draft.key || !draft.name || !draft.bodyText}
              onClick={() => {
                setBusy('new');
                call((api) => api.POST('/messaging/templates', { body: { ...draft, submit: true } })).then(
                  () => overlay.closeAfterSave(t('messaging.templates.submitted')),
                  (e: unknown) => {
                    fail(e);
                    setBusy(null);
                  },
                );
              }}
            >
              {t('messaging.templates.create')}
            </Button>
          </div>
        </>
      )}
    </section>
  );
}

// ── Quick replies ────────────────────────────────────────────────────────────────
function QuickRepliesSection({ canManage }: { canManage: boolean }) {
  const { t } = useApp();
  const { call } = useApi();
  const overlay = useOverlay();
  const fail = useFail();
  const [items, setItems] = useState<QuickReply[] | null>(null);
  const [draft, setDraft] = useState({ title: '', body: '' });
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    call((api) => api.GET('/messaging/quick-replies', { params: { query: {} } })).then(
      (r) => setItems(r.items),
      fail,
    );
  }, [call, fail]);
  const run = (fn: () => Promise<unknown>) => {
    setBusy(true);
    fn().then(
      () => overlay.closeAfterSave(),
      (e: unknown) => {
        fail(e);
        setBusy(false);
      },
    );
  };
  return (
    <section className="msg-section">
      {items === null ? (
        <Skeleton height={120} />
      ) : items.length === 0 ? (
        <EmptyState title={t('messaging.quick.empty')} />
      ) : (
        <ul className="msg-list">
          {items.map((q) => (
            <li key={q.id} className="conv-card">
              <p className="conv-card__title">{q.title}</p>
              <p>{q.body}</p>
              {canManage && (
                <Button
                  size="sm"
                  variant="quiet"
                  disabled={busy}
                  onClick={() =>
                    run(() =>
                      call((api) =>
                        api.POST('/messaging/quick-replies/{quickReplyId}/archive', {
                          params: { path: { quickReplyId: q.id } },
                          body: { archived: true },
                        }),
                      ),
                    )
                  }
                >
                  {t('messaging.quick.archive')}
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
      {canManage && (
        <div className="conv-card">
          <Eyebrow>{t('messaging.quick.new')}</Eyebrow>
          <Field label={t('messaging.quick.title')}>
            <TextInput
              value={draft.title}
              maxLength={60}
              onChange={(e) => setDraft({ ...draft, title: e.target.value })}
            />
          </Field>
          <Field label={t('messaging.quick.body')}>
            <Textarea
              autoGrow
              value={draft.body}
              onChange={(e) => setDraft({ ...draft, body: e.target.value })}
            />
          </Field>
          <Button
            loading={busy}
            disabled={!draft.title.trim() || !draft.body.trim()}
            onClick={() =>
              run(() =>
                call((api) =>
                  api.POST('/messaging/quick-replies', {
                    body: { title: draft.title.trim(), body: draft.body.trim() },
                  }),
                ),
              )
            }
          >
            {t('messaging.quick.create')}
          </Button>
        </div>
      )}
    </section>
  );
}
