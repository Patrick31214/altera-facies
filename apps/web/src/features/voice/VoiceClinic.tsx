'use client';

import { usePwa } from '@af/pwa/react';
import { Button, Card, EmptyState, Pill, Textarea, useToast } from '@af/ui';
import { ArrowsClockwise, Check, CheckCircle, Microphone, NotePencil, Sparkle, Stop, Waveform, WarningCircle } from '@phosphor-icons/react';
import { ApiError, type paths } from '@af/sdk';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useApi } from '@/lib/api/client';
import { useApp } from '@/lib/app-context';
import { useChannel } from '@/lib/realtime';
import type { MessageKey } from '@/i18n';
import { csrfCookie, uploadBlob } from './upload';
import './voice.css';

export type Dictation = paths['/voice/dictations/{dictationId}']['get']['responses']['200']['content']['application/json'];
export type Draft = NonNullable<Dictation['draft']>;
type ListItem = paths['/voice/dictations']['get']['responses']['200']['content']['application/json']['items'][number];

export interface VoiceSubject {
  readonly sessionId: string | null;
  readonly patientId: string | null;
  /** "Helena Duarte · sessão 3" */
  readonly label: string | null;
}

const BARS = 28;

/** A recorder for the browser microphone (MediaRecorder, Opus in WebM where available, AAC in MP4 on Safari). */
function pickMime(): string {
  const candidates = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg;codecs=opus'];
  return candidates.find((m) => typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported(m)) ?? '';
}

/**
 * Voice Clinic (screen 8): the professional dictates; each recording is uploaded (transient audio), sent
 * explicitly for transcription by our own speech service, and the transcript can be structured by the AI
 * into a record DRAFT that a person reviews and confirms. Nothing becomes a record by itself.
 */
