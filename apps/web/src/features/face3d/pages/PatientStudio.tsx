'use client';

import { clientOnly } from '@/lib/lazy';
import { EngineLoading } from '@/components/EngineLoading';
import { useToast } from '@af/ui';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useApi } from '@/lib/api/client';
import { useApp } from '@/lib/app-context';
import type { FaceSourceId, PlannedPointView, SurfaceAnchor } from '../model';
import {
  STUDIO_TABS,
  type PointFormValues,
  type StudioEvolution,
  type StudioHistoryEntry,
  type StudioSafetyItem,
  type StudioTab,
} from '../studio/types';
import { useUrlParam } from '../studio/urlState';
import type { ApiEvolution, ApiPatientReconstruction, ApiPlannedPoint, ApiPlannedPointInput, ApiStudioHead, ApiStudioSession } from './apiTypes';
import { depthChoices, muscleChoices, productChoices, techniqueChoices, treatmentRegionChoices, treatmentRegionLabel } from './choices';
import { hasValidConsent } from './consents';
import { EvolutionSheet, RecordDraftSheet, UrlSheetGate } from './lazySheets';
import type { Face3dCan, PatientStudioData } from './server';
import { StudioAside, type ActiveReconstruction } from './StudioAside';
import {
  activeSourceOf,
  decodeDisplacement,
  evolutionPair,
  pointView,
  reconstructionActive,
  sessionEditable,
  stableHead,
  studioSources,
  timelineOf,
  withQuery,
} from './studioData';
import { suggestTreatmentRegion } from './treatmentRegions';
import { useFace3dEvents } from './useFace3dEvents';
import './pages.css';

// Client-only engine (camera, WebGL): loaded after the page is interactive (first-load budget).
const FaceStudio = clientOnly(() => import('../studio/FaceStudio').then((m) => m.FaceStudio), () => <EngineLoading height="100%" />);

export interface PatientStudioProps {
  readonly patientId: string;
  readonly data: PatientStudioData;
  readonly can: Face3dCan;
  /** Server time of the render (stable timeline states between server and browser). */
  readonly now: string;
}

type Live = Readonly<Record<string, { state: string; stage: string | null; progress: number }>>;

/**
 * The patient's 3D Face Studio (screen 2): the patient's faces and the reference models, the Smart Face Map of the
 * selected session (points created, changed and removed through the API), the record draft, Beauty Evolution
 * between two of the patient's heads, the illustrative simulation, live progress of heads being processed, and the
 * entries to a new 3D from photos (costs money, explicit) and to the AR mirror.
 */
