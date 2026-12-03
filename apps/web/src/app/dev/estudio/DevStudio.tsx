'use client';

import { useMemo, useState } from 'react';
import {
  PACK_LAYER_IDS,
  PRODUCT_LABEL_PREFIX,
  type FaceSourceId,
  type PlannedPointView,
  type StudioHead,
} from '@/features/face3d/model';
import { STUDIO_TABS, type FaceStudioProps, type PointFormValues, type StudioTab } from '@/features/face3d/studio/types';
import dynamic from 'next/dynamic';
import { EngineLoading } from '@/components/EngineLoading';

// Client-only engine (WebGL): loaded after the page is interactive (first-load budget).
const FaceStudio = dynamic(() => import('@/features/face3d/studio/FaceStudio').then((m) => m.FaceStudio), {
  ssr: false,
  loading: () => <EngineLoading height="100%" />,
});
import { useUrlParam } from '@/features/face3d/studio/urlState';

/** DEVELOPMENT SEED of the Studio preview (in memory only, never product data). */
export interface DevSeed {
  readonly points: PlannedPointView[];
  readonly perVertexMm: number[];
}

const HEAD: StudioHead = {
  reconstructionId: 'dev-synthetic-head',
  source: 'patient_photos',
  fidelity: 'estimated',
  accuracyMm: null,
  capturedAt: '2026-11-26T14:02:00Z',
  headUrl: '/dev/estudio/head.glb',
  landmarksUrl: null,
  measurementsUrl: null,
  regionsUrl: null,
  regionMapUrl: null,
  // No licensed anatomy pack in development: every pack layer is "Em breve", never faked.
  layers: PACK_LAYER_IDS.map((id) => ({ id, status: 'not_installed' as const, url: null })),
  anchorsUrl: null,
};

const MAPPING_CHOICES = {
  products: [
    {
      id: 'dev-tox-a',
      kind: 'toxin' as const,
      name: 'Toxina A',
      unit: 'U' as const,
      lots: [{ id: 'dev-lot-tx', code: 'TX-88A1', expiresOn: '2027-06-30' }],
    },
    {
      id: 'dev-ah',
      kind: 'filler' as const,
      name: 'AH',
      unit: 'ml' as const,
      lots: [{ id: 'dev-lot-ah', code: 'AH-23F9', expiresOn: '2027-03-31' }],
    },
    {
      id: 'dev-bio',
      kind: 'biostimulator' as const,
      name: 'Bioestimulador',
      unit: 'vial' as const,
      lots: [],
    },
    {
      id: 'dev-hya',
      kind: 'hyaluronidase' as const,
      name: 'Hialuronidase',
      unit: 'U' as const,
      lots: [{ id: 'dev-lot-hy', code: 'HY-1102', expiresOn: null }],
    },
  ],
  depths: ['intramuscular', 'subdérmico', 'superficial', 'submucoso', 'supraperiosteal'].map((label) => ({
    id: label,
    label,
  })),
  techniques: ['bolus', 'retroinjeção', 'leque', 'microgotas'].map((label) => ({ id: label, label })),
  muscles: [
    { id: 'procerus', label: 'prócero' },
    { id: 'corrugator_left', label: 'corrugador E' },
    { id: 'frontalis', label: 'frontal' },
    { id: 'orbicularis_oculi_left', label: 'orbicular do olho E' },
  ],
};

let counter = 0;

