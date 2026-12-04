'use client';

import { Button, ChatBubble, EmptyState, Pill, QuickReplyChips, TextInput, formatMoney } from '@af/ui';
import { ApiError } from '@af/sdk';
import Link from 'next/link';
import { useRef, useState } from 'react';
import { useApi } from '@/lib/api/client';
import { useApp } from '@/lib/app-context';
import { useChannel } from '@/lib/realtime';

type Block =
  | { type: 'stock_check'; title: string; lines: { label: string; needed: string; available: number; sufficient: boolean }[] }
  | { type: 'metrics'; title: string; primary: { label: string; value: { amountCents: number; currency: string }; caption: string | null }; secondary?: { label: string; value: { amountCents: number; currency: string }; caption: string | null } | null }
  | { type: 'list'; title: string; items: { title: string; subtitle: string | null; link: string | null }[] };
interface Proposal {
  id: string;
  actionId: string;
  summary: string;
  rationale: string;
  effects: string[];
  status: string;
}
interface Turn {
  id: string;
  role: 'user' | 'assistant';
  text: string | null;
  blocks: Block[];
  proposals: Proposal[];
  suggestions: string[];
  cost?: { amountCents: number; currency: string } | null;
}

/**
 * The Copilot (screen 13): natural-language access to the system through the AI engine. Answers
 * stream in realtime; actions come back as proposals a permitted person confirms here.
 */
export function Copilot() {
  const { t, locale, session } = useApp();
  const { call } = useApi();
  const [turns, setTurns] = useState<Turn[]>([]);
  const [conversationId, setConversationId] = useState<string | null>(null);
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const [streaming, setStreaming] = useState('');
  const [error, setError] = useState<string | null>(null);
  const streamId = useRef<string | null>(null);
  const money = (m: { amountCents: number; currency: string }) => formatMoney(m.amountCents, m.currency, locale);

  useChannel(session ? `user:${session.user.id}` : null, (e) => {
    const d = e.data as { streamId?: string; type?: string; delta?: string };
    if (e.type !== 'ai.stream' || d.streamId !== streamId.current) return;
    if (d.type === 'text' && d.delta) setStreaming((s) => s + d.delta);
  });

  const ask = async (text: string) => {
    const message = text.trim();
    if (!message || busy) return;
    setBusy(true);
    setError(null);
    setStreaming('');
    streamId.current = crypto.randomUUID().replace(/-/g, '');
    setTurns((ts) => [...ts, { id: `u-${ts.length}`, role: 'user', text: message, blocks: [], proposals: [], suggestions: [] }]);
    setDraft('');
    try {
      const r = await call((api) => api.POST('/copilot/messages', { body: { message, conversationId, inputMode: 'text', locale, streamId: streamId.current ?? undefined, page: window.location.pathname } }));
      setConversationId(r.conversationId);
      setTurns((ts) => [...ts, { id: r.messageId, role: 'assistant', text: r.text, blocks: r.blocks, proposals: r.proposals, suggestions: r.suggestions, cost: r.cost }]);
    } catch (e) {
      setError(e instanceof ApiError && (e.code === 'spend_paused' || e.code === 'spend_limit_reached') ? t('platform.copilot.paused') : e instanceof ApiError ? e.message : t('platform.copilot.unavailable'));
    } finally {
      setBusy(false);
      setStreaming('');
      streamId.current = null;
    }
  };

  const decide = async (p: Proposal, confirm: boolean) => {
    const r = await call((api) =>
      confirm
        ? api.POST('/ai/proposals/{proposalId}/confirm', { params: { path: { proposalId: p.id } }, body: {} })
        : api.POST('/ai/proposals/{proposalId}/reject', { params: { path: { proposalId: p.id } }, body: {} }),
    );
    setTurns((ts) => ts.map((turn) => ({ ...turn, proposals: turn.proposals.map((x) => (x.id === p.id ? { ...x, status: r.status } : x)) })));
  };

  const last = turns[turns.length - 1];
  return (
    <div className="copilot">
      <p className="small muted">{t('platform.copilot.disclaimer')}</p>
      <div className="copilot__log" aria-live="polite">
        {turns.length === 0 && <EmptyState title={t('platform.copilot.subtitle')} />}
        {turns.map((turn) =>
          turn.role === 'user' ? (
            <ChatBubble key={turn.id} direction="out">
              {turn.text}
            </ChatBubble>
          ) : (
            <div key={turn.id} className="copilot__answer">
              {turn.text && (
                <ChatBubble direction="ai" agent="Copilot">
                  {turn.text}
                </ChatBubble>
              )}
              {turn.blocks.map((b, i) => (
                <BlockCard key={i} block={b} money={money} t={t} />
              ))}
              {turn.proposals.length > 0 && (
                <section className="copilot__proposals" aria-label={t('platform.copilot.proposals')}>
                  {turn.proposals.map((p) => (
                    <div key={p.id} className="copilot__proposal">
                      <strong>{p.summary}</strong>
                      <p className="small">{p.rationale}</p>
                      {p.effects.length > 0 && (
                        <ul className="small">
                          {p.effects.map((e) => (
                            <li key={e}>{e}</li>
                          ))}
                        </ul>
                      )}
                      {p.status === 'pending' ? (
                        <div className="row">
                          <Button size="sm" onClick={() => void decide(p, true)}>
                            {t('platform.copilot.confirm')}
                          </Button>
                          <Button size="sm" variant="ghost" onClick={() => void decide(p, false)}>
                            {t('platform.copilot.reject')}
                          </Button>
                        </div>
                      ) : (
                        <Pill tone={p.status === 'executed' ? 'ok' : p.status === 'failed' ? 'err' : 'line'}>{p.status === 'executed' ? t('platform.copilot.confirmed') : p.status === 'rejected' ? t('platform.copilot.rejected') : p.status}</Pill>
                      )}
                    </div>
                  ))}
                </section>
              )}
              {turn.cost && turn.cost.amountCents > 0 && <p className="small muted">{t('platform.copilot.cost', { amount: money(turn.cost) })}</p>}
            </div>
          ),
        )}
        {busy && (
          <ChatBubble direction="ai" agent="Copilot">
            {streaming || t('platform.copilot.thinking')}
          </ChatBubble>
        )}
        {error && <p role="alert" className="copilot__error">{error}</p>}
      </div>
      {last?.role === 'assistant' && last.suggestions.length > 0 && !busy && (
        <QuickReplyChips options={last.suggestions.map((s) => ({ value: s, label: s }))} onSelect={(v) => void ask(v)} />
      )}
      <form
        className="copilot__input"
        onSubmit={(e) => {
          e.preventDefault();
          void ask(draft);
        }}
      >
        <TextInput aria-label={t('platform.copilot.placeholder')} placeholder={t('platform.copilot.placeholder')} value={draft} onChange={(e) => setDraft(e.target.value)} maxLength={4000} />
        <Button type="submit" loading={busy} disabled={!draft.trim()}>
          {t('platform.copilot.send')}
        </Button>
      </form>
    </div>
  );
}

