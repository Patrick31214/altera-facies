'use client';

import { Avatar, Button, ChatBubble, Icon, IconButton, QuickReplyChips, useToast } from '@af/ui';
import { ArrowLeft, Camera, Check, Phone } from '@af/ui/icons';
import { useRouter } from 'next/navigation';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Composer } from '@/components/chat/Composer';
import { MessageMedia } from '@/components/chat/MessageMedia';
import { FOLLOW_UP_REFRESH_MS, groupByDay, telHref, type VisibleStatus } from '@/lib/care';
import { formatDayTime, formatTime } from '@/lib/format';
import { preparePhoto } from '@/lib/image';
import { errorText, usePatient, usePortal } from '@/lib/portal';

interface CareMessage {
  readonly id: string;
  readonly from: 'patient' | 'clinic';
  readonly automatic: boolean;
  readonly label: string | null;
  readonly text: string | null;
  readonly media: { kind: string | null; url: string | null } | null;
  readonly createdAt: string;
}

export interface CarePlanView {
  readonly id: string;
  readonly clinic: { id: string; name: string };
  readonly professional: string;
  readonly protocolName: string;
  readonly status: VisibleStatus;
  readonly day: number;
  readonly procedureAt: string;
  readonly current: { checkinId: string; day: number; text: string; quickReplies: readonly string[]; askPhoto: boolean } | null;
  readonly nextCheckinAt: string | null;
  readonly emergencyPhone: string | null;
  readonly messages: readonly CareMessage[];
}

interface Pending {
  readonly key: string;
  readonly text: string | null;
  readonly photo: string | null;
}

/**
 * The aftercare conversation (screen 12): the clinic's Care AI asks how the patient is, day by
 * day; automatic messages are always identified. The patient answers with a tap, a text or a
 * photo (registered in the clinical record and seen by the professional). "Falar agora com a
 * clínica" calls the clinic at once: nobody is left waiting on a worrying sign (law 10).
 */