/** The dev preview: FaceStudio with the synthetic head and editable in-memory points. */
export function DevStudio({ seed }: { seed: DevSeed }) {
  const [tabParam, setTabParam] = useUrlParam('aba');
  const tab: StudioTab = STUDIO_TABS.includes(tabParam as StudioTab) ? (tabParam as StudioTab) : 'anatomy';
  const [source, setSource] = useState<FaceSourceId>('patient_photos');
  const [points, setPoints] = useState<PlannedPointView[]>(seed.points);
  const perVertexMm = useMemo(() => Float32Array.from(seed.perVertexMm), [seed.perVertexMm]);

  const toPoint = (
    id: string,
    label: string,
    anchor: PlannedPointView['anchor'],
    form: PointFormValues,
  ): PlannedPointView => ({
    id,
    label,
    regionId: form.regionId ?? 'forehead',
    productKind: form.productKind,
    productName: form.productName,
    quantity: form.quantity,
    depth: MAPPING_CHOICES.depths.find((d) => d.id === form.depthId)?.label ?? null,
    technique: MAPPING_CHOICES.techniques.find((d) => d.id === form.techniqueId)?.label ?? null,
    lotCode: form.lotCode,
    anchor,
    targetMuscleId: form.targetMuscleId,
    status: 'planned',
  });

  const props: FaceStudioProps = {
    patient: {
      id: 'dev-patient',
      name: 'Paciente de desenvolvimento',
      ageYears: 34,
      avatarUrl: null,
      sessionLine: 'Sessão 3 · 26 nov 2026 · seed de desenvolvimento',
    },
    backHref: '/dev/ui',
    sources: [
      {
        id: 'patient_photos',
        status: 'ready',
        head: HEAD,
        label: 'Paciente · 3D estimado',
        detail: 'seed de desenvolvimento',
      },
      { id: 'model_female', status: 'not_available', label: 'Modelo feminino' },
      { id: 'model_male', status: 'not_available', label: 'Modelo masculino' },
    ],
    activeSource: source,
    onSourceChange: setSource,
    tab,
    onTabChange: (next) => setTabParam(next),
    mapping: {
      sessionLabel: 'Sessão 3',
      points,
      costs: { productCostCents: 61200, patientInvestmentCents: 348000, currency: 'BRL' },
      history: [{ id: 'dev-h1', at: '2026-11-26T14:10:00Z', title: 'Mapa criado (seed de desenvolvimento)' }],
      editable: true,
      ...MAPPING_CHOICES,
    },
    onAddPoint: (anchor, form) => {
      const prefix = PRODUCT_LABEL_PREFIX[form.productKind];
      const next = points.filter((p) => p.label.startsWith(prefix)).length + 1;
      counter += 1;
      setPoints((list) => [...list, toPoint(`dev-new-${counter}`, `${prefix}${next}`, anchor, form)]);
    },
    onUpdatePoint: (id, form, anchor) => {
      setPoints((list) => list.map((p) => (p.id === id ? toPoint(id, p.label, anchor, form) : p)));
    },
    onRemovePoint: (id) => setPoints((list) => list.filter((p) => p.id !== id)),
    onSaveMap: () => undefined,
    onPresent: () => undefined,
    onCompareSessions: () => setTabParam('evolution'),
    safety: {
      items: [
        { id: 'hyaluronidase', label: 'Hialuronidase em estoque · 2 frascos', ok: true },
        { id: 'consent', label: 'Termo assinado · ICP-Brasil', ok: true },
        { id: 'anamnesis', label: 'Anamnese sem contraindicações', ok: true },
      ],
      emergencyHref: '/dev/estudio?emergencia=1',
    },
    timeline: [
      { id: 's1', label: '12 mar · Sessão 1', state: 'done', href: '/dev/estudio?sessao=1' },
      { id: 'r1', label: '26 mar · Retorno', state: 'done', href: '/dev/estudio?sessao=r1' },
      { id: 's2', label: '10 jun · Sessão 2', state: 'done', href: '/dev/estudio?sessao=2' },
      { id: 's3', label: '26 nov · Sessão 3', state: 'current', href: '/dev/estudio' },
      { id: 'r2', label: '10 dez · Reavaliação', state: 'upcoming', href: '/dev/estudio?sessao=r2' },
    ],
    evolution: {
      baselineLabel: 'Sessão 1 (seed)',
      compareLabel: 'Sessão 3 (seed)',
      perVertexMm,
      regions: [],
    },
    permissions: {
      editPoints: true,
      saveMap: true,
      present: true,
      compareSessions: true,
      simulate: true,
      viewCosts: true,
      exportImage: true,
      ar: true,
    },
    arHref: null,
  };
  return <FaceStudio {...props} />;
}
