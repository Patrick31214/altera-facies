'use client';

import { ApiError } from '@af/sdk';
import {
  Button,
  Eyebrow,
  Field,
  Pill,
  SegmentedControl,
  Select,
  Skeleton,
  Textarea,
  TextInput,
  useToast,
} from '@af/ui';
import Link from 'next/link';
import { useEffect, useMemo, useState } from 'react';
import { useApi } from '@/lib/api/client';
import { useApp } from '@/lib/app-context';
import { AiCostConfirm } from './AiCostConfirm';
import { errorText, fieldText, P, useMktFormat } from './shared';
import {
  previewVariables,
  renderTemplate,
  type AiCost,
  type CampaignOptions,
  type Channel,
  type Segment,
} from './types';

export interface CampaignValues {
  name: string;
  segmentId: string;
  channel: Channel;
  templateKey: string | null;
  templateParams: string[];
  emailSubject: string;
  emailBody: string;
  /** datetime-local value in the device's time zone ('' = as soon as confirmed, inside the send hours). */
  scheduledLocal: string;
  aiRunId: string | null;
}

export const EMPTY_VALUES: CampaignValues = {
  name: '',
  segmentId: '',
  channel: 'whatsapp',
  templateKey: null,
  templateParams: [],
  emailSubject: '',
  emailBody: '',
  scheduledLocal: '',
  aiRunId: null,
};