export function CareChat({ plan }: { plan: CarePlanView }) {
  const { t, locale, call } = usePortal();
  const patient = usePatient();
  const router = useRouter();
  const toast = useToast();
  const tz = patient.clinic.timeZone;
  const [pending, setPending] = useState<Pending[]>([]);
  const [busy, setBusy] = useState(false);
  const [photoSent, setPhotoSent] = useState(false);
  const end = useRef<HTMLDivElement>(null);
  const timers = useRef<ReturnType<typeof setTimeout>[]>([]);
  const seen = useRef(plan.messages.length);

  const groups = useMemo(() => groupByDay(plan.messages, plan.procedureAt, tz), [plan.messages, plan.procedureAt, tz]);
  const open = plan.status !== 'completed';

  // New messages from the server replace the ones shown as sending; the clinic's answer stops the re-reads.
  useEffect(() => {
    if (plan.messages.length === seen.current) return;
    seen.current = plan.messages.length;
    setPending([]);
    const last = plan.messages.reduce<CareMessage | null>((a, m) => (!a || m.createdAt > a.createdAt ? m : a), null);
    if (last?.from === 'clinic') {
      timers.current.forEach(clearTimeout);
      timers.current = [];
    }
  }, [plan.messages]);

  useEffect(() => {
    end.current?.scrollIntoView({ block: 'end' });
  }, [plan.messages.length, pending.length]);

  useEffect(() => {
    const visible = () => document.visibilityState === 'visible' && router.refresh();
    document.addEventListener('visibilitychange', visible);
    return () => {
      document.removeEventListener('visibilitychange', visible);
      timers.current.forEach(clearTimeout);
    };
  }, [router]);

  const followUp = () => {
    router.refresh();
    timers.current.forEach(clearTimeout);
    timers.current = FOLLOW_UP_REFRESH_MS.map((ms) => setTimeout(() => router.refresh(), ms));
  };

  const sendText = async (text: string): Promise<boolean> => {
    const key = crypto.randomUUID();
    setPending((p) => [...p, { key, text, photo: null }]);
    setBusy(true);
    try {
      await call((api, idem) => api.POST('/portal/patients/{patientId}/care/{planId}/replies', { params: { path: { patientId: patient.patientId, planId: plan.id } }, body: { text }, headers: idem }));
      followUp();
      return true;
    } catch (error) {
      setPending((p) => p.filter((x) => x.key !== key));
      toast.error(errorText(t, error));
      return false;
    } finally {
      setBusy(false);
    }
  };

  const sendPhoto = async (file: File) => {
    const key = crypto.randomUUID();
    const preview = URL.createObjectURL(file);
    setPending((p) => [...p, { key, text: null, photo: preview }]);
    setBusy(true);
    try {
      const body = await preparePhoto(file);
      const out = await call((api, idem) =>
        api.POST('/portal/patients/{patientId}/care/{planId}/photos', {
          params: { path: { patientId: patient.patientId, planId: plan.id } },
          // Raw bytes: the SDK would otherwise serialise the body as JSON.
          body: body as unknown as string,
          bodySerializer: (raw: unknown) => raw as BodyInit,
          headers: { 'Content-Type': 'application/octet-stream', ...idem },
        }),
      );
      if (out.status !== 'available') throw new Error('rejected');
      setPhotoSent(true);
      followUp();
    } catch (error) {
      setPending((p) => p.filter((x) => x.key !== key));
      toast.error(error instanceof Error && error.message === 'rejected' ? t('care.photoRejected') : errorText(t, error));
    } finally {
      URL.revokeObjectURL(preview);
      setBusy(false);
    }
  };

  return (
    <div className="chat">
      <header className="chat__header">
        <IconButton variant="plain" icon={<Icon icon={ArrowLeft} />} aria-label={t('shell.back')} onClick={() => (window.history.length > 1 ? router.back() : router.push('/cuidados'))} />
        <Avatar name={plan.clinic.name} size="sm" />
        <div className="chat__who">
          <h1 className="chat__title">{t('care.chatHeader', { clinic: plan.clinic.name })}</h1>
          <p className="chat__sub">
            {plan.protocolName} · {t('care.automaticNote')}
          </p>
        </div>
      </header>

      <div className="chat__log" role="log" aria-live="polite">
        {groups.map((g) => (
          <section key={g.day} className="chat__day" aria-label={t('home.careDay', { day: g.day })}>
            <p className="chat__separator">{t('home.careDay', { day: g.day })}</p>
            {g.messages.map((m) => (
              <ChatBubble
                key={m.id}
                direction={m.from === 'patient' ? 'out' : m.automatic ? 'ai' : 'in'}
                agent={t('care.agent')}
                aiLabel={m.automatic && m.label ? m.label : undefined}
                author={m.from === 'clinic' && !m.automatic ? (m.label ?? plan.professional) : undefined}
                media={<MessageMedia media={m.media} label={t('messages.attachment')} />}
                time={formatTime(m.createdAt, locale, tz)}
              >
                {m.text}
              </ChatBubble>
            ))}
          </section>
        ))}
        {pending.map((p) => (
          <ChatBubble
            key={p.key}
            direction="out"
            status="sent"
            // eslint-disable-next-line @next/next/no-img-element -- a local preview of the photo being sent
            media={p.photo ? <img className="bubble-photo" src={p.photo} alt="" /> : undefined}
          >
            {p.text}
          </ChatBubble>
        ))}

        {open && plan.current && plan.current.quickReplies.length > 0 && (
          <QuickReplyChips aria-label={plan.current.text} options={plan.current.quickReplies.map((r) => ({ value: r, label: r, disabled: busy }))} onSelect={(v) => void sendText(v)} />
        )}
        {open && plan.current?.askPhoto && (
          <label className="chat__photo-ask">
            <Icon icon={Camera} />
            {t('care.photoAsk')}
            <input
              className="af-visually-hidden"
              type="file"
              accept="image/*"
              capture="environment"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) void sendPhoto(f);
                e.target.value = '';
              }}
            />
          </label>
        )}
        {photoSent && (
          <p className="chat__note" role="status">
            <Icon icon={Check} size={14} />
            {t('care.photoSent')}
          </p>
        )}
        {plan.emergencyPhone && open && (
          <Button variant="danger" leadingIcon={<Icon icon={Phone} />} href={telHref(plan.emergencyPhone)} aria-label={t('care.talkNowHint', { phone: plan.emergencyPhone })}>
            {t('care.talkNow')}
          </Button>
        )}
        {open && plan.nextCheckinAt && !plan.current && <p className="chat__note">{t('care.nextCheckin', { date: formatDayTime(plan.nextCheckinAt, locale, tz) })}</p>}
        <div ref={end} />
      </div>

      {open ? (
        <Composer label={t('care.composer')} sendLabel={t('care.send')} photoLabel={t('care.camera')} onSend={sendText} onPhoto={(f) => void sendPhoto(f)} busy={busy} />
      ) : (
        <p className="chat__closed">{t('care.completed')}</p>
      )}
    </div>
  );
}
