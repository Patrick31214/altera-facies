'use client';

import { Button, Card, Icon, Pill, TopBar, formatMoney, useToast } from '@af/ui';
import { Camera, ChatCircleText, Cube, Sparkle } from '@af/ui/icons';
import { useRouter } from 'next/navigation';
import { useEffect, useId, useMemo, useState } from 'react';
import { ClinicTopActions } from '@/components/shell/ClinicShell';
import { FaceAiView } from '@/features/face-ai/FaceAiView';
import { useApi } from '@/lib/api/client';
import { useApp } from '@/lib/app-context';
import { lazyView } from '@/lib/lazy';
import { useUrlParam } from '../studio/urlState';
import { ActionError } from './ActionError';
import type { ApiFaceAi } from './apiTypes';
import { treatmentRegionLabel } from './choices';
import { hasValidConsent, type ConsentRow } from './consents';
import { confirmedPrice, priceInForce, priceText, type PriceState } from './price';
import { photoOf, proposalsOf, reportOf, viewState } from './faceAiData';
import { PlanDraftSheet, UrlSheetGate } from './lazySheets';
import { useFace3dEvents } from './useFace3dEvents';
import './pages.css';

/* Shown only while the face consent is missing: its code loads when it is needed. */
const FaceConsentCard = lazyView(() => import('./FaceConsentCard').then((m) => m.FaceConsentCard));

export interface FaceAiPageProps {
  readonly patientId: string;
  readonly patientName: string;
  readonly data: ApiFaceAi;
  /** Inputs of a new analysis: the latest standardized photos and the latest 3D head (null: no front photo yet). */
  readonly inputs: { photos: { front: string; frown?: string; raise_brows?: string; smile?: string; squint?: string }; reconstructionId: string | null } | null;
  readonly currency: string;
  /** Shown before the taps: one analysis, and the most the AI explanation of the shown analysis can cost. */
  readonly prices: { readonly analysis: PriceState; readonly explain: PriceState };
  /** The patient's consents (null: unknown, the server decides and its refusal opens the consent card). */
  readonly consents: readonly ConsentRow[] | null;
  readonly can: {
    readonly analyse: boolean;
    readonly explain: boolean;
    readonly photos: boolean;
    readonly plan: boolean;
    readonly studio: boolean;
    readonly consentRecord: boolean;
  };
}

const ANALYSIS_POLL_MS = 10_000;

/**
 * Face AI · analysis and proposals (screen 3) for one patient: the frontal analysis and proportions, the three
 * proposals with illustrative simulations, the AI explanation on request, and the proposal → Beauty Plan draft
 * the professional reviews. Analysing and explaining cost money: each runs only from an explicit tap.
 */