export function VoiceClinic({ subject }: { subject: VoiceSubject }) {
  const { t, locale, session, selection } = useApp();
  const { call } = useApi();
  const toast = useToast();
  const router = useRouter();
  const params = useSearchParams();
  const { online } = usePwa();
  const dictationId = params.get('ditado');
  const [loaded, setDictation] = useState<Dictation | null>(null);
  // The dictation in the URL (`?ditado=`); a new one starts empty.
  const dictation = dictationId && loaded?.id === dictationId ? loaded : null;
  const [recent, setRecent] = useState<ListItem[] | null>(null);
  const [phase, setPhase] = useState<'idle' | 'starting' | 'recording' | 'uploading' | 'structuring'>('idle');
  const [elapsed, setElapsed] = useState(0);
  const [levels, setLevels] = useState<number[]>(() => new Array<number>(BARS).fill(0));
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [aiDown, setAiDown] = useState(false);
  const rec = useRef<{ recorder: MediaRecorder; stream: MediaStream; ctx: AudioContext; raf: number; started: number; chunks: Blob[] } | null>(null);

  const reload = useCallback(
    async (id: string) => {
      const d = await call((api) => api.GET('/voice/dictations/{dictationId}', { params: { path: { dictationId: id } } }));
      setDictation(d);
      if (!editing) setText(d.transcript);
      return d;
    },
    [call, editing],
  );

  useEffect(() => {
    if (!dictationId) return;
    let alive = true;
    call((api) => api.GET('/voice/dictations/{dictationId}', { params: { path: { dictationId } } })).then(
      (d) => {
        if (!alive) return;
        setDictation(d);
        setText(d.transcript);
      },
      () => alive && setDictation(null),
    );
    return () => {
      alive = false;
    };
  }, [dictationId, call]);

  useEffect(() => {
    void call((api) => api.GET('/voice/dictations', { params: { query: { limit: 8, ...(subject.sessionId ? { sessionId: subject.sessionId } : {}) } } })).then(
      (r) => setRecent(r.items),
      () => setRecent([]),
    );
  }, [call, subject.sessionId, dictation?.status]);

  // While a recording is being transcribed: live updates, with a slow poll as a fallback.
  useChannel(session ? `user:${session.user.id}` : null, (e) => {
    if (e.type === 'voice.dictation.updated' && (e.data as { dictationId?: string }).dictationId === dictationId && dictationId) void reload(dictationId);
  });
  useEffect(() => {
    if (!dictationId || dictation?.status !== 'transcribing') return;
    const timer = window.setInterval(() => void reload(dictationId), 2500);
    return () => window.clearInterval(timer);
  }, [dictationId, dictation?.status, reload]);

  useEffect(
    () => () => {
      const r = rec.current;
      if (r) {
        cancelAnimationFrame(r.raf);
        r.stream.getTracks().forEach((tr) => tr.stop());
        void r.ctx.close();
      }
    },
    [],
  );

  const ensureDictation = async (): Promise<Dictation> => {
    if (dictation) return dictation;
    const d = await call((api) => api.POST('/voice/dictations', { body: { sessionId: subject.sessionId, patientId: subject.sessionId ? null : subject.patientId, locale } }));
    setDictation(d);
    const next = new URLSearchParams(params.toString());
    next.set('ditado', d.id);
    router.replace(`/voz?${next.toString()}`, { scroll: false });
    return d;
  };

  const start = async () => {
    setError(null);
    setPhase('starting');
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, channelCount: 1 } });
      const mime = pickMime();
      const recorder = new MediaRecorder(stream, mime ? { mimeType: mime, audioBitsPerSecond: 32_000 } : undefined);
      const ctx = new AudioContext();
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 64;
      ctx.createMediaStreamSource(stream).connect(analyser);
      const data = new Uint8Array(analyser.frequencyBinCount);
      const chunks: Blob[] = [];
      recorder.ondataavailable = (e) => {
        if (e.data.size) chunks.push(e.data);
      };
      const started = performance.now();
      const tick = () => {
        analyser.getByteFrequencyData(data);
        const level = data.reduce((a, b) => a + b, 0) / (data.length * 255);
        setLevels((ls) => [...ls.slice(1), Math.min(1, level * 2.2)]);
        setElapsed((performance.now() - started) / 1000);
        if (rec.current) rec.current.raf = requestAnimationFrame(tick);
      };
      rec.current = { recorder, stream, ctx, raf: 0, started, chunks };
      recorder.start(1000);
      rec.current.raf = requestAnimationFrame(tick);
      setPhase('recording');
    } catch (e) {
      setPhase('idle');
      setError((e as DOMException).name === 'NotAllowedError' ? t('voice.error.micDenied') : t('voice.error.micUnavailable'));
    }
  };

  const stop = async () => {
    const r = rec.current;
    if (!r) return;
    const stopped = new Promise<void>((resolve) => (r.recorder.onstop = () => resolve()));
    r.recorder.stop();
    await stopped;
    cancelAnimationFrame(r.raf);
    r.stream.getTracks().forEach((tr) => tr.stop());
    await r.ctx.close();
    rec.current = null;
    setLevels(new Array<number>(BARS).fill(0));
    const type = (r.recorder.mimeType || 'audio/webm').split(';')[0]!;
    const blob = new Blob(r.chunks, { type });
    if (blob.size === 0) {
      setPhase('idle');
      setError(t('voice.error.empty'));
      return;
    }
    setPhase('uploading');
    try {
      const d = await ensureDictation();
      const { objectId } = await uploadBlob(blob, { kind: 'voice_audio', contentType: type, patientId: d.patientId, sessionId: d.sessionId, metadata: { dictationId: d.id, seconds: String(Math.round(elapsed)) } }, { orgId: selection.orgId!, clinicId: selection.clinicId!, locale, csrf: csrfCookie() });
      // The person's explicit submission starts the (metered) transcription.
      const next = await call((api) => api.POST('/voice/dictations/{dictationId}/segments', { params: { path: { dictationId: d.id } }, body: { objectId } }));
      setDictation(next);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : t('voice.error.upload'));
    } finally {
      setPhase('idle');
    }
  };

  const saveTranscript = async () => {
    if (!dictation) return;
    try {
      const d = await call((api) => api.PATCH('/voice/dictations/{dictationId}', { params: { path: { dictationId: dictation.id } }, body: { transcript: text } }));
      setDictation(d);
      setEditing(false);
      toast.success(t('common.saved'));
    } catch {
      toast.error(t('common.errorGeneric'));
    }
  };

  const structure = async () => {
    if (!dictation) return;
    setPhase('structuring');
    setError(null);
    setAiDown(false);
    try {
      await call((api) =>
        api.POST('/records/drafts/structure', {
          body: { sessionId: dictation.sessionId, patientId: dictation.patientId, transcript: editing ? text : dictation.transcript, locale: dictation.locale, dictationId: dictation.id },
        }),
      );
      await reload(dictation.id);
    } catch (e) {
      if (e instanceof ApiError && (e.code === 'ai_unavailable' || e.code === 'spend_paused' || e.code === 'spend_limit_reached' || e.code === 'ai_refused')) setAiDown(true);
      setError(e instanceof ApiError ? e.message : t('common.errorGeneric'));
    } finally {
      setPhase('idle');
    }
  };

  const retry = async (segmentId: string) => {
    if (!dictation) return;
    try {
      setDictation(await call((api) => api.POST('/voice/dictations/{dictationId}/segments/{segmentId}/retry', { params: { path: { dictationId: dictation.id, segmentId } }, body: {} })));
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : t('common.errorGeneric'));
    }
  };

  const draft = dictation?.draft ?? null;
  const recording = phase === 'recording';
  const transcribing = dictation?.status === 'transcribing';
  const failed = dictation?.segments.filter((s) => s.status === 'failed') ?? [];
  const totals = useMemo(() => totalsOf(draft), [draft]);
  const fmtNum = new Intl.NumberFormat(locale, { maximumFractionDigits: 2 });
  const mmss = (s: number) => `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
  const shownSeconds = recording ? elapsed : (dictation?.audioSeconds ?? 0);
  const recordLabel = recording ? t('voice.stop') : dictation && dictation.segments.length ? t('voice.continue') : t('voice.start');

  return (
    <div className="vc">
      <div className="vc-main">
        <header className="vc-head">
          <div>
            {subject.label && <p className="vc-head__subject">{subject.label}</p>}
            <h2 className="vc-head__title">{t('voice.title')}</h2>
          </div>
          <Pill tone={recording ? 'err' : 'line'} dot={recording}>
            <span role="timer" aria-label={t('voice.duration')}>
              {mmss(shownSeconds)}
            </span>
          </Pill>
        </header>

        <div className="vc-mic">
          <button
            type="button"
            className="vc-orb"
            data-recording={recording || undefined}
            aria-pressed={recording}
            aria-label={recordLabel}
            disabled={!online || phase === 'starting' || phase === 'uploading' || phase === 'structuring'}
            onClick={() => void (recording ? stop() : start())}
          >
            {recording ? <Stop size={30} weight="fill" aria-hidden /> : <Microphone size={30} weight="light" aria-hidden />}
          </button>
          <span className="vc-mic__label">{!online ? t('voice.needsConnection') : phase === 'uploading' ? t('voice.uploading') : recordLabel}</span>
          <div className="vc-wave" aria-hidden>
            {levels.map((l, i) => (
              <span key={i} style={{ height: `${Math.max(6, Math.round(l * 56))}px` }} />
            ))}
          </div>
        </div>

        {error && (
          <p className="vc-error" role="alert">
            <WarningCircle aria-hidden /> {error}
          </p>
        )}

        <Card
          eyebrow={t('voice.transcript')}
          icon={<Waveform aria-hidden />}
          actions={
            dictation?.transcript && !editing ? (
              <Button size="sm" variant="quiet" leadingIcon={<NotePencil aria-hidden />} onClick={() => setEditing(true)}>
                {t('common.edit')}
              </Button>
            ) : undefined
          }
        >
          {transcribing && <p className="vc-muted" aria-live="polite">{t('voice.transcribing')}</p>}
          {editing ? (
            <div className="vc-edit">
              <Textarea value={text} onChange={(e) => setText(e.target.value)} rows={5} maxLength={20_000} aria-label={t('voice.transcript')} />
              <div className="vc-actions">
                <Button variant="ghost" size="sm" onClick={() => {
                  setEditing(false);
                  setText(dictation?.transcript ?? '');
                }}>
                  {t('common.cancel')}
                </Button>
                <Button size="sm" onClick={() => void saveTranscript()}>
                  {t('common.save')}
                </Button>
              </div>
            </div>
          ) : dictation?.transcript ? (
            <blockquote className="vc-quote">“{dictation.transcript}”</blockquote>
          ) : (
            !transcribing && <p className="vc-muted">{t('voice.transcriptEmpty')}</p>
          )}
          {failed.length > 0 && (
            <ul className="vc-failed">
              {failed.map((s) => (
                <li key={s.id}>
                  <span>{t(`voice.failure.${s.failureCode === 'speech_unavailable' ? 'unavailable' : s.failureCode === 'audio_rejected' ? 'rejected' : 'unreadable'}` as MessageKey)}</span>
                  {s.audio.deletedAt === null && (
                    <Button size="sm" variant="ghost" leadingIcon={<ArrowsClockwise aria-hidden />} onClick={() => void retry(s.id)}>
                      {t('common.retry')}
                    </Button>
                  )}
                </li>
              ))}
            </ul>
          )}
          {dictation?.segments.some((s) => s.audio.deletedAt) && <p className="vc-privacy">{t('voice.audioDeleted')}</p>}
        </Card>

        <Card eyebrow={t('voice.structured')} icon={<Sparkle aria-hidden />}>
          {draft ? (
            <ul className="vc-rows">
              <li>
                <CheckCircle aria-hidden />
                <span>{t('voice.regions')}</span>
                <span className="vc-chips">
                  {[...new Map(draft.applications.map((a) => [`${a.region.id}:${a.region.side}`, a])).values()].map((a) => (
                    <Pill key={`${a.region.id}:${a.region.side}`} size="sm" tone={a.productKind === 'toxin' ? 'toxin' : a.productKind === 'filler' ? 'filler' : 'line'}>
                      {regionLabel(a.region, t)}
                    </Pill>
                  ))}
                </span>
              </li>
              <li>
                <CheckCircle aria-hidden />
                <span>{t('voice.productsLots')}</span>
                <strong>{[...new Set(draft.applications.map((a) => a.lot?.code).filter(Boolean))].join(' · ') || '—'}</strong>
              </li>
              <li>
                <CheckCircle aria-hidden />
                <span>{t('voice.quantities')}</span>
                <strong>{totals.map(([unit, n]) => `${fmtNum.format(n)} ${unit}`).join(' · ') || '—'}</strong>
              </li>
              <li>
                <CheckCircle aria-hidden />
                <span>{t('voice.intercurrences')}</span>
                <strong>{draft.intercurrences === null || draft.intercurrences === undefined ? t('voice.notSaid') : draft.intercurrences.length ? draft.intercurrences.join('; ') : t('voice.none')}</strong>
              </li>
              <li>
                <CheckCircle aria-hidden />
                <span>{t('voice.return')}</span>
                <strong>{returnText(draft, t, locale)}</strong>
              </li>
              {draft.warnings.length > 0 && (
                <li className="vc-warn">
                  <WarningCircle aria-hidden />
                  <span>{t('voice.warnings', { n: draft.warnings.length })}</span>
                </li>
              )}
            </ul>
          ) : (
            <EmptyState
              title={t('voice.noDraft')}
              description={aiDown ? t('voice.aiDownHint') : t('voice.noDraftHint')}
              action={
                dictation && dictation.status !== 'transcribing' ? (
                  <div className="vc-actions">
                    {dictation.transcript && (
                      <Button variant="nacre" loading={phase === 'structuring'} onClick={() => void structure()} leadingIcon={<Sparkle aria-hidden />}>
                        {t('voice.structure')}
                      </Button>
                    )}
                    <Button variant="ghost" asChild>
                      <Link href={`/voz/revisar/${dictation.id}`} scroll={false}>
                        {t('voice.fillManually')}
                      </Link>
                    </Button>
                  </div>
                ) : undefined
              }
            />
          )}
        </Card>

        {draft && totals.length > 0 && (
          <p className="vc-effects">
            {t('voice.effects', { stock: totals.map(([unit, n]) => `−${fmtNum.format(n)} ${unit}`).join(' · ') })}
          </p>
        )}
        {draft && dictation && !dictation.recordId && (
          <div className="vc-cta">
            <Button fullWidth asChild>
              <Link href={`/voz/revisar/${dictation.id}`} scroll={false}>
                <Check aria-hidden /> {t('voice.reviewConfirm')}
              </Link>
            </Button>
            <Button variant="quiet" size="sm" loading={phase === 'structuring'} onClick={() => void structure()}>
              {t('voice.restructure')}
            </Button>
          </div>
        )}
        {dictation?.recordId && (
          <p className="vc-saved" role="status">
            <CheckCircle aria-hidden /> {t('voice.recordSaved')}
          </p>
        )}
        <p className="vc-disclaimer">{t('voice.disclaimer')}</p>
      </div>

      <aside className="vc-side">
        <Card eyebrow={t('voice.recent')}>
          {recent && recent.length === 0 && <EmptyState title={t('voice.noRecent')} />}
          <ul className="vc-recent">
            {(recent ?? []).map((r) => (
              <li key={r.id}>
                <Link href={`/voz?ditado=${r.id}${subject.sessionId ? `&sessao=${subject.sessionId}` : ''}`} scroll={false} aria-current={r.id === dictationId ? 'true' : undefined}>
                  <span className="vc-recent__preview">{r.preview || t('voice.noTranscriptYet')}</span>
                  <span className="vc-recent__meta">
                    {new Intl.DateTimeFormat(locale, { dateStyle: 'short', timeStyle: 'short' }).format(new Date(r.createdAt))} · {mmss(r.audioSeconds)}
                    {r.recordId ? ` · ${t('voice.saved')}` : ''}
                  </span>
                </Link>
              </li>
            ))}
          </ul>
          {dictation && (
            <Button variant="ghost" size="sm" href={subject.sessionId ? `/voz?sessao=${subject.sessionId}` : '/voz'}>
              {t('voice.new')}
            </Button>
          )}
        </Card>
      </aside>
    </div>
  );
}

export function totalsOf(draft: Draft | null): [string, number][] {
  const sums = new Map<string, number>();
  for (const a of draft?.applications ?? []) sums.set(a.quantity.unit, (sums.get(a.quantity.unit) ?? 0) + a.quantity.value);
  return [...sums].map(([u, n]) => [u, Math.round(n * 100) / 100]);
}

export function regionLabel(r: { id: string; side: string }, t: ReturnType<typeof useApp>['t']): string {
  const base = t(`voice.region.${r.id}` as MessageKey);
  const label = base === `voice.region.${r.id}` ? r.id.replace(/_/g, ' ') : base;
  return r.side === 'left' ? `${label} ${t('voice.side.leftShort')}` : r.side === 'right' ? `${label} ${t('voice.side.rightShort')}` : label;
}

function returnText(draft: Draft, t: ReturnType<typeof useApp>['t'], locale: string): string {
  if (draft.returnDate) return new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'short', timeZone: 'UTC' }).format(new Date(draft.returnDate));
  if (draft.returnInDays !== null && draft.returnInDays !== undefined) {
    const d = new Date(Date.now() + draft.returnInDays * 86_400_000);
    return `${new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'short' }).format(d)} (${t('voice.inDays', { n: draft.returnInDays })})`;
  }
  return '—';
}
