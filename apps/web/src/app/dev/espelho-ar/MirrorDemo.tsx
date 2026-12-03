'use client';

import dynamic from 'next/dynamic';
import { EngineLoading } from '@/components/EngineLoading';
import { useEffect, useMemo, useState } from 'react';
import type { ArMirrorRecordingMeta, MirrorLayerInput } from '@/features/ar-mirror';
import type { PlannedPointView } from '@/features/face3d/model';

// Client-only engine (camera, WebGL): loaded after the page is interactive (first-load budget).
const ArMirror = dynamic(() => import('@/features/ar-mirror').then((m) => m.ArMirror), {
  ssr: false,
  loading: () => <EngineLoading height="100%" />,
});

const anchor = { vertices: [0, 1, 2], barycentric: [1, 0, 0], depthMm: 0 } as const;

/** Development seed: the plan of the mockup (screen 7). */
const POINTS: PlannedPointView[] = [
  {
    id: 'dev-t1',
    label: 'T1',
    regionId: 'glabella',
    productKind: 'toxin',
    productName: null,
    quantity: { value: 4, unit: 'U' },
    depth: null,
    technique: null,
    lotCode: null,
    anchor,
    targetMuscleId: 'procerus',
    status: 'planned',
  },
  {
    id: 'dev-t2',
    label: 'T2',
    regionId: 'glabella',
    productKind: 'toxin',
    productName: null,
    quantity: { value: 8, unit: 'U' },
    depth: null,
    technique: null,
    lotCode: null,
    anchor,
    targetMuscleId: 'corrugator',
    status: 'planned',
  },
  {
    id: 'dev-t3',
    label: 'T3',
    regionId: 'forehead',
    productKind: 'toxin',
    productName: null,
    quantity: { value: 6, unit: 'U' },
    depth: null,
    technique: null,
    lotCode: null,
    anchor,
    targetMuscleId: 'frontalis',
    status: 'planned',
  },
  {
    id: 'dev-t4',
    label: 'T4',
    regionId: 'periorbital_left',
    productKind: 'toxin',
    productName: null,
    quantity: { value: 10, unit: 'U' },
    depth: null,
    technique: null,
    lotCode: null,
    anchor,
    targetMuscleId: 'orbicularis_oculi_left',
    status: 'planned',
  },
];

const NOT_INSTALLED: MirrorLayerInput[] = [
  { id: 'muscles', status: 'not_installed' },
  { id: 'arteries', status: 'not_installed' },
  { id: 'veins', status: 'not_installed' },
  { id: 'nerves', status: 'not_installed' },
];

interface Recording {
  url: string;
  meta: ArMirrorRecordingMeta;
}

/** Development preview of the AR mirror with seed data (no API). */
export function MirrorDemo() {
  const [granted, setGranted] = useState(false);
  const [diagnostic, setDiagnostic] = useState(false);
  const [packUrl, setPackUrl] = useState<string | null>(null);
  const [recording, setRecording] = useState<Recording | null>(null);
  const [withPlan, setWithPlan] = useState(true);

  useEffect(() => {
    if (!diagnostic) return;
    let url: string | null = null;
    let cancelled = false;
    void import('./diagnosticPack')
      .then((m) => m.buildDiagnosticPackUrl())
      .then((u) => {
        if (cancelled) URL.revokeObjectURL(u);
        else {
          url = u;
          setPackUrl(u);
        }
      });
    return () => {
      cancelled = true;
      if (url) URL.revokeObjectURL(url);
      setPackUrl(null);
    };
  }, [diagnostic]);

  useEffect(
    () => () => {
      if (recording) URL.revokeObjectURL(recording.url);
    },
    [recording],
  );

  const layers = useMemo<MirrorLayerInput[]>(
    () =>
      diagnostic && packUrl
        ? NOT_INSTALLED.map((l) => (l.id === 'muscles' ? { id: 'muscles', status: 'installed', packUrl } : l))
        : NOT_INSTALLED,
    [diagnostic, packUrl],
  );
  const plan = useMemo(
    () => (withPlan ? { title: 'Planejado pela Dra. Marina', points: POINTS } : null),
    [withPlan],
  );

  return (
    <div
      style={{
        display: 'grid',
        gridTemplateRows: 'auto 1fr',
        height: '100dvh',
        background: '#0a0b0f',
        color: '#ece9f3',
      }}
    >
      <div
        style={{ display: 'flex', flexWrap: 'wrap', gap: 16, padding: '8px 12px', fontSize: 13 }}
        data-testid="dev-controls"
      >
        <strong>Desenvolvimento · espelho AR</strong>
        <label>
          <input type="checkbox" checked={diagnostic} onChange={(e) => setDiagnostic(e.target.checked)} />{' '}
          Pacote de diagnóstico UV (não é anatomia)
        </label>
        <label>
          <input type="checkbox" checked={withPlan} onChange={(e) => setWithPlan(e.target.checked)} /> Com
          plano
        </label>
        <span data-testid="dev-consent">Consentimento: {granted ? 'registrado' : 'pendente'}</span>
        {recording && (
          <span data-testid="dev-recording">
            Gravação: {Math.round(recording.meta.durationMs / 100) / 10} s · {recording.meta.mimeType} ·{' '}
            {recording.meta.width}×{recording.meta.height} ·{' '}
            <a href={recording.url} download="explicacao" style={{ color: 'inherit' }}>
              baixar
            </a>
          </span>
        )}
      </div>
      <div style={{ position: 'relative', minHeight: 0 }}>
        <ArMirror
          layers={layers}
          plannedPoints={plan}
          canRecord
          consent={{
            granted,
            request: () => {
              setGranted(true);
              return Promise.resolve(true);
            },
          }}
          onRecorded={(blob, meta) => setRecording({ url: URL.createObjectURL(blob), meta })}
          sendHref="/dev/espelho-ar?enviar=1"
          beforeAfter={null}
        />
      </div>
    </div>
  );
}