export function PatientStudio({ patientId, data, can, now }: PatientStudioProps) {
  const { t, locale } = useApp();
  const { call } = useApi();
  const toast = useToast();
  const router = useRouter();
  const pathname = usePathname();
  const search = useSearchParams();
  const nowDate = useMemo(() => new Date(now), [now]);
  const { studio, sessionId } = data;
  const session = studio.sessions.find((s) => s.id === sessionId) ?? null;
  const [tabParam, openTab] = useUrlParam('aba');
  const [faceParam, openFace] = useUrlParam('rosto');
  const [, openRecord] = useUrlParam('prontuario');
  const [, openEvolution] = useUrlParam('evolucao');
  const tab: StudioTab = STUDIO_TABS.includes(tabParam as StudioTab) ? (tabParam as StudioTab) : 'anatomy';

  const firstName = studio.patient.name.split(/\s+/)[0] ?? studio.patient.name;
  const dateFmt = useMemo(() => new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'short', year: 'numeric' }), [locale]);
  const shortDate = useMemo(() => new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'short' }), [locale]);

  // ------------------------------------------------------------------ faces
  const [headCache] = useState(() => new Map<string, ApiStudioHead>());
  const focus = useMemo(
    () => {
      const head = data.focus?.state === 'succeeded' ? stableHead(headCache, data.focus.head, nowDate.getTime()) : null;
      return data.focus && head ? { source: data.focus.source, head } : null;
    },
    [data.focus, headCache, nowDate],
  );
  const sources = useMemo(
    () =>
      studioSources(
        studio.sources.map((s) => ({ ...s, head: stableHead(headCache, s.head, nowDate.getTime()) })),
        {
          label: (id) =>
            id === 'patient_scan' || id === 'patient_photos'
              ? t('face3dPages.source.patient', { name: firstName, kind: t(`face3d.source.${id}`) })
              : t(`face3d.source.${id}`),
          detail: (s) => {
            const when = s.reconstruction?.finishedAt ?? s.head?.capturedAt ?? null;
            const linked = data.reconstructions.find((r) => r.id === s.reconstruction?.id)?.sessionId;
            const number = studio.sessions.find((x) => x.id === linked)?.number;
            if (s.status === 'failed') return t('face3dPages.source.failed');
            if (!when) return undefined;
            return number
              ? t('face3dPages.source.detailSession', { date: dateFmt.format(new Date(when)), number })
              : t('face3dPages.source.detail', { date: dateFmt.format(new Date(when)) });
          },
        },
        focus,
      ),
    [studio.sources, studio.sessions, data.reconstructions, focus, t, firstName, dateFmt, headCache, nowDate],
  );
  const activeSource = activeSourceOf(sources, faceParam ?? (focus ? focus.source : null));
  const activeHead = sources.find((s) => s.id === activeSource)?.head ?? null;

  // ------------------------------------------------------------------ live processing
  const [live, setLive] = useState<Live>({});
  const known = useMemo(() => {
    const ids = new Set<string>(data.reconstructions.map((r) => r.id));
    for (const s of studio.sources) if (s.reconstruction) ids.add(s.reconstruction.id);
    return ids;
  }, [data.reconstructions, studio.sources]);
  const active = useMemo<ActiveReconstruction[]>(() => {
    const latest = new Map<FaceSourceId, ApiPatientReconstruction>();
    for (const r of data.reconstructions) if (!latest.has(r.source)) latest.set(r.source, r);
    return [...latest.values()]
      .map((r) => {
        const l = live[r.id];
        return { id: r.id, source: r.source, state: l?.state ?? r.state, stage: l?.stage ?? r.stage, progress: l?.progress ?? r.progress, errorCode: r.errorCode, cancelRequested: r.cancelRequestedAt !== null };
      })
      .filter((r) => reconstructionActive(r.state));
  }, [data.reconstructions, live]);
  const failed = useMemo(() => {
    const latestPhotos = data.reconstructions.find((r) => r.source === 'patient_photos');
    return latestPhotos?.state === 'failed' ? latestPhotos : null;
  }, [data.reconstructions]);

  const finish = useCallback(
    (state: string) => {
      if (state === 'succeeded') toast.success(t('face3dPages.progress.ready'));
      else if (state === 'failed') toast.error(t('face3dPages.progress.failed'));
      router.refresh();
    },
    [router, t, toast],
  );

  useFace3dEvents((e) => {
    if (e.type === 'face3d.reconstruction.progress' && known.has(e.reconstructionId)) {
      setLive((prev) => ({ ...prev, [e.reconstructionId]: { state: e.state, stage: e.stage, progress: e.progress } }));
    } else if (e.type === 'face3d.reconstruction.finished' && known.has(e.reconstructionId)) {
      setLive((prev) => ({ ...prev, [e.reconstructionId]: { state: e.state, stage: null, progress: 1 } }));
      finish(e.state);
    }
  });

  // Realtime can be down (offline, proxy): the active heads are also re-read every 15 s.
  const activeIds = active.map((a) => a.id).join(',');
  useEffect(() => {
    if (!activeIds) return;
    const timer = setInterval(() => {
      for (const id of activeIds.split(',')) {
        void call((api) => api.GET('/face3d/reconstructions/{reconstructionId}', { params: { path: { reconstructionId: id }, query: { include: 'none' } } }))
          .then((r) => {
            setLive((prev) => ({ ...prev, [id]: { state: r.state, stage: r.stage, progress: r.progress } }));
            if (!reconstructionActive(r.state)) finish(r.state);
          })
          .catch(() => undefined);
      }
    }, 15_000);
    return () => clearInterval(timer);
  }, [activeIds, call, finish]);

  const cancel = async (id: string) => {
    const r = await call((api) => api.POST('/face3d/reconstructions/{reconstructionId}/cancel', { params: { path: { reconstructionId: id } }, body: {} }));
    setLive((prev) => ({ ...prev, [id]: { state: r.state, stage: r.stage, progress: r.progress } }));
    toast.success(t('face3dPages.progress.cancelRequested'));
    router.refresh();
  };

  // ------------------------------------------------------------------ Smart Face Map
  const [local, setLocal] = useState<{ base: ApiPlannedPoint[]; items: ApiPlannedPoint[] }>({ base: data.points, items: data.points });
  const apiPoints = local.base === data.points ? local.items : data.points;
  const changePoints = (fn: (items: ApiPlannedPoint[]) => ApiPlannedPoint[]) =>
    setLocal((prev) => ({ base: data.points, items: fn(prev.base === data.points ? prev.items : data.points) }));
  const points = useMemo<PlannedPointView[]>(() => apiPoints.map(pointView), [apiPoints]);
  const editable = Boolean(session) && sessionEditable(session) && can.mapManage;

  const choices = useMemo(
    () => ({
      products: productChoices(data.products, data.lots),
      depths: depthChoices(t),
      techniques: techniqueChoices(t),
      muscles: muscleChoices(t),
      treatmentRegions: treatmentRegionChoices(t),
    }),
    [data.products, data.lots, t],
  );

  const pointBody = (form: PointFormValues, anchor: SurfaceAnchor): Omit<ApiPlannedPointInput, 'sessionId'> => {
    const region = form.treatmentRegion;
    if (!region) throw new Error('treatment region missing');
    return {
      regionId: region.regionId,
      side: region.side,
      productKind: form.productKind,
      productId: form.productId,
      ...(form.productId ? {} : { productName: form.productName }),
      lotId: form.lotId,
      quantity: { value: form.quantity.value, unit: form.quantity.unit },
      depth: form.depthId,
      technique: form.techniqueId,
      targetMuscleId: form.targetMuscleId,
      anchor: { vertices: [...anchor.vertices], barycentric: [...anchor.barycentric], depthMm: anchor.depthMm },
      reconstructionId: activeHead?.reconstructionId ?? null,
    };
  };

  const history = useMemo<StudioHistoryEntry[]>(
    () =>
      [...apiPoints]
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
        .map((p) => ({
          id: p.id,
          at: p.createdAt,
          title: t(p.status === 'applied' ? 'face3dPages.history.applied' : 'face3dPages.history.planned', {
            label: p.label,
            region: treatmentRegionLabel(t, p.regionId),
          }),
          ...(p.plannedBy ? { detail: t('face3dPages.history.by', { name: p.plannedBy }) } : {}),
        })),
    [apiPoints, t],
  );

  // ------------------------------------------------------------------ Beauty Evolution
  const heads = useMemo(
    () => data.reconstructions.filter((r) => r.state === 'succeeded' && (r.source === 'patient_scan' || r.source === 'patient_photos')),
    [data.reconstructions],
  );
  const pair = evolutionPair(heads, search.get('base'), search.get('comparar'));
  const [evo, setEvo] = useState<{ key: string; data: ApiEvolution | null; error: boolean } | null>(null);
  const pairKey = pair ? `${pair.base.id}|${pair.compare.id}` : null;
  const evoLoaded = evo && evo.key === pairKey ? evo : null;
  const wantEvolution = tab === 'evolution' && can.evolutionRead && pairKey !== null;
  useEffect(() => {
    if (!wantEvolution || !pair || evoLoaded) return;
    let cancelled = false;
    const key = `${pair.base.id}|${pair.compare.id}`;
    call((api) =>
      api.GET('/patients/{patientId}/face3d/evolution', { params: { path: { patientId }, query: { baselineId: pair.base.id, compareId: pair.compare.id } } }),
    )
      .then((r) => !cancelled && setEvo({ key, data: r, error: false }))
      .catch(() => {
        if (cancelled) return;
        setEvo({ key, data: null, error: true });
        toast.error(t('face3dPages.evolution.error'));
      });
    return () => {
      cancelled = true;
    };
    // pair is derived from pairKey.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wantEvolution, pairKey, evoLoaded, call, patientId]);

  const headLabel = useCallback(
    (r: ApiPatientReconstruction) => {
      const number = studio.sessions.find((s) => s.id === r.sessionId)?.number;
      const date = dateFmt.format(new Date(r.finishedAt ?? r.createdAt));
      return number ? t('face3dPages.evolution.headSession', { number, date }) : t('face3dPages.evolution.headDate', { date });
    },
    [studio.sessions, dateFmt, t],
  );
  const evolution = useMemo<StudioEvolution | null>(() => {
    if (!evoLoaded?.data || !pair) return null;
    const d = evoLoaded.data;
    return {
      baselineLabel: headLabel(pair.base),
      compareLabel: headLabel(pair.compare),
      perVertexMm: decodeDisplacement(d.displacement),
      regions: d.regions
        .filter((r) => Math.abs(r.volumeMl) >= 0.005)
        .map((r) => ({ id: r.id, label: regionText(t, r.id), volumeMl: r.volumeMl, meanMm: r.meanMm })),
    };
  }, [evoLoaded, pair, headLabel, t]);

  // ------------------------------------------------------------------ safety of the session
  const safety = useMemo(() => {
    const items: StudioSafetyItem[] = [];
    if (can.lotRead) {
      const vials = data.lots.filter((l) => l.productKind === 'hyaluronidase').reduce((n, l) => n + l.packages, 0);
      items.push({
        id: 'hyaluronidase',
        ok: vials > 0,
        label: vials > 0 ? t('face3dPages.safety.hyaluronidase', { count: vials }) : t('face3dPages.safety.noHyaluronidase'),
      });
    }
    const consents = data.consents ?? data.session?.patient.consents ?? null;
    if (consents) {
      const ok = hasValidConsent(consents, 'treatment', nowDate);
      items.push({ id: 'consent', ok, label: ok ? t('face3dPages.safety.consent') : t('face3dPages.safety.noConsent') });
    }
    if (data.patient) {
      const alerts = data.patient.alerts.filter((a) => a.active);
      items.push({
        id: 'alerts',
        ok: alerts.length === 0,
        label: alerts.length === 0 ? t('face3dPages.safety.noAlerts') : t('face3dPages.safety.alerts', { count: alerts.length, list: alerts.map((a) => a.description).join('; ') }),
      });
    }
    return items.length > 0 ? { items, emergencyHref: null } : null;
  }, [can.lotRead, data.lots, data.consents, data.session, data.patient, t, nowDate]);

  // ------------------------------------------------------------------ navigation
  const hrefWith = useCallback(
    (changes: Record<string, string | null>) => `${pathname}${withQuery(search.toString(), changes)}`,
    [pathname, search],
  );
  const timeline = useMemo(
    () =>
      timelineOf(
        studio.sessions,
        sessionId,
        nowDate,
        (s: ApiStudioSession) => t('face3dPages.timeline.item', { date: shortDate.format(new Date(s.startsAt)), number: s.number }),
        (s) => hrefWith({ sessao: s.id, ponto: null, prontuario: null }),
      ),
    [studio.sessions, sessionId, nowDate, t, shortDate, hrefWith],
  );
  const sessionLine = session
    ? [t('face3dPages.timeline.session', { number: session.number }), dateFmt.format(new Date(session.startsAt)), data.session?.professionalName]
        .filter(Boolean)
        .join(' · ')
    : t('face3dPages.studio.noSession');
  const arHref = can.arUse ? `/espelho-ar/${patientId}${sessionId ? `?sessao=${sessionId}` : ''}` : null;
  const photosHref = `/estudio-3d/${patientId}/fotos${sessionId ? `?sessao=${sessionId}` : ''}`;

  const present = () => {
    const el = document.documentElement;
    if (document.fullscreenElement) void document.exitFullscreen();
    else void el.requestFullscreen?.().catch(() => undefined);
  };

  return (
    <div className="f3p-theatre">
      <FaceStudio
        patient={{ id: studio.patient.id, name: studio.patient.name, ageYears: studio.patient.ageYears, sessionLine }}
        backHref="/estudio-3d"
        sources={sources}
        activeSource={activeSource}
        onSourceChange={(s) => openFace(s)}
        tab={tab}
        onTabChange={(next) => openTab(next)}
        mapping={{
          sessionLabel: session ? t('face3dPages.timeline.session', { number: session.number }) : null,
          points,
          costs: null,
          history,
          editable,
          ...choices,
          suggestTreatmentRegion,
        }}
        {...(editable
          ? {
              onAddPoint: async (anchor: SurfaceAnchor, form: PointFormValues) => {
                const created = await call((api) =>
                  api.POST('/sessions/{sessionId}/planned-points', { params: { path: { sessionId: sessionId! } }, body: { ...pointBody(form, anchor), sessionId: sessionId! } }),
                );
                changePoints((items) => [...items, created]);
              },
              onUpdatePoint: async (id: string, form: PointFormValues, anchor: SurfaceAnchor) => {
                const updated = await call((api) => api.PATCH('/planned-points/{pointId}', { params: { path: { pointId: id } }, body: pointBody(form, anchor) }));
                changePoints((items) => items.map((p) => (p.id === id ? updated : p)));
              },
              onRemovePoint: async (id: string) => {
                await call((api) => api.POST('/planned-points/{pointId}/remove', { params: { path: { pointId: id } }, body: { reason: t('face3dPages.point.removeReason') } }));
                changePoints((items) => items.filter((p) => p.id !== id));
                // Nothing is lost: the removal can be undone right away (restored with its own audit).
                toast.success(t('face3dPages.point.removed'), {
                  action: {
                    label: t('face3dPages.point.undo'),
                    altText: t('face3dPages.point.undoAlt'),
                    onClick: () =>
                      void call((api) => api.POST('/planned-points/{pointId}/restore', { params: { path: { pointId: id } }, body: {} })).then(
                        (restored) => changePoints((items) => [...items, restored].sort((a, b) => a.createdAt.localeCompare(b.createdAt))),
                        () => toast.error(),
                      ),
                  },
                });
              },
              onSaveMap: async () => {
                // Every change is saved as it is made; "Salvar mapa" confirms the map as the server holds it.
                const fresh = await call((api) =>
                  api.GET('/sessions/{sessionId}/planned-points', { params: { path: { sessionId: sessionId! }, query: { client: 'web' } } }),
                );
                changePoints(() => fresh);
              },
            }
          : {})}
        onPresent={present}
        {...(can.evolutionRead && heads.length >= 2 ? { onCompareSessions: () => openEvolution('escolher') } : {})}
        safety={safety}
        timeline={timeline}
        evolution={evolution}
        permissions={{
          editPoints: can.mapManage,
          saveMap: can.mapManage,
          present: true,
          compareSessions: can.evolutionRead && heads.length >= 2,
          simulate: true,
          viewCosts: false,
          exportImage: activeSource === 'model_female' || activeSource === 'model_male' ? true : can.reconstructionExport,
          ar: can.arUse,
        }}
        arHref={arHref}
        viewportAside={
          <StudioAside
            active={active}
            failed={failed}
            consentMissing={!studio.consent.faceCapture}
            canCancel={can.reconstructionCancel}
            canCreate={can.reconstructionCreate && can.photoCreate}
            photosHref={photosHref}
            canRecord={can.recordWrite && Boolean(session) && apiPoints.some((p) => p.status === 'planned')}
            onRecord={() => openRecord('revisar')}
            onCancel={cancel}
            sourceLabel={(id) => t(`face3d.source.${id}`)}
          />
        }
      />
      {session && can.recordWrite && (
        <UrlSheetGate param="prontuario">
          <RecordDraftSheet
            patientId={patientId}
            sessionId={session.id}
            sessionLabel={t('face3dPages.timeline.session', { number: session.number })}
            products={data.products}
            lots={data.lots}
            onSaved={() => router.refresh()}
          />
        </UrlSheetGate>
      )}
      {can.evolutionRead && heads.length >= 2 && (
        <UrlSheetGate param="evolucao">
          <EvolutionSheet
            heads={heads}
            current={pair}
            label={headLabel}
            hrefFor={(base, compare) =>
              hrefWith({ base: base.id, comparar: compare.id, reconstrucao: compare.id, rosto: compare.source, aba: 'evolution', evolucao: null })
            }
          />
        </UrlSheetGate>
      )}
    </div>
  );
}

function regionText(t: ReturnType<typeof useApp>['t'], id: string): string {
  const key = `studio.region.${id}`;
  const text = t(key as Parameters<typeof t>[0]);
  return text === key ? id : text;
}