export function FaceAiPage({ patientId, patientName, data, inputs, currency, prices, consents, can }: FaceAiPageProps) {
  const { t, locale } = useApp();
  const { call } = useApi();
  const toast = useToast();
  const router = useRouter();
  const [, openPlan] = useUrlParam('plano');
  const [busy, setBusy] = useState<'analyse' | 'explain' | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [explanation, setExplanation] = useState<{ analysisId: string; text: string } | null>(null);
  const [created, setCreated] = useState<{ id: string; title: string; total: { amountCents: number; currency: string } } | null>(null);
  const costsId = useId();
  // Prices in force: the server's, replaced by the one a `price_changed` refusal carries (per analysis for the AI).
  // A fresher price replaces the server's until the page is read again (a refresh brings the price in force).
  const [analysisOverride, setAnalysisOverride] = useState<{ from: PriceState; state: PriceState } | null>(null);
  const analysisPrice = analysisOverride && analysisOverride.from === prices.analysis ? analysisOverride.state : prices.analysis;
  const setAnalysisPrice = (state: PriceState) => setAnalysisOverride({ from: prices.analysis, state });
  const [explainPrice, setExplainPrice] = useState<{ analysisId: string | null; state: PriceState }>({ analysisId: null, state: prices.explain });
  // Consent for the face analysis (LGPD): asked here before "Analisar" when it is missing.
  const [consentGiven, setConsentGiven] = useState(false);
  const [askConsent, setAskConsent] = useState(false);
  const needsConsent = !consentGiven && consents !== null && !hasValidConsent(consents, 'face_capture');

  const report = useMemo(() => reportOf(data.report), [data.report]);
  const proposals = useMemo(
    () =>
      proposalsOf(data.tiers, {
        kind: (k) => t(`face3dPages.kind.${k}`),
        region: (id) => treatmentRegionLabel(t, id),
        range: (min, max, unit) =>
          t(unit === 'U' ? 'face3dPages.range.U' : 'face3dPages.range.ml', {
            min: min.toLocaleString(locale, { maximumFractionDigits: 2 }),
            max: max.toLocaleString(locale, { maximumFractionDigits: 2 }),
          }),
      }),
    [data.tiers, t, locale],
  );
  const analysisId = data.analysis?.state === 'succeeded' ? data.analysis.id : null;
  const explainState = explainPrice.analysisId === analysisId && explainPrice.analysisId !== null ? explainPrice.state : prices.explain;
  const shownExplanation = explanation && explanation.analysisId === analysisId ? explanation.text : data.explanation;

  useFace3dEvents((e) => {
    if (e.type === 'face3d.analysis.finished' && e.patientId === patientId && e.kind === 'face_ai') router.refresh();
  });
  // Without realtime (offline, proxy), a running analysis is re-read every 10 s.
  const activeId = data.active?.id ?? null;
  useEffect(() => {
    if (!activeId) return;
    const timer = setInterval(() => {
      void call((api) => api.GET('/patients/{patientId}/face-ai', { params: { path: { patientId } } }))
        .then((r) => {
          if (!r.active || r.active.id !== activeId) router.refresh();
        })
        .catch(() => undefined);
    }, ANALYSIS_POLL_MS);
    return () => clearInterval(timer);
  }, [activeId, call, patientId, router]);

  const analyse = async () => {
    const price = confirmedPrice(analysisPrice);
    if (!inputs || price === undefined) return;
    if (needsConsent) {
      setAskConsent(true);
      return;
    }
    setBusy('analyse');
    setError(null);
    try {
      await call((api) =>
        api.POST('/patients/{patientId}/face-ai/analyses', {
          params: { path: { patientId } },
          body: { photos: inputs.photos, ...(inputs.reconstructionId ? { reconstructionId: inputs.reconstructionId } : {}), confirmedPrice: price },
        }),
      );
      toast.success(t('face3dPages.faceAi.started'));
      router.refresh();
    } catch (e) {
      const inForce = priceInForce(e);
      if (inForce) setAnalysisPrice(inForce);
      if ((e as { code?: unknown } | null)?.code === 'consent_required') setAskConsent(true);
      setError(e);
    } finally {
      setBusy(null);
    }
  };

  const explain = async () => {
    const price = confirmedPrice(explainState);
    if (!analysisId || price === undefined) return;
    setBusy('explain');
    setError(null);
    try {
      const r = await call((api) => api.POST('/face-ai/analyses/{analysisId}/explain', { params: { path: { analysisId } }, body: { confirmedMaxCost: price } }));
      setExplanation({ analysisId, text: r.explanation });
      toast.success(t('face3dPages.faceAi.explained', { cost: formatMoney(r.cost.amountCents, r.cost.currency, locale) }));
    } catch (e) {
      const inForce = priceInForce(e);
      if (inForce) setExplainPrice({ analysisId, state: inForce });
      setError(e);
    } finally {
      setBusy(null);
    }
  };

  // Re-reads a price the page could not get (law 15: a paid button is usable only with its price on screen).
  const reloadPrices = async () => {
    if (can.analyse && analysisPrice.kind === 'unknown')
      await call((api) => api.GET('/face-ai/analyses/price')).then((r) => setAnalysisPrice({ kind: 'ready', price: r.unitPrice }), () => undefined);
    if (can.explain && analysisId && explainState.kind === 'unknown')
      await call((api) => api.GET('/face-ai/analyses/{analysisId}/explain/price', { params: { path: { analysisId } } })).then(
        (r) => setExplainPrice({ analysisId, state: { kind: 'ready', price: r.maxCost } }),
        () => undefined,
      );
  };

  const fmtPrice = (p: { amountCents: number; currency: string }) => formatMoney(p.amountCents, p.currency, locale);
  const analysisCostText = priceText(analysisPrice, fmtPrice, {
    amount: (amount) => t('face3dPages.faceAi.analysisCost', { amount }),
    generic: t('face3dPages.faceAi.analysisCostGeneric'),
    unknown: `${t('face3dPages.faceAi.analysisCostGeneric')} · ${t('face3dPages.price.unknown')}`,
  });
  const explainCostText = priceText(explainState, fmtPrice, {
    amount: (amount) => t('face3dPages.faceAi.explainCost', { amount }),
    generic: t('face3dPages.faceAi.explainCostGeneric'),
    unknown: `${t('face3dPages.faceAi.explainCostGeneric')} · ${t('face3dPages.price.unknown')}`,
  });
  const showAnalysisCost = can.analyse && inputs !== null;
  const showExplainCost = can.explain && analysisId !== null;
  const priceMissing = (showAnalysisCost && analysisPrice.kind === 'unknown') || (showExplainCost && explainState.kind === 'unknown');

  const running = data.active !== null;
  return (
    <div className="page">
      <TopBar title={t('faceAi.title')} subtitle={[patientName, data.basisLabel].filter(Boolean).join(' · ')} actions={<ClinicTopActions />}>
        <div className="f3p-faceai-actions">
          {can.photos && (
            <Button size="sm" variant="ghost" href={`/face-ai/${patientId}/fotos`} leadingIcon={<Icon icon={Camera} />}>
              {t('face3dPages.faceAi.photos')}
            </Button>
          )}
          {can.analyse && report && (
            <Button
              size="sm"
              variant="ghost"
              loading={busy === 'analyse'}
              disabled={!inputs || running || analysisPrice.kind === 'unknown'}
              aria-describedby={costsId}
              leadingIcon={<Icon icon={Sparkle} />}
              onClick={() => void analyse()}
            >
              {running ? t('faceAi.runningTitle') : t('face3dPages.faceAi.reanalyse')}
            </Button>
          )}
          {can.explain && analysisId && (
            <Button
              size="sm"
              variant="ghost"
              loading={busy === 'explain'}
              disabled={explainState.kind === 'unknown'}
              aria-describedby={costsId}
              leadingIcon={<Icon icon={ChatCircleText} />}
              onClick={() => void explain()}
            >
              {shownExplanation ? t('face3dPages.faceAi.explainAgain') : t('face3dPages.faceAi.explain')}
            </Button>
          )}
          {can.studio && (
            <Button size="sm" variant="ghost" href={`/estudio-3d/${patientId}`} leadingIcon={<Icon icon={Cube} />}>
              {t('face3dPages.faceAi.studio')}
            </Button>
          )}
        </div>
        {showAnalysisCost || showExplainCost ? (
          <ul className="f3p-costs" id={costsId}>
            {showAnalysisCost && <li>{analysisCostText}</li>}
            {showExplainCost && <li>{explainCostText}</li>}
            <li>
              {t('face3dPages.faceAi.costRule')}
              {priceMissing && (
                <Button size="sm" variant="quiet" className="f3p-costs__retry" onClick={() => void reloadPrices()}>
                  {t('face3dPages.price.retry')}
                </Button>
              )}
            </li>
          </ul>
        ) : (
          <p className="f3p-cost">{t('face3dPages.faceAi.costNote')}</p>
        )}
      </TopBar>

      {askConsent && needsConsent && (
        <FaceConsentCard
          patientId={patientId}
          sessionId={null}
          canRecord={can.consentRecord}
          onRecorded={() => {
            setConsentGiven(true);
            setAskConsent(false);
            setError(null);
            toast.success(t('face3dPages.consent.faceAnalysis.recorded'));
          }}
        />
      )}

      {!inputs && can.analyse && (
        <Card className="f3p-banner" eyebrow={t('face3dPages.faceAi.needPhotosEyebrow')}>
          <p className="f3p-muted">{t('face3dPages.faceAi.needPhotos')}</p>
          {can.photos && (
            <Button size="sm" variant="nacre" href={`/face-ai/${patientId}/fotos`} leadingIcon={<Icon icon={Camera} />}>
              {t('face3dPages.faceAi.photos')}
            </Button>
          )}
        </Card>
      )}
      {created && (
        <Card className="f3p-banner" eyebrow={t('face3dPages.plan.createdEyebrow')} actions={<Pill tone="ok">{t('face3dPages.plan.draft')}</Pill>}>
          <p>
            <strong>{created.title}</strong> · {formatMoney(created.total.amountCents, created.total.currency, locale)}
          </p>
          <Button size="sm" variant="ghost" href={`/beauty-plans?plano=${created.id}`}>
            {t('face3dPages.plan.open')}
          </Button>
        </Card>
      )}
      <ActionError error={error} className="f3p-banner" />

      <FaceAiView
        sourceLabel={data.basisLabel ?? t('face3dPages.faceAi.noBasis')}
        photo={photoOf(data.photo)}
        report={report}
        proposals={proposals}
        explanation={shownExplanation}
        state={viewState(data)}
        canAnalyse={can.analyse && inputs !== null && analysisPrice.kind === 'ready'}
        onAnalyse={() => void analyse()}
        analyseCost={analysisPrice.kind === 'ready' && analysisPrice.price ? t('face3dPages.faceAi.analyseCost', { amount: fmtPrice(analysisPrice.price) }) : undefined}
        canBuildPlan={can.plan && analysisId !== null}
        onBuildPlan={(tier) => openPlan(tier)}
        locale={locale}
      />
      {analysisId && can.plan && (
        <UrlSheetGate param="plano">
          <PlanDraftSheet analysisId={analysisId} patientId={patientId} currency={currency} onCreated={setCreated} />
        </UrlSheetGate>
      )}
    </div>
  );
}
