'use client';

import { Button, useToast } from '@af/ui';
import { useRouter, useSearchParams } from 'next/navigation';
import { useEffect, useMemo, useState } from 'react';
import { RouteSheet } from '@/components/overlay/RouteOverlay';
import type { MessageKey } from '@/i18n';
import { useApi } from '@/lib/api/client';
import { useApp } from '@/lib/app-context';
import {
  AiDraftPanel,
  CampaignForm,
  campaignBody,
  EMPTY_VALUES,
  useCampaignSources,
  type CampaignValues,
} from './CampaignForm';
import { errorText, P, useMktFormat } from './shared';
import { campaignHref, modelFilters, PROCEDURE_CATEGORIES, type Segment, type SegmentCount } from './types';
import './marketing.css';

/**
 * A new campaign (sheet over the campaigns list). `?modelo=manutencao&categoria=toxin` or
 * `?modelo=reativacao` (from an insight) proposes the matching audience, which a person creates with
 * one click; `?publico=<id>` starts from an existing audience. Saving makes a draft: nothing is sent
 * until a permitted person reviews the cost and confirms (law 15).
 */
export function NewCampaignSheet({ mode }: { mode: 'intercepted' | 'page' }) {
  const { t } = useApp();
  return (
    <RouteSheet
      mode={mode}
      parentHref="/marketing/campanhas"
      size="lg"
      title={t('marketing.campaigns.new')}
      eyebrow={t('marketing.title')}
    >
      <NewCampaignBody />
    </RouteSheet>
  );
}

function NewCampaignBody() {
  const { t, can } = useApp();
  const { call } = useApi();
  const router = useRouter();
  const toast = useToast();
  const params = useSearchParams();
  const model = params.get('modelo');
  const category = params.get('categoria');
  const suggested = useMemo(() => modelFilters(model, category), [model, category]);
  const { options, segments } = useCampaignSources();
  const [created, setCreated] = useState<Segment[]>([]);

  const [rationale, setRationale] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);

  const categoryLabel =
    category && (PROCEDURE_CATEGORIES as readonly string[]).includes(category)
      ? t(`marketing.category.${category}` as MessageKey)
      : '';
  const modelName =
    model === 'manutencao'
      ? t('marketing.model.maintenance', { category: categoryLabel })
      : model === 'reativacao'
        ? t('marketing.model.reactivation')
        : '';

  // The insight's model also names the campaign (the person can change it).
  const [values, setValues] = useState<CampaignValues>(() => ({
    ...EMPTY_VALUES,
    name: modelName,
    segmentId: params.get('publico') ?? '',
  }));

  // Default channel once the options arrive: WhatsApp when connected, otherwise e-mail.
  const [channelSet, setChannelSet] = useState(false);
  if (options && !channelSet) {
    setChannelSet(true);
    if (options.whatsapp.sender === 'none' && options.email.available)
      setValues((v) => ({ ...v, channel: 'email' }));
  }

  const allSegments = segments
    ? [...created, ...segments.filter((s) => !created.some((c) => c.id === s.id))]
    : null;

  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      const c = await call((api) => api.POST('/marketing/campaigns', { body: campaignBody(values) }));
      toast.success(t('marketing.campaign.created'));
      router.replace(campaignHref(c.id), { scroll: false });
    } catch (e) {
      setError(e);
      toast.error(errorText(t, e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="mkt-form">
      {suggested && !values.segmentId && (
        <SuggestedSegment
          name={modelName}
          filters={suggested}
          onCreated={(s) => {
            setCreated((prev) => [s, ...prev]);
            setValues((v) => ({ ...v, segmentId: s.id }));
          }}
        />
      )}
      <CampaignForm
        values={values}
        onChange={setValues}
        options={options}
        segments={allSegments}
        error={error}
      />
      {can(P.ai) && (
        <AiDraftPanel
          values={values}
          onDraft={(v, why) => {
            setValues(v);
            setRationale(why);
          }}
        />
      )}
      {rationale && (
        <p className="mkt-note" data-tone="ok">
          <strong>{t('marketing.ai.rationale')}</strong> {rationale}
        </p>
      )}
      <p className="mkt-muted">{t('marketing.form.nothingSent')}</p>
      <div className="mkt-actions">
        <Button
          loading={busy}
          disabled={!values.name.trim() || !values.segmentId}
          onClick={() => void save()}
        >
          {t('marketing.form.saveDraft')}
        </Button>
      </div>
    </div>
  );
}

/** The audience an insight proposes, with its live count; created only when the person asks. */
function SuggestedSegment({
  name,
  filters,
  onCreated,
}: {
  name: string;
  filters: NonNullable<ReturnType<typeof modelFilters>>;
  onCreated: (s: Segment) => void;
}) {
  const { t, can, selection } = useApp();
  const { call } = useApi();
  const toast = useToast();
  const f = useMktFormat();
  const [count, setCount] = useState<SegmentCount | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    call((api) =>
      api.POST('/marketing/segments/count', { body: { filters, clinicId: selection.clinicId } }),
    ).then(setCount, () => setCount(null));
  }, [call, filters, selection.clinicId]);

  const create = async () => {
    setBusy(true);
    try {
      const s = await call((api) =>
        api.POST('/marketing/segments', { body: { name, clinicId: selection.clinicId, filters } }),
      );
      toast.success(t('marketing.segment.created'));
      onCreated(s);
    } catch (e) {
      toast.error(errorText(t, e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="mkt-cost" role="group" aria-label={t('marketing.model.title')}>
      <span className="mkt-muted">{t('marketing.model.title')}</span>
      <strong>{name}</strong>
      {count && (
        <span className="mkt-muted">
          {t('marketing.segments.countLine', {
            matched: f.num(count.matched),
            whatsapp: f.num(count.eligible.whatsapp),
            email: f.num(count.eligible.email),
          })}
        </span>
      )}
      {can(P.segmentManage) ? (
        <div className="mkt-actions">
          <Button size="sm" variant="ghost" loading={busy} onClick={() => void create()}>
            {t('marketing.model.create')}
          </Button>
        </div>
      ) : (
        <span className="mkt-muted">{t('marketing.model.needsPermission')}</span>
      )}
    </div>
  );
}
