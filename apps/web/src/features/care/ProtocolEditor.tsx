'use client';

import { ApiError } from '@af/sdk';
import {
  Button,
  Eyebrow,
  Field,
  NumberInput,
  Skeleton,
  Textarea,
  TextInput,
  ToggleRow,
  useToast,
} from '@af/ui';
import { useEffect, useState } from 'react';
import { RouteSheet, useOverlay } from '@/components/overlay/RouteOverlay';
import { useApi } from '@/lib/api/client';
import { useApp } from '@/lib/app-context';
import type { Protocol } from './types';

/**
 * A care protocol, edited by a person: the texts of each step, the words that always escalate
 * and the pre-approved answers the patient receives. Running plans keep the version they started
 * with. Placeholders: {name}, {professional}, {clinic}, {emergencyPhone}.
 */
export function ProtocolEditor({ mode, protocolId }: { mode: 'intercepted' | 'page'; protocolId: string }) {
  const { t } = useApp();
  return (
    <RouteSheet
      mode={mode}
      parentHref="/cuidados/protocolos"
      size="xl"
      title={t('care.protocol.title')}
      description={t('care.protocol.placeholders')}
    >
      <EditorBody protocolId={protocolId} />
    </RouteSheet>
  );
}

function EditorBody({ protocolId }: { protocolId: string }) {
  const { t, can } = useApp();
  const { call } = useApi();
  const overlay = useOverlay();
  const toast = useToast();
  const [p, setP] = useState<Protocol | null>(null);
  const [missing, setMissing] = useState(false);
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    call((api) => api.GET('/care/protocols', { params: { query: { includeArchived: true } } })).then(
      (r) => {
        const found = r.items.find((x) => x.id === protocolId);
        if (found) setP(found);
        else setMissing(true);
      },
      () => setMissing(true),
    );
  }, [call, protocolId]);
  if (missing) return <p>{t('care.protocol.notFound')}</p>;
  if (!p) return <Skeleton height={300} />;
  const manage = can('care.protocol.manage', undefined);
  const set = <K extends keyof Protocol>(k: K, v: Protocol[K]) => setP({ ...p, [k]: v });
  const save = async () => {
    setSaving(true);
    try {
      await call((api) =>
        api.PATCH('/care/protocols/{protocolId}', {
          params: { path: { protocolId } },
          body: {
            name: p.name,
            active: p.active,
            steps: p.steps,
            redFlagRules: p.redFlagRules,
            holdingMessage: p.holdingMessage,
            okReply: p.okReply,
            attentionReply: p.attentionReply,
            photoReply: p.photoReply,
            ackMinutes: p.ackMinutes,
            aiTriage: p.aiTriage,
          },
        }),
      );
      overlay.closeAfterSave();
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : undefined);
      setSaving(false);
    }
  };
  return (
    <fieldset className="msg-fieldset" disabled={!manage}>
      <Field label={t('care.protocol.name')}>
        <TextInput value={p.name} onChange={(e) => set('name', e.target.value)} />
      </Field>
      <ToggleRow
        label={t('care.protocol.active')}
        description={t('care.protocol.activeHint')}
        checked={p.active}
        onCheckedChange={(v) => set('active', v)}
      />
      <ToggleRow
        label={t('care.protocol.aiTriage')}
        description={t('care.protocol.aiTriageHint')}
        checked={p.aiTriage}
        onCheckedChange={(v) => set('aiTriage', v)}
      />
      <Field label={t('care.protocol.ackMinutes')} hint={t('care.protocol.ackMinutesHint')}>
        <NumberInput
          value={p.ackMinutes}
          min={1}
          max={240}
          onValueChange={(v) => set('ackMinutes', v ?? 10)}
        />
      </Field>
      <Eyebrow>{t('care.protocol.steps')}</Eyebrow>
      {p.steps.map((s, i) => (
        <div key={s.id} className="conv-card">
          <p className="conv-card__title">
            {t('care.alert.day', { day: s.day })} ·{' '}
            {s.time === 'start' ? t('care.protocol.atSignature') : s.time} · {t(`care.step.${s.kind}`)}
          </p>
          <Field label={t('care.protocol.stepText')}>
            <Textarea
              autoGrow
              value={s.text}
              onChange={(e) =>
                set(
                  'steps',
                  p.steps.map((x, j) => (j === i ? { ...x, text: e.target.value } : x)),
                )
              }
            />
          </Field>
          <Field label={t('care.protocol.quickReplies')} hint={t('care.protocol.commaHint')}>
            <TextInput
              value={s.quickReplies.join(', ')}
              onChange={(e) =>
                set(
                  'steps',
                  p.steps.map((x, j) =>
                    j === i
                      ? {
                          ...x,
                          quickReplies: e.target.value
                            .split(',')
                            .map((q) => q.trim())
                            .filter(Boolean)
                            .slice(0, 3),
                        }
                      : x,
                  ),
                )
              }
            />
          </Field>
        </div>
      ))}
      <Eyebrow>{t('care.protocol.redFlags')}</Eyebrow>
      <p className="conv-card__muted">{t('care.protocol.redFlagsHint')}</p>
      {p.redFlagRules.map((r, i) => (
        <Field
          key={r.category}
          label={t(`care.category.${r.category}` as never)}
          hint={t('care.protocol.commaHint')}
        >
          <Textarea
            autoGrow
            value={r.keywords.join(', ')}
            onChange={(e) =>
              set(
                'redFlagRules',
                p.redFlagRules.map((x, j) =>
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
      ))}
      <Eyebrow>{t('care.protocol.replies')}</Eyebrow>
      <Field label={t('care.protocol.holding')} hint={t('care.protocol.holdingHint')}>
        <Textarea autoGrow value={p.holdingMessage} onChange={(e) => set('holdingMessage', e.target.value)} />
      </Field>
      <Field label={t('care.protocol.okReply')}>
        <Textarea autoGrow value={p.okReply} onChange={(e) => set('okReply', e.target.value)} />
      </Field>
      <Field label={t('care.protocol.attentionReply')}>
        <Textarea autoGrow value={p.attentionReply} onChange={(e) => set('attentionReply', e.target.value)} />
      </Field>
      <Field label={t('care.protocol.photoReply')}>
        <Textarea autoGrow value={p.photoReply} onChange={(e) => set('photoReply', e.target.value)} />
      </Field>
      {manage && (
        <div className="overlay-form__actions">
          <Button loading={saving} onClick={() => void save()}>
            {t('common.save')}
          </Button>
        </div>
      )}
    </fieldset>
  );
}
