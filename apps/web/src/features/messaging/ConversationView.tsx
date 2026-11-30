'use client';

import { ApiError } from '@af/sdk';
import {
  Avatar,
  Button,
  ChatBubble,
  EmptyState,
  Eyebrow,
  Field,
  Icon,
  Pill,
  SegmentedControl,
  Select,
  Skeleton,
  Textarea,
  TextInput,
  useToast,
} from '@af/ui';
import { ArrowLeft, Sparkle, Warning } from '@phosphor-icons/react';
import Link from 'next/link';
import { usePathname, useSearchParams } from 'next/navigation';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useApi } from '@/lib/api/client';
import { useApp } from '@/lib/app-context';
import { useChannel } from '@/lib/realtime';
import {
  displayName,
  type ConversationDetail,
  type MessageItem,
  type QuickReply,
  type Suggestion,
  type Template,
} from './types';
import { useRelativeTime, useWaited } from './useRelativeTime';

type Mode = 'reply' | 'note';

/** One conversation (screen 10, centre and right columns). Nothing reaches the patient without a person's click. */
export function ConversationView({ conversationId }: { conversationId: string }) {
  const { t, selection } = useApp();
  const { call } = useApi();
  const toast = useToast();
  const params = useSearchParams();
  const back = `/mensagens${params.toString() ? `?${params.toString()}` : ''}`;
  const [detail, setDetail] = useState<ConversationDetail | null>(null);
  const [messages, setMessages] = useState<MessageItem[] | null>(null);
  const [older, setOlder] = useState<string | null>(null);
  const [suggestion, setSuggestion] = useState<Suggestion | null>(null);
  const [quick, setQuick] = useState<QuickReply[]>([]);
  const [templates, setTemplates] = useState<Template[]>([]);
  const [missing, setMissing] = useState(false);
  const [mode, setMode] = useState<Mode>('reply');
  const [text, setText] = useState('');
  const [editing, setEditing] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [template, setTemplate] = useState<{ key: string; params: string[] } | null>(null);
  const endRef = useRef<HTMLDivElement>(null);
  const when = useRelativeTime();
  const waited = useWaited();

  const fail = useCallback(
    (e: unknown) => toast.error(e instanceof ApiError ? e.message : t('messaging.error.generic')),
    [toast, t],
  );

  const load = useCallback(
    () =>
      Promise.all([
        call((api) =>
          api.GET('/messaging/conversations/{conversationId}', { params: { path: { conversationId } } }),
        ),
        call((api) =>
          api.GET('/messaging/conversations/{conversationId}/messages', {
            params: { path: { conversationId }, query: { limit: 60 } },
          }),
        ),
      ])
        .then(async ([d, m]) => {
          const s = d.can.suggest
            ? (
                await call((api) =>
                  api.GET('/messaging/conversations/{conversationId}/suggestion', {
                    params: { path: { conversationId } },
                  }),
                )
              ).suggestion
            : null;
          if (d.unreadCount > 0)
            await call((api) =>
              api.POST('/messaging/conversations/{conversationId}/read', {
                params: { path: { conversationId } },
                body: {},
              }),
            ).catch(() => undefined);
          return { d, m, s };
        })
        .then(
          ({ d, m, s }) => {
            setDetail(d);
            setMessages([...m.items].reverse());
            setOlder(m.nextCursor);
            setSuggestion(s);
          },
          (e: unknown) => {
            if (e instanceof ApiError && (e.status === 404 || e.status === 403)) setMissing(true);
            else fail(e);
          },
        ),
    [call, conversationId, fail],
  );

  // Also when an overlay over this conversation closes (assign…): show what it changed.
  const pathname = usePathname();
  const own = pathname === `/mensagens/${conversationId}`;
  const loadedOnce = useRef(false);
  useEffect(() => {
    if (!own && loadedOnce.current) return;
    loadedOnce.current = true;
    void load();
  }, [load, own]);

  useEffect(() => {
    call((api) => api.GET('/messaging/quick-replies', { params: { query: {} } })).then(
      (r) => setQuick(r.items),
      () => setQuick([]),
    );
  }, [call]);

  useEffect(() => {
    if (detail && !detail.window.open && detail.channel !== 'portal') {
      call((api) => api.GET('/messaging/templates', { params: { query: { status: 'approved' } } })).then(
        (r) => setTemplates(r.items),
        () => setTemplates([]),
      );
    }
  }, [call, detail]);

  useEffect(() => {
    endRef.current?.scrollIntoView({ block: 'end' });
  }, [messages?.length]);

  useChannel(
    selection.orgId && detail
      ? `record:${selection.orgId}:${detail.clinicId}:conversation:${conversationId}`
      : null,
    () => void load(),
  );

  const send = async () => {
    const body = text.trim();
    if (!body && !template) return;
    setBusy('send');
    try {
      if (mode === 'note') {
        await call((api) =>
          api.POST('/messaging/conversations/{conversationId}/notes', {
            params: { path: { conversationId } },
            body: { text: body },
          }),
        );
      } else if (editing) {
        await call((api) =>
          api.POST('/messaging/suggestions/{suggestionId}/send', {
            params: { path: { suggestionId: editing } },
            body: { text: body },
          }),
        );
        setEditing(null);
      } else if (template) {
        await call((api) =>
          api.POST('/messaging/conversations/{conversationId}/messages', {
            params: { path: { conversationId } },
            body: { template },
          }),
        );
        setTemplate(null);
      } else {
        await call((api) =>
          api.POST('/messaging/conversations/{conversationId}/messages', {
            params: { path: { conversationId } },
            body: { text: body },
          }),
        );
      }
      setText('');
      await load();
    } catch (e) {
      fail(e);
    } finally {
      setBusy(null);
    }
  };

  const act = async (key: string, fn: () => Promise<unknown>, done?: string) => {
    setBusy(key);
    try {
      await fn();
      if (done) toast.success(done);
      await load();
    } catch (e) {
      fail(e);
    } finally {
      setBusy(null);
    }
  };

  const chosenTemplate = useMemo(
    () => templates.find((x) => x.key === template?.key) ?? null,
    [templates, template],
  );

  if (missing) {
    return (
      <div className="conv conv--empty">
        <EmptyState
          size="roomy"
          title={t('messaging.conversation.notFound')}
          action={<Button href={back}>{t('messaging.conversation.backToList')}</Button>}
        />
      </div>
    );
  }
  if (!detail || !messages) {
    return (
      <div className="conv" aria-busy="true">
        <Skeleton height={56} />
        <Skeleton height={220} />
      </div>
    );
  }
  const name = displayName(detail);
  const channelLabel =
    detail.channel === 'whatsapp_own'
      ? t('messaging.channel.own')
      : detail.channel === 'whatsapp_platform'
        ? t('messaging.channel.platform')
        : t('messaging.channel.portal');
  const closedWindow = !detail.window.open && detail.channel !== 'portal';

  return (
    <div className="conv">
      <header className="conv-head">
        <Link
          href={back}
          scroll={false}
          className="af-btn af-btn--quiet af-btn--sm conv-back"
          aria-label={t('messaging.conversation.backToList')}
        >
          <Icon icon={ArrowLeft} />
        </Link>
        <Avatar name={name} size="md" />
        <div className="conv-head__who">
          <h2 className="conv-head__name">{name}</h2>
          <p className="conv-head__meta">
            {channelLabel}
            {detail.contactPhone
              ? ` · ${detail.contactPhone}`
              : detail.contact.phoneHint
                ? ` · ${detail.contact.phoneHint}`
                : ''}
          </p>
        </div>
        <div className="conv-head__actions">
          <Pill tone={detail.channelInfo.billedByPlatform ? 'line' : 'ink'} size="sm">
            {detail.channelInfo.billedByPlatform
              ? t('messaging.channel.viaPlatform')
              : detail.channelInfo.mode === 'own'
                ? t('messaging.channel.ownMeta')
                : t('messaging.channel.portalShort')}
          </Pill>
          {(detail.can.assign || detail.can.reply) && (
            <Button
              href={`/mensagens/${conversationId}/atribuir${params.toString() ? `?${params.toString()}` : ''}`}
              variant="ghost"
              size="sm"
            >
              {detail.assignedTo
                ? t('messaging.assign.change', { name: detail.assignedTo.name })
                : t('messaging.assign.open')}
            </Button>
          )}
          {detail.can.manage && detail.status === 'open' && (
            <Button
              variant="quiet"
              size="sm"
              loading={busy === 'close'}
              onClick={() => {
                const reason = detail.awaitingSince ? window.prompt(t('messaging.close.reasonPrompt')) : null;
                if (detail.awaitingSince && !reason) return;
                void act(
                  'close',
                  () =>
                    call((api) =>
                      api.POST('/messaging/conversations/{conversationId}/close', {
                        params: { path: { conversationId } },
                        body: reason ? { reason } : {},
                      }),
                    ),
                  t('messaging.close.done'),
                );
              }}
            >
              {t('messaging.close.action')}
            </Button>
          )}
          {detail.can.manage && detail.status === 'closed' && (
            <Button
              variant="quiet"
              size="sm"
              loading={busy === 'reopen'}
              onClick={() =>
                void act('reopen', () =>
                  call((api) =>
                    api.POST('/messaging/conversations/{conversationId}/reopen', {
                      params: { path: { conversationId } },
                      body: {},
                    }),
                  ),
                )
              }
            >
              {t('messaging.reopen.action')}
            </Button>
          )}
        </div>
      </header>

      <div className="conv-body">
        <div className="conv-thread" aria-live="polite">
          {older && (
            <Button
              variant="ghost"
              size="sm"
              onClick={() =>
                void call((api) =>
                  api.GET('/messaging/conversations/{conversationId}/messages', {
                    params: { path: { conversationId }, query: { limit: 60, cursor: older } },
                  }),
                ).then((r) => {
                  setMessages((m) => [...[...r.items].reverse(), ...(m ?? [])]);
                  setOlder(r.nextCursor);
                }, fail)
              }
            >
              {t('messaging.thread.older')}
            </Button>
          )}
          {detail.firstContact && (
            <p className="conv-banner conv-banner--warn" role="note">
              <Icon icon={Warning} /> {t('messaging.firstContact.banner')}
            </p>
          )}
          {messages.map((m) => (
            <MessageRow key={m.id} m={m} when={when} />
          ))}
          {suggestion && detail.can.suggest && (
            <section className="conv-suggestion" aria-label={t('messaging.suggestion.label')}>
              <Eyebrow>
                <Icon icon={Sparkle} /> {t('messaging.suggestion.label')}
              </Eyebrow>
              <p className="conv-suggestion__text">{suggestion.text}</p>
              {suggestion.proposals.length > 0 && (
                <ul className="conv-proposals">
                  {suggestion.proposals.map((p) => (
                    <li key={p.id} className="conv-proposal" data-status={p.status}>
                      <span className="conv-proposal__summary">{p.summary}</span>
                      {p.effects.length > 0 && (
                        <span className="conv-proposal__effects">{p.effects.join(' · ')}</span>
                      )}
                      <span className="conv-proposal__why">{p.rationale}</span>
                      {p.status === 'pending' ? (
                        <span className="conv-proposal__actions">
                          <Button
                            size="sm"
                            loading={busy === `p:${p.id}`}
                            onClick={() =>
                              void act(
                                `p:${p.id}`,
                                () =>
                                  call((api) =>
                                    api.POST('/messaging/suggestions/{suggestionId}/proposals/{proposalId}', {
                                      params: { path: { suggestionId: suggestion.id, proposalId: p.id } },
                                      body: { decision: 'confirm' },
                                    }),
                                  ),
                                t('messaging.proposal.confirmed'),
                              )
                            }
                          >
                            {t('messaging.proposal.confirm')}
                          </Button>
                          <Button
                            size="sm"
                            variant="quiet"
                            onClick={() =>
                              void act(`p:${p.id}`, () =>
                                call((api) =>
                                  api.POST('/messaging/suggestions/{suggestionId}/proposals/{proposalId}', {
                                    params: { path: { suggestionId: suggestion.id, proposalId: p.id } },
                                    body: { decision: 'reject' },
                                  }),
                                ),
                              )
                            }
                          >
                            {t('messaging.proposal.reject')}
                          </Button>
                        </span>
                      ) : (
                        <Pill
                          size="sm"
                          tone={p.status === 'executed' ? 'ok' : p.status === 'failed' ? 'err' : 'line'}
                        >
                          {t(`messaging.proposal.status.${p.status}`)}
                        </Pill>
                      )}
                    </li>
                  ))}
                </ul>
              )}
              <div className="conv-suggestion__actions">
                {detail.can.reply && (
                  <Button
                    size="sm"
                    loading={busy === 'sugsend'}
                    onClick={() =>
                      void act(
                        'sugsend',
                        () =>
                          call((api) =>
                            api.POST('/messaging/suggestions/{suggestionId}/send', {
                              params: { path: { suggestionId: suggestion.id } },
                              body: {},
                            }),
                          ),
                        t('messaging.sent'),
                      )
                    }
                  >
                    {t('messaging.suggestion.send')}
                  </Button>
                )}
                {detail.can.reply && (
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => {
                      setMode('reply');
                      setText(suggestion.text ?? '');
                      setEditing(suggestion.id);
                    }}
                  >
                    {t('messaging.suggestion.edit')}
                  </Button>
                )}
                <Button
                  size="sm"
                  variant="ghost"
                  loading={busy === 'again'}
                  onClick={() =>
                    void act('again', () =>
                      call((api) =>
                        api.POST('/messaging/conversations/{conversationId}/suggestions', {
                          params: { path: { conversationId } },
                          body: {},
                        }),
                      ),
                    )
                  }
                >
                  {t('messaging.suggestion.another')}
                </Button>
                <Button
                  size="sm"
                  variant="quiet"
                  onClick={() =>
                    void act('dismiss', () =>
                      call((api) =>
                        api.POST('/messaging/suggestions/{suggestionId}/dismiss', {
                          params: { path: { suggestionId: suggestion.id } },
                          body: {},
                        }),
                      ),
                    )
                  }
                >
                  {t('messaging.suggestion.dismiss')}
                </Button>
                <span className="conv-suggestion__note">{t('messaging.suggestion.approve')}</span>
              </div>
            </section>
          )}
          <div ref={endRef} />
        </div>

        <aside className="conv-side" aria-label={t('messaging.side.label')}>
          <PatientCard detail={detail} onChanged={() => void load()} />
          {detail.care && (
            <div className="conv-card">
              <Eyebrow>{t('messaging.side.care')}</Eyebrow>
              <p>{t('messaging.side.careDay', { day: detail.care.day ?? 0 })}</p>
              <Button href={`/cuidados/${detail.care.planId}`} size="sm" variant="ghost">
                {t('messaging.side.careOpen')}
              </Button>
            </div>
          )}
          {detail.awaitingSince && (
            <div className="conv-card conv-card--warn">
              <Eyebrow>{t('messaging.side.waiting')}</Eyebrow>
              <p>{t('messaging.side.waitingFor', { since: waited(detail.awaitingSince) })}</p>
              {detail.escalationLevel > 0 && (
                <p>{t('messaging.side.escalated', { level: detail.escalationLevel })}</p>
              )}
            </div>
          )}
          <div className="conv-card">
            <Eyebrow>{t('messaging.side.automations')}</Eyebrow>
            <p className="conv-card__muted">{t('messaging.side.automationsBody')}</p>
            <Link href={`/mensagens/configuracoes?secao=automacoes`} scroll={false}>
              {t('messaging.side.automationsLink')}
            </Link>
          </div>
          <div className="conv-card">
            <Eyebrow>{t('messaging.side.cost')}</Eyebrow>
            <p className="conv-card__muted">{t('messaging.side.costOwn')}</p>
            <p className="conv-card__muted">{t('messaging.side.costPlatform')}</p>
          </div>
        </aside>
      </div>

      {detail.can.reply || detail.can.note ? (
        <footer className="conv-compose">
          {closedWindow && mode === 'reply' && (
            <div className="conv-banner conv-banner--warn" role="note">
              <span>{t('messaging.window.closed')}</span>
              {templates.length > 0 ? (
                <Select
                  aria-label={t('messaging.window.template')}
                  placeholder={t('messaging.window.template')}
                  value={template?.key ?? ''}
                  options={templates.map((x) => ({ value: x.key, label: `${x.name} · ${x.language}` }))}
                  onValueChange={(key) => {
                    const tp = templates.find((x) => x.key === key);
                    setTemplate({ key, params: Array.from({ length: tp?.paramCount ?? 0 }, () => '') });
                  }}
                />
              ) : (
                <Link href="/mensagens/configuracoes?secao=modelos" scroll={false}>
                  {t('messaging.window.noTemplates')}
                </Link>
              )}
            </div>
          )}
          {template && chosenTemplate && (
            <div className="conv-template">
              <p className="conv-card__muted">{chosenTemplate.bodyText}</p>
              {template.params.map((v, i) => (
                <Field key={i} label={t('messaging.window.param', { n: i + 1 })}>
                  <TextInput
                    value={v}
                    onChange={(e) =>
                      setTemplate({
                        key: template.key,
                        params: template.params.map((x, j) => (j === i ? e.target.value : x)),
                      })
                    }
                  />
                </Field>
              ))}
            </div>
          )}
          <div className="conv-compose__row">
            {detail.can.note && (
              <SegmentedControl
                aria-label={t('messaging.compose.mode')}
                size="sm"
                value={mode}
                onValueChange={(v) => setMode(v as Mode)}
                options={[
                  ...(detail.can.reply ? [{ value: 'reply', label: t('messaging.compose.reply') }] : []),
                  { value: 'note', label: t('messaging.compose.note') },
                ]}
              />
            )}
            {mode === 'reply' && quick.length > 0 && !closedWindow && (
              <div className="conv-quick" role="group" aria-label={t('messaging.quick.label')}>
                {quick.map((q) => (
                  <button
                    key={q.id}
                    type="button"
                    className="inbox-chip"
                    onClick={() => setText((x) => (x ? `${x}\n${q.body}` : q.body))}
                  >
                    {q.title}
                  </button>
                ))}
              </div>
            )}
          </div>
          <div className="conv-compose__row conv-compose__input">
            <Textarea
              aria-label={
                mode === 'note' ? t('messaging.compose.notePlaceholder') : t('messaging.compose.placeholder')
              }
              placeholder={
                mode === 'note' ? t('messaging.compose.notePlaceholder') : t('messaging.compose.placeholder')
              }
              autoGrow
              maxRows={6}
              value={text}
              disabled={!!template}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) void send();
              }}
            />
            <Button
              loading={busy === 'send'}
              disabled={!text.trim() && !template}
              onClick={() => void send()}
            >
              {mode === 'note' ? t('messaging.compose.saveNote') : t('messaging.compose.send')}
            </Button>
          </div>
          {editing && <p className="conv-card__muted">{t('messaging.suggestion.editing')}</p>}
          {!suggestion && detail.can.suggest && mode === 'reply' && (
            <Button
              variant="quiet"
              size="sm"
              leadingIcon={<Icon icon={Sparkle} />}
              loading={busy === 'suggest'}
              onClick={() =>
                void act('suggest', () =>
                  call((api) =>
                    api.POST('/messaging/conversations/{conversationId}/suggestions', {
                      params: { path: { conversationId } },
                      body: {},
                    }),
                  ),
                )
              }
            >
              {t('messaging.suggestion.request')}
            </Button>
          )}
        </footer>
      ) : null}
    </div>
  );
}