function BlockCard({ block, money, t }: { block: Block; money: (m: { amountCents: number; currency: string }) => string; t: ReturnType<typeof useApp>['t'] }) {
  if (block.type === 'list')
    return (
      <section className="copilot__card">
        <h3>{block.title}</h3>
        <ul>
          {block.items.map((i, n) => (
            <li key={n}>
              {i.link?.startsWith('/') ? <Link href={i.link}>{i.title}</Link> : i.title}
              {i.subtitle && <span className="small muted"> · {i.subtitle}</span>}
            </li>
          ))}
        </ul>
      </section>
    );
  if (block.type === 'metrics')
    return (
      <section className="copilot__card">
        <h3>{block.title}</h3>
        <p className="copilot__metric">
          <span>{block.primary.label}</span> <strong>{money(block.primary.value)}</strong>
        </p>
        {block.secondary && (
          <p className="copilot__metric">
            <span>{block.secondary.label}</span> <strong>{money(block.secondary.value)}</strong>
          </p>
        )}
      </section>
    );
  return (
    <section className="copilot__card">
      <h3>{block.title}</h3>
      <ul>
        {block.lines.map((l, n) => (
          <li key={n}>
            <Pill tone={l.sufficient ? 'ok' : 'err'}>{l.label}</Pill> {t('platform.copilot.needed', { needed: l.needed })} · {t('platform.copilot.available', { n: l.available })}
          </li>
        ))}
      </ul>
    </section>
  );
}