/** ISO instant → the datetime-local value in the device's time zone. */
export function toLocalInput(iso: string | null): string {
  if (!iso) return '';
  const d = new Date(iso);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** The request body for create/update: only what the chosen channel uses. */
export function campaignBody(v: CampaignValues) {
  const wa = v.channel === 'whatsapp';
  return {
    name: v.name.trim(),
    segmentId: v.segmentId,
    channel: v.channel,
    templateKey: wa ? v.templateKey : null,
    templateParams: wa ? v.templateParams.map((p) => p.trim()) : [],
    emailSubject: wa ? null : v.emailSubject.trim() || null,
    emailBody: wa ? null : v.emailBody.trim() || null,
    scheduledAt: v.scheduledLocal ? new Date(v.scheduledLocal).toISOString() : null,
    aiRunId: v.aiRunId,
  };
}

/** Segments of this unit or of the whole organization (the only ones a campaign of this unit may use). */
export function useCampaignSources() {
  const { call } = useApi();
  const { selection } = useApp();
  const [options, setOptions] = useState<CampaignOptions | null>(null);
  const [segments, setSegments] = useState<Segment[] | null>(null);
  useEffect(() => {
    call((api) => api.GET('/marketing/campaign-options')).then(setOptions, () =>
      setOptions({ whatsapp: { sender: 'none', templates: [] }, email: { available: false }, variables: [] }),
    );
    call((api) => api.GET('/marketing/segments', { params: { query: { limit: 100 } } })).then(
      (r) => setSegments(r.items.filter((s) => !s.clinicId || s.clinicId === selection.clinicId)),
      () => setSegments([]),
    );
  }, [call, selection.clinicId]);
  return { options, segments };
}

/**
 * The campaign's content: audience, channel, the approved WhatsApp template and its parameters or
 * the e-mail, the schedule, a live preview, and an optional AI draft (cost shown first, law 15).
 */
export function CampaignForm({
  values,
  onChange,
  options,
  segments,
  error,
}: {
  values: CampaignValues;
  onChange: (v: CampaignValues) => void;
  options: CampaignOptions | null;
  segments: Segment[] | null;
  error: unknown;
}) {
  const { t, can, session, selection } = useApp();
  const set = <K extends keyof CampaignValues>(k: K, v: CampaignValues[K]) => onChange({ ...values, [k]: v });
  const template = options?.whatsapp.templates.find((x) => x.key === values.templateKey) ?? null;
  const clinicName = useMemo(
    () =>
      session?.memberships
        .find((m) => m.organizationId === selection.orgId)
        ?.clinics.find((c) => c.id === selection.clinicId)?.name ?? '',
    [session, selection],
  );
  const sample = { primeiro_nome: t('marketing.preview.sampleName'), clinica: clinicName };

  if (!options || !segments) return <Skeleton height={320} />;
  const waAvailable = options.whatsapp.sender !== 'none';

  return (
    <div className="mkt-form">
      <Field label={t('marketing.form.name')} required error={fieldText(t, error, 'name')}>
        <TextInput value={values.name} maxLength={120} onChange={(e) => set('name', e.target.value)} />
      </Field>

      <Field
        label={t('marketing.form.segment')}
        required
        error={fieldText(t, error, 'segmentId')}
        hint={
          can(P.segmentManage) ? (
            <Link href="/marketing/publicos/novo" scroll={false}>
              {t('marketing.form.newSegment')}
            </Link>
          ) : undefined
        }
      >
        <Select
          value={values.segmentId}
          onValueChange={(v) => set('segmentId', v)}
          placeholder={segments.length ? undefined : t('marketing.form.noSegments')}
          options={segments.map((s) => ({
            value: s.id,
            label: s.name,
            description:
              s.lastCount !== null ? t('marketing.segments.lastCount', { n: s.lastCount }) : undefined,
          }))}
        />
      </Field>

      <Field label={t('marketing.form.channel')} required>
        <SegmentedControl
          aria-label={t('marketing.form.channel')}
          value={values.channel}
          onValueChange={(v) => set('channel', v)}
          options={[
            { value: 'whatsapp', label: t('marketing.channel.whatsapp'), disabled: !waAvailable },
            { value: 'email', label: t('marketing.channel.email'), disabled: !options.email.available },
          ]}
        />
      </Field>

      {values.channel === 'whatsapp' && !waAvailable && (
        <p className="mkt-note" data-tone="warn">
          {t('marketing.blocker.channel_not_connected')}{' '}
          <Link href="/mensagens/configuracoes?secao=canal">{t('marketing.form.connectChannel')}</Link>
        </p>
      )}

      {values.channel === 'whatsapp' ? (
        <>
          {options.whatsapp.templates.length === 0 ? (
            <p className="mkt-note" data-tone="warn">
              {t('marketing.form.noTemplates')}{' '}
              <Link href="/mensagens/configuracoes?secao=modelos">{t('marketing.form.openTemplates')}</Link>
            </p>
          ) : (
            <Field
              label={t('marketing.form.template')}
              required
              error={fieldText(t, error, 'templateKey')}
              hint={t('marketing.form.templateHint')}
            >
              <Select
                value={values.templateKey ?? ''}
                onValueChange={(v) => {
                  const tpl = options.whatsapp.templates.find((x) => x.key === v);
                  onChange({
                    ...values,
                    templateKey: v,
                    templateParams: Array.from(
                      { length: tpl?.paramCount ?? 0 },
                      (_, i) => values.templateParams[i] ?? '',
                    ),
                  });
                }}
                options={options.whatsapp.templates.map((x) => ({
                  value: x.key,
                  label: x.name,
                  description: x.language,
                }))}
              />
            </Field>
          )}
          {template &&
            Array.from({ length: template.paramCount }, (_, i) => (
              <Field
                key={i}
                label={t('marketing.form.param', { n: i + 1 })}
                required
                error={fieldText(t, error, `templateParams.${i}`, 'templateParams')}
                hint={
                  i === 0
                    ? t('marketing.form.variablesHint', {
                        list: options.variables.map((v) => `{${v}}`).join(' '),
                      })
                    : undefined
                }
              >
                <TextInput
                  value={values.templateParams[i] ?? ''}
                  maxLength={500}
                  onChange={(e) => {
                    const next = [...values.templateParams];
                    next[i] = e.target.value;
                    set('templateParams', next);
                  }}
                />
              </Field>
            ))}
        </>
      ) : (
        <>
          <Field label={t('marketing.form.subject')} required error={fieldText(t, error, 'emailSubject')}>
            <TextInput
              value={values.emailSubject}
              maxLength={200}
              onChange={(e) => set('emailSubject', e.target.value)}
            />
          </Field>
          <Field
            label={t('marketing.form.body')}
            required
            error={fieldText(t, error, 'emailBody')}
            hint={t('marketing.form.variablesHint', {
              list: options.variables.map((v) => `{${v}}`).join(' '),
            })}
          >
            <Textarea
              value={values.emailBody}
              rows={8}
              maxLength={5000}
              onChange={(e) => set('emailBody', e.target.value)}
            />
          </Field>
          <p className="mkt-muted">{t('marketing.form.emailFooter')}</p>
        </>
      )}

      <Field
        label={t('marketing.form.schedule')}
        optional
        hint={t('marketing.form.scheduleHint')}
        error={fieldText(t, error, 'scheduledAt')}
      >
        <TextInput
          type="datetime-local"
          value={values.scheduledLocal}
          onChange={(e) => set('scheduledLocal', e.target.value)}
        />
      </Field>

      <section className="mkt-preview" aria-label={t('marketing.preview.title')}>
        <Eyebrow>{t('marketing.preview.title')}</Eyebrow>
        {values.channel === 'whatsapp' ? (
          template ? (
            <p className="mkt-preview__bubble">
              {previewVariables(
                renderTemplate(
                  template.bodyText,
                  values.templateParams.map((p) => p || '…'),
                ),
                sample,
              )}
            </p>
          ) : (
            <p className="mkt-muted">{t('marketing.preview.pickTemplate')}</p>
          )
        ) : (
          <>
            <p className="mkt-preview__subject">{previewVariables(values.emailSubject, sample) || '…'}</p>
            <p className="mkt-preview__bubble">{previewVariables(values.emailBody, sample) || '…'}</p>
          </>
        )}
        <span className="mkt-muted">{t('marketing.preview.sampleNote')}</span>
      </section>
    </div>
  );
}

/** "Ask the AI for a draft": the goal, then the maximum cost, then the call (law 15); the person edits the result. */
export function AiDraftPanel({
  values,
  onDraft,
}: {
  values: CampaignValues;
  onDraft: (v: CampaignValues, rationale: string) => void;
}) {
  const { t } = useApp();
  const { call } = useApi();
  const toast = useToast();
  const f = useMktFormat();
  const [goal, setGoal] = useState('');
  const [cost, setCost] = useState<AiCost | null>(null);
  const [busy, setBusy] = useState(false);
  const ready = !!values.segmentId && goal.trim().length >= 5;
  const req = { segmentId: values.segmentId, channel: values.channel, goal: goal.trim() };

  const estimate = async () => {
    setBusy(true);
    try {
      setCost(await call((api) => api.POST('/marketing/ai-drafts/estimate', { body: req })));
    } catch (e) {
      toast.error(errorText(t, e));
    } finally {
      setBusy(false);
    }
  };

  const run = async () => {
    if (!cost) return;
    setBusy(true);
    try {
      const r = await call((api) =>
        api.POST('/marketing/ai-drafts', { body: { ...req, acceptedMaxCents: cost.maxAmountCents } }),
      );
      setCost(null);
      if (r.status !== 'completed' || !r.draft) {
        toast.error(t(r.errorCode === 'ai_unavailable' ? 'marketing.ai.unavailable' : 'marketing.ai.failed'));
        return;
      }
      const d = r.draft;
      onDraft(
        {
          ...values,
          name: d.name,
          templateKey: values.channel === 'whatsapp' ? (d.templateKey ?? null) : null,
          templateParams: values.channel === 'whatsapp' ? (d.templateParams ?? []) : [],
          emailSubject: values.channel === 'email' ? (d.emailSubject ?? '') : '',
          emailBody: values.channel === 'email' ? (d.emailBody ?? '') : '',
          aiRunId: r.id,
        },
        d.rationale,
      );
      toast.success(t('marketing.ai.draftReady'));
    } catch (e) {
      if (e instanceof ApiError && e.code === 'conflict' && e.details.reason === 'estimate_changed') {
        setCost({
          ...cost,
          maxAmountCents: Number(e.details.maxAmountCents),
          currency: String(e.details.currency),
        });
      }
      toast.error(errorText(t, e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="mkt-fieldset" aria-label={t('marketing.ai.draftTitle')}>
      <Eyebrow>{t('marketing.ai.draftTitle')}</Eyebrow>
      <Field
        label={t('marketing.ai.goal')}
        hint={values.segmentId ? t('marketing.ai.goalHint') : t('marketing.ai.pickSegment')}
      >
        <Textarea
          value={goal}
          rows={2}
          maxLength={500}
          onChange={(e) => {
            setGoal(e.target.value);
            setCost(null);
          }}
        />
      </Field>
      {cost ? (
        <AiCostConfirm
          cost={cost}
          f={f}
          busy={busy}
          onConfirm={() => void run()}
          onCancel={() => setCost(null)}
        />
      ) : (
        <div className="mkt-actions">
          <Button size="sm" variant="nacre" disabled={!ready} loading={busy} onClick={() => void estimate()}>
            {t('marketing.ai.draftAsk')}
          </Button>
        </div>
      )}
      {values.aiRunId && (
        <Pill size="sm" tone="ink">
          {t('marketing.ai.assisted')}
        </Pill>
      )}
    </section>
  );
}