function MessageRow({ m, when }: { m: MessageItem; when: (iso: string) => string }) {
  const { t } = useApp();
  if (m.kind === 'system') {
    const p = Object.fromEntries(Object.entries(m.systemParams).map(([k, v]) => [k, v ?? ''])) as Record<
      string,
      string | number
    >;
    return (
      <p className="conv-system">
        {t(`messaging.system.${m.systemCode ?? 'unknown'}` as never, p)} · {when(m.createdAt)}
      </p>
    );
  }
  if (m.kind === 'note') {
    return (
      <div className="conv-note" role="note">
        <span className="conv-note__label">{t('messaging.note.label', { name: m.author?.name ?? '' })}</span>
        <span>{m.text}</span>
      </div>
    );
  }
  const auto = m.direction === 'outbound' && m.authorType !== 'user';
  const media = m.media ? (
    m.media.url && m.media.kind === 'image' ? (
      // eslint-disable-next-line @next/next/no-img-element -- signed, short-lived URL of a scanned file
      <img src={m.media.url} alt={t('messaging.media.image')} className="conv-media" loading="lazy" />
    ) : m.media.url ? (
      <a href={m.media.url} target="_blank" rel="noreferrer">
        {t(`messaging.media.${m.media.kind ?? 'document'}` as never)}
      </a>
    ) : (
      <span className="conv-card__muted">
        {t(`messaging.media.status.${m.media.status ?? 'pending'}` as never)}
      </span>
    )
  ) : undefined;
  const status =
    m.status === 'read' || m.status === 'delivered' || m.status === 'sent' ? m.status : undefined;
  return (
    <div className="conv-msg" data-direction={m.direction}>
      <ChatBubble
        direction={m.direction === 'inbound' ? 'in' : auto ? 'ai' : 'out'}
        aiLabel={
          auto
            ? m.authorType === 'care_ai'
              ? t('messaging.auto.care')
              : m.authorType === 'auto_rule'
                ? t('messaging.auto.rule')
                : t('messaging.auto.system')
            : undefined
        }
        time={`${when(m.createdAt)}${m.channel !== 'whatsapp' && m.channel !== 'internal' ? ` · ${t(`messaging.via.${m.channel}` as never)}` : ''}`}
        status={status}
        media={media}
        author={m.direction === 'outbound' && m.author ? m.author.name : undefined}
      >
        {m.kind === 'template' ? (
          <span className="conv-card__muted">{t('messaging.preview.template')} </span>
        ) : null}
        {m.text}
      </ChatBubble>
      {m.status === 'failed' && (
        <p className="conv-failed" role="status">
          {t('messaging.failed', {
            reason: m.errorCode ? t(`messaging.reason.${m.errorCode}` as never) : '',
          })}
        </p>
      )}
      {(m.status === 'queued' || m.status === 'sending') && (
        <p className="conv-card__muted">{t('messaging.sending')}</p>
      )}
    </div>
  );
}

