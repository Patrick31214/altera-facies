'use client';

import dynamic from 'next/dynamic';
import { EngineLoading } from '@/components/EngineLoading';
import { useEffect, useState } from 'react';
import {
  type CaptureMode,
  type CaptureProgress,
  type CapturedPhoto,
  type ServerGateResult,
} from '@/features/face-capture';

// Client-only engine (camera, WebGL): loaded after the page is interactive (first-load budget).
const FaceCapture = dynamic(() => import('@/features/face-capture').then((m) => m.FaceCapture), {
  ssr: false,
  loading: () => <EngineLoading height="100%" />,
});

interface Result {
  photos: {
    view: string;
    url: string;
    width: number;
    height: number;
    size: number;
    outOfStandard: boolean;
  }[];
}

/** Development preview of the guided capture: seed consent, simulated upload progress and server gate (no API). */
export function CaptureDemo() {
  const [mode, setMode] = useState<CaptureMode>('reconstruction');
  const [granted, setGranted] = useState(false);
  const [result, setResult] = useState<Result | null>(null);
  const [progress, setProgress] = useState<CaptureProgress | null>(null);
  const [gate, setGate] = useState<ServerGateResult[] | null>(null);
  const [key, setKey] = useState(0);

  useEffect(
    () => () => {
      result?.photos.forEach((p) => URL.revokeObjectURL(p.url));
    },
    [result],
  );

  const complete = (photos: CapturedPhoto[]) => {
    setResult({
      photos: photos.map((p) => ({
        view: p.view,
        url: URL.createObjectURL(p.blob),
        width: p.width,
        height: p.height,
        size: p.blob.size,
        outOfStandard: p.deviceChecks.outOfStandard,
      })),
    });
    setGate(null);
    setProgress({
      stage: 'upload',
      fraction: 0.35,
      label: 'Enviando fotos… 35% (simulação de desenvolvimento)',
    });
  };

  return (
    <div style={{ minHeight: '100dvh', background: '#101117', color: '#ece9f3' }}>
      <div
        style={{ display: 'flex', flexWrap: 'wrap', gap: 12, padding: '8px 12px', fontSize: 13 }}
        data-testid="dev-controls"
      >
        <strong>Desenvolvimento · captura</strong>
        <label>
          Modo{' '}
          <select
            value={mode}
            onChange={(e) => {
              setMode(e.target.value as CaptureMode);
              setKey((k) => k + 1);
              setResult(null);
              setGate(null);
              setProgress(null);
            }}
          >
            <option value="reconstruction">3D estimado (1–3 fotos)</option>
            <option value="standardized">Fotos padronizadas</option>
          </select>
        </label>
        <span data-testid="dev-consent">Consentimento: {granted ? 'registrado' : 'pendente'}</span>
        {result && (
          <>
            <button
              type="button"
              onClick={() =>
                setProgress({ stage: 'processing', fraction: 1, label: 'Processando o 3D… (simulação)' })
              }
            >
              Simular processamento
            </button>
            <button
              type="button"
              onClick={() =>
                setGate(
                  result.photos.map((p, i) => ({
                    view: p.view as ServerGateResult['view'],
                    passed: i !== 0,
                    checks:
                      i === 0
                        ? [
                            {
                              id: 'sharpness',
                              ok: false,
                              message: 'Foto tremida: refaça com o aparelho apoiado.',
                            },
                          ]
                        : [],
                  })),
                )
              }
            >
              Simular verificação do servidor
            </button>
          </>
        )}
      </div>
      {result && (
        <ul
          data-testid="dev-result"
          style={{
            display: 'flex',
            flexWrap: 'wrap',
            gap: 8,
            padding: '0 12px',
            listStyle: 'none',
            fontSize: 12,
          }}
        >
          {result.photos.map((p) => (
            <li key={p.view}>
              {p.view}: {p.width}×{p.height}, {Math.round(p.size / 1024)} KB
              {p.outOfStandard ? ', fora do padrão' : ''}
            </li>
          ))}
        </ul>
      )}
      <FaceCapture
        key={key}
        mode={mode}
        subtitle="Paciente de desenvolvimento · sessão 1"
        consent={{
          granted,
          request: () => {
            setGranted(true);
            return Promise.resolve(true);
          },
        }}
        onComplete={complete}
        serverGate={gate}
        progress={progress}
        onCancel={() => setKey((k) => k + 1)}
      />
    </div>
  );
}