function PatientCard({ detail, onChanged }: { detail: ConversationDetail; onChanged: () => void }) {
  const { t, can } = useApp();
  const { call } = useApi();
  const toast = useToast();
  const [q, setQ] = useState('');
  const [found, setFound] = useState<{ id: string; name: string }[]>([]);
  if (detail.patient) {
    return (
      <div className="conv-card">
        <Eyebrow>{t('messaging.side.patient')}</Eyebrow>
        <p className="conv-card__title">{detail.patient.name}</p>
        <Link href={`/pacientes/${detail.patient.id}`}>{t('messaging.side.openPatient')}</Link>
      </div>
    );
  }
  return (
    <div className="conv-card">
      <Eyebrow>{t('messaging.side.contact')}</Eyebrow>
      <p className="conv-card__muted">{t('messaging.side.notPatient')}</p>
      {detail.can.manage && can('patients.patient.read') && (
        <>
          <TextInput
            aria-label={t('messaging.link.search')}
            placeholder={t('messaging.link.search')}
            value={q}
            onChange={(e) => {
              const v = e.target.value;
              setQ(v);
              if (v.trim().length >= 2) {
                void call((api) =>
                  api.GET('/patients', { params: { query: { q: v.trim(), limit: 5 } } }),
                ).then(
                  (r) => setFound(r.items.map((p) => ({ id: p.id, name: p.displayName }))),
                  () => setFound([]),
                );
              } else setFound([]);
            }}
          />
          <ul className="conv-found">
            {found.map((p) => (
              <li key={p.id}>
                <span>{p.name}</span>
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() =>
                    void call((api) =>
                      api.POST('/messaging/conversations/{conversationId}/patient', {
                        params: { path: { conversationId: detail.id } },
                        body: { patientId: p.id },
                      }),
                    ).then(
                      () => {
                        toast.success(t('common.saved'));
                        onChanged();
                      },
                      (e: unknown) =>
                        toast.error(e instanceof ApiError ? e.message : t('messaging.error.generic')),
                    )
                  }
                >
                  {t('messaging.link.action')}
                </Button>
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}
