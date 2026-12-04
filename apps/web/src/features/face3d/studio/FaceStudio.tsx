'use client';

import { Button, Icon, IconButton, Sheet, SimulationWatermark, Theme, useToast, useUiText } from '@af/ui';
import {
  CaretLeft,
  CaretRight,
  Crosshair,
  CursorClick,
  HandTap,
  ListBullets,
  Stack,
} from '@af/ui/icons';
import { clientOnly } from '@/lib/lazy';
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type { MessageKey } from '@/i18n';
import { useApp } from '@/lib/app-context';
import {
  LAYER_COLORS,
  PACK_LAYER_IDS,
  PRODUCT_COLORS,
  type CameraPreset,
  type LayerId,
  type PlannedPointView,
  type SurfaceAnchor,
} from '../model';
import type { HeadInfo, PickResult, StructureAnchor, TrackedAnchor } from '../viewer/types';
import { FaceMapPanel, SafetyCard } from './FaceMapPanel';
import { kindShort, layerLabel, listSentence, pointTitle, quantityText, regionLabel } from './format';
import { anatomyShown, layerRows, type LayerView } from './layerState';
import { EstimatedNotice, LayersPanel, OriginCard } from './LayersPanel';
import {
  isNeutral,
  profileTargets,
  type SimulationProfile,
  type SimulationValues,
} from './simulationProfiles';
import { CameraRail, FaceSelector, StudioTimeline, StudioTopBar } from './StudioChrome';
import type { StructureDetail } from './StructurePopover';
import { StudioViewport, type HeadState, type StudioCallout } from './StudioViewport';
import { STUDIO_TABS, type FaceStudioProps, type PointFormValues, type StudioTab } from './types';
import { useFaceViewer } from './useFaceViewer';
import { useUrlParam } from './urlState';
import './studio.css';

// Loaded on demand (route first-load budget): the point form, the structure details and the mode panels.
const PointFormOverlay = clientOnly(() => import('./PointFormOverlay').then((m) => m.PointFormOverlay));
const StructurePopover = clientOnly(() => import('./StructurePopover').then((m) => m.StructurePopover));
const EvolutionPanel = clientOnly(() => import('./ModePanels').then((m) => m.EvolutionPanel));
const SimulationPanel = clientOnly(() => import('./ModePanels').then((m) => m.SimulationPanel));
const ArPanel = clientOnly(() => import('./ModePanels').then((m) => m.ArPanel));
const MeasurementsPanel = clientOnly(() => import('./MeasurementsPanel').then((m) => m.MeasurementsPanel));

/** URL parameters of the Studio's overlays (law 11). */
const PARAM_POINT = 'ponto';
const PARAM_STRUCTURE = 'estrutura';
const PARAM_PANEL = 'painel';
const NEW_POINT = 'novo';

type PhonePanel = 'camadas' | 'pontos' | 'modo';

/**
 * 3D Face Studio (screen 2, dark theatre). Props-driven: the page loads the patient, the heads and the map and
 * passes callbacks that call the API; the Studio renders, picks, simulates and reports what the person did.
 */
export function FaceStudio(props: FaceStudioProps) {
  const {
    patient,
    backHref,
    sources,
    activeSource,
    onSourceChange,
    tab,
    onTabChange,
    mapping,
    permissions,
    safety,
    timeline,
    evolution,
    arHref,
  } = props;
  const { t, locale } = useApp();
  const ui = useUiText();
  const toast = useToast();
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const source = sources.find((s) => s.id === activeSource);
  const head = source?.status === 'ready' ? source.head : undefined;
  const canEdit = mapping.editable && permissions.editPoints && Boolean(props.onAddPoint);
  const coarse = useCoarsePointer();

  // ------------------------------------------------------------------ UI state
  const [layerViews, setLayerViews] = useState<Partial<Record<LayerId, LayerView>>>({});
  const [wireframe, setWireframe] = useState(false);
  const [highlighted, setHighlighted] = useState<string | null>(null);
  const [preset, setPreset] = useState<CameraPreset | null>('front');
  const [simValues, setSimValues] = useState<SimulationValues>({});
  const [saving, setSaving] = useState(false);
  // Side panels: open on desktop, collapsed on tablets until the person opens them (their choice then sticks).
  const narrow = useMediaQuery('(max-width: 1199px)');
  const [leftChoice, setLeftChoice] = useState<boolean | null>(null);
  const [rightChoice, setRightChoice] = useState<boolean | null>(null);
  const leftOpen = leftChoice ?? !narrow;
  const rightOpen = rightChoice ?? (!narrow || MODE_TABS.includes(tab));
  const [structure, setStructure] = useState<StructureDetail | null>(null);
  const [pendingAnchor, setPendingAnchor] = useState<{
    anchor: SurfaceAnchor;
    regionId: string | null;
  } | null>(null);
  const [pointParam, openPointParam, closePointParam] = useUrlParam(PARAM_POINT);
  const [structureParam, openStructureParam, closeStructureParam] = useUrlParam(PARAM_STRUCTURE);
  const [panelParam, openPanelParam, closePanelParam] = useUrlParam(PARAM_PANEL);

  // ------------------------------------------------------------------ engine
  const pickRef = useRef<(x: number, y: number) => void>(() => undefined);
  const {
    viewer,
    module,
    state: viewerState,
  } = useFaceViewer(
    canvasRef,
    { watermarkText: ui.t.simulation.watermark, locale },
    {
      onTap: (x, y) => pickRef.current(x, y),
      onInteract: () => setPreset(null),
    },
  );

  const [retry, setRetry] = useState(0);
  const headKey = head ? `${head.reconstructionId}|${head.headUrl}|${retry}` : null;
  // Results are keyed by the head they belong to, so a new head starts clean without resetting state.
  const [loaded, setLoaded] = useState<{ key: string; info: HeadInfo | null; failed: boolean } | null>(null);
  const current = loaded && loaded.key === headKey ? loaded : null;
  const headInfo = current?.info ?? null;
  const headState: HeadState = !source
    ? 'none'
    : source.status === 'processing'
      ? 'processing'
      : source.status !== 'ready' || !head
        ? 'not_available'
        : current?.failed
          ? 'error'
          : current?.info
            ? 'ready'
            : 'loading';

  useEffect(() => {
    if (!viewer || !head || !headKey) return;
    const controller = new AbortController();
    viewer
      .loadHead(head, controller.signal)
      .then((info) => {
        setLoaded({ key: headKey, info, failed: false });
        setPreset('front');
      })
      .catch((error: unknown) => {
        if (error instanceof Error && error.name === 'AbortError') return;
        setLoaded({ key: headKey, info: null, failed: true });
      });
    return () => controller.abort();
    // headKey identifies the head; `head` itself is a new object on every render of the page.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [viewer, headKey]);

  // ------------------------------------------------------------------ layers
  const rows = useMemo(() => layerRows(head, layerViews), [head, layerViews]);
  const [layerResults, setLayerResults] = useState<{
    key: string | null;
    loaded: ReadonlySet<LayerId>;
    failed: ReadonlySet<LayerId>;
  }>({ key: null, loaded: new Set(), failed: new Set() });
  const layersOfHead =
    layerResults.key === headKey
      ? layerResults
      : { key: headKey, loaded: new Set<LayerId>(), failed: new Set<LayerId>() };
  const loadedLayers = layersOfHead.loaded;
  const failedLayers = layersOfHead.failed;
  /** Installed layers that are switched on but not in the engine yet. */
  const wantedLayers = useMemo(
    () => rows.filter((r) => isPackLayer(r.id) && r.status === 'installed' && r.visible && r.url),
    [rows],
  );
  const loadingLayers = useMemo(
    () =>
      new Set(
        wantedLayers.filter((r) => !loadedLayers.has(r.id) && !failedLayers.has(r.id)).map((r) => r.id),
      ),
    [wantedLayers, loadedLayers, failedLayers],
  );
  const inFlight = useRef(new Set<string>());

  useEffect(() => {
    if (!viewer || headState !== 'ready' || !headKey) return;
    for (const row of wantedLayers) {
      const flightKey = `${headKey}|${row.id}`;
      if (loadedLayers.has(row.id) || failedLayers.has(row.id) || inFlight.current.has(flightKey)) continue;
      inFlight.current.add(flightKey);
      const id = row.id;
      const record = (outcome: 'loaded' | 'failed') =>
        setLayerResults((prev) => {
          const base =
            prev.key === headKey
              ? prev
              : { key: headKey, loaded: new Set<LayerId>(), failed: new Set<LayerId>() };
          return {
            key: headKey,
            loaded: outcome === 'loaded' ? new Set(base.loaded).add(id) : base.loaded,
            failed: outcome === 'failed' ? new Set(base.failed).add(id) : base.failed,
          };
        });
      viewer
        .loadLayer(id, row.url!)
        .then(() => record('loaded'))
        .catch((error: unknown) => {
          if (!(error instanceof Error && error.name === 'AbortError')) record('failed');
        })
        .finally(() => inFlight.current.delete(flightKey));
    }
  }, [viewer, headState, headKey, wantedLayers, loadedLayers, failedLayers]);

  useEffect(() => {
    if (!viewer) return;
    for (const row of rows) {
      viewer.setLayerVisible(row.id, row.visible);
      if (row.hasOpacity) viewer.setLayerOpacity(row.id, row.opacity / 100);
    }
  }, [viewer, rows, loadedLayers]);

  useEffect(() => {
    viewer?.setMeshWireframe(wireframe);
  }, [viewer, wireframe]);

  const setVisible = useCallback((id: LayerId, visible: boolean) => {
    setLayerViews((views) => {
      const current = layerRows(undefined, views).find((r) => r.id === id);
      return { ...views, [id]: { visible, opacity: views[id]?.opacity ?? current?.opacity ?? 100 } };
    });
  }, []);
  const setOpacity = useCallback((id: LayerId, opacity: number) => {
    setLayerViews((views) => ({ ...views, [id]: { visible: views[id]?.visible ?? true, opacity } }));
  }, []);

  // ------------------------------------------------------------------ points
  const points = mapping.points;
  useEffect(() => {
    viewer?.setPlannedPoints(points);
  }, [viewer, points, headInfo]);
  useEffect(() => {
    viewer?.setHighlightedPoint(highlighted);
  }, [viewer, highlighted]);

  const regionName = useCallback(
    (id: string) =>
      regionLabel(t, id, (rid) => {
        const region = headInfo?.regions?.regions.find((r) => r.id === rid);
        if (region) return (region.label as Record<string, string | undefined>)[locale] ?? region.label['pt-BR'];
        // Points planned on the clinical record's treatment regions carry those ids.
        return mapping.treatmentRegions?.find((r) => r.id === rid)?.label ?? null;
      }),
    [t, headInfo, locale, mapping.treatmentRegions],
  );
  const muscleName = useCallback(
    (id: string) => mapping.muscles.find((m) => m.id === id)?.label ?? null,
    [mapping.muscles],
  );

  // ------------------------------------------------------------------ heat map and simulation
  const evolutionMismatch = Boolean(
    evolution && headInfo && evolution.perVertexMm.length !== headInfo.vertexCount,
  );
  useEffect(() => {
    if (!viewer || headState !== 'ready') return;
    const show = tab === 'evolution' && evolution && !evolutionMismatch;
    viewer.setHeatMap(show ? evolution.perVertexMm : null, evolution?.rangeMm ?? 2);
  }, [viewer, headState, tab, evolution, evolutionMismatch]);

  const availableRegions = useMemo(() => new Set(headInfo?.regions?.ids ?? []), [headInfo]);
  const simulationPlan = useMemo(
    () => profileTargets(simValues, availableRegions),
    [simValues, availableRegions],
  );
  const simulating =
    tab === 'simulation' &&
    permissions.simulate &&
    !isNeutral(simValues) &&
    simulationPlan.targets.length > 0;
  useEffect(() => {
    if (!viewer || !module || headState !== 'ready') return;
    const mesh = viewer.getModelMesh();
    const regions = viewer.getRegions();
    if (!simulating || !mesh || !regions) {
      viewer.setSimulation(null);
      return;
    }
    const result = module.simulateVolumes(mesh, regions, simulationPlan.targets);
    viewer.setSimulation(result.displacementMm);
  }, [viewer, module, headState, simulating, simulationPlan]);

  // ------------------------------------------------------------------ callouts
  const pointsVisible = rows.find((r) => r.id === 'planned_points')?.visible ?? true;
  const visibleLayers = useMemo(() => new Set(rows.filter((r) => r.visible).map((r) => r.id)), [rows]);
  const structureAnchors = useMemo(
    () =>
      (headInfo?.structureAnchors ?? []).filter(
        (a) =>
          visibleLayers.has(a.layer as LayerId) ||
          (a.riskLevel === 'high' && visibleLayers.has('risk_zones')),
      ),
    [headInfo, visibleLayers],
  );

  const openStructure = useCallback(
    (detail: StructureDetail) => {
      setStructure(detail);
      openStructureParam(detail.key);
    },
    [openStructureParam],
  );

  const selectPoint = useCallback((id: string) => {
    setHighlighted((current) => (current === id ? null : id));
  }, []);

  const editPoint = useCallback(
    (id: string) => {
      if (!canEdit) return;
      setHighlighted(id);
      setPendingAnchor(null);
      openPointParam(id);
    },
    [canEdit, openPointParam],
  );

  const tracked = useMemo<TrackedAnchor[]>(() => {
    const list: TrackedAnchor[] = [];
    if (pointsVisible) for (const p of points) list.push({ id: `p:${p.id}`, anchor: p.anchor });
    if (tab === 'anatomy' || tab === 'planning') {
      for (const a of structureAnchors) list.push({ id: `s:${a.id}`, anchor: a.anchor });
    }
    return list;
  }, [points, pointsVisible, structureAnchors, tab]);

  const callouts = useMemo<StudioCallout[]>(() => {
    const list: StudioCallout[] = [];
    if (pointsVisible) {
      for (const p of points) {
        const region = p.regionId ? regionName(p.regionId) : null;
        list.push({
          id: `p:${p.id}`,
          title: `${p.label} · ${region ?? p.productName ?? ''}`.replace(/ · $/, ''),
          detail: `${kindShort(t, p.productKind)} · ${quantityText(t, p.quantity.value, p.quantity.unit, locale)}`,
          color: PRODUCT_COLORS[p.productKind],
          priority: 2,
          selectLabel: `${p.label}: ${pointTitle(p, region, t)}`,
          onSelect: () => (tab === 'planning' && canEdit ? editPoint(p.id) : selectPoint(p.id)),
        });
      }
    }
    if (tab === 'anatomy' || tab === 'planning') {
      for (const a of structureAnchors) {
        const label = (a.label as Record<string, string | undefined>)[locale] ?? a.label['pt-BR'];
        const risk = a.riskLevel === 'high' ? t('studio.risk.high') : null;
        list.push({
          id: `s:${a.id}`,
          title: label,
          detail: [risk, a.technique].filter(Boolean).join(' · ') || layerLabel(t, a.layer as LayerId),
          color: LAYER_COLORS[(a.layer as LayerId) in LAYER_COLORS ? (a.layer as LayerId) : 'risk_zones'],
          priority: a.riskLevel === 'high' ? 1 : 0,
          selectLabel: label,
          onSelect: (at) => openStructure(structureFromAnchor(a, label, at)),
        });
      }
    }
    return list;
  }, [
    points,
    pointsVisible,
    structureAnchors,
    tab,
    t,
    locale,
    regionName,
    canEdit,
    editPoint,
    selectPoint,
    openStructure,
  ]);

  // ------------------------------------------------------------------ picking
  const handlePick = (hit: PickResult | null, x: number, y: number) => {
    if (!hit) return;
    if (hit.kind === 'point') {
      if (tab === 'planning' && canEdit) editPoint(hit.id);
      else selectPoint(hit.id);
    } else if (hit.kind === 'structure') {
      openStructure({
        key: `${hit.layerId}:${hit.structureId}`,
        layerId: hit.layerId,
        label: hit.label,
        depthMm: hit.depthMm,
        notes: hit.notes ?? null,
        technique: null,
        riskLevel: null,
        at: { x, y },
      });
      viewer?.setSelectedStructure({ layerId: hit.layerId, structureId: hit.structureId });
    } else if (canEdit) {
      setPendingAnchor({ anchor: hit.anchor, regionId: hit.regionId ?? null });
      openPointParam(NEW_POINT);
    }
  };
  useEffect(() => {
    pickRef.current = (x, y) => {
      if (!viewer) return;
      if (tab === 'anatomy') handlePick(viewer.pick(x, y, { targets: ['point', 'structure'] }), x, y);
      else if (tab === 'planning') handlePick(viewer.pick(x, y, { targets: ['point', 'surface'] }), x, y);
    };
  });

  const addAtCenter = () => {
    const canvas = canvasRef.current;
    if (!viewer || !canvas) return;
    const hit = viewer.pick(canvas.clientWidth / 2, canvas.clientHeight / 2, { targets: ['surface'] });
    if (hit?.kind === 'surface') {
      setPendingAnchor({ anchor: hit.anchor, regionId: hit.regionId ?? null });
      openPointParam(NEW_POINT);
    }
  };

  // The details shown: the last pick, or (reload, shared link) the engine anchor the URL names.
  const shownStructure = useMemo<StructureDetail | null>(() => {
    if (!structureParam) return null;
    if (structure?.key === structureParam) return structure;
    const anchor = headInfo?.structureAnchors.find((a) => `s:${a.id}` === structureParam);
    if (!anchor) return null;
    return structureFromAnchor(
      anchor,
      (anchor.label as Record<string, string | undefined>)[locale] ?? anchor.label['pt-BR'],
      null,
    );
  }, [structureParam, structure, headInfo, locale]);
  useEffect(() => {
    // A link to details that cannot be shown once the head is loaded is dropped from the URL.
    if (structureParam && !shownStructure && (headState === 'ready' || headState === 'error'))
      closeStructureParam();
    if (!structureParam) viewer?.setSelectedStructure(null);
  }, [structureParam, shownStructure, headState, closeStructureParam, viewer]);

  // ------------------------------------------------------------------ point form
  const editing =
    pointParam && pointParam !== NEW_POINT ? (points.find((p) => p.id === pointParam) ?? null) : null;
  const formOpen = canEdit && ((pointParam === NEW_POINT && pendingAnchor !== null) || editing !== null);
  useEffect(() => {
    // A "new point" link without a picked position, or a point that no longer exists: close the overlay.
    if (!pointParam) return;
    if (pointParam === NEW_POINT ? pendingAnchor === null : !points.some((p) => p.id === pointParam))
      closePointParam();
    else if (!canEdit) closePointParam();
  }, [pointParam, pendingAnchor, points, canEdit, closePointParam]);

  const submitPoint = async (anchor: SurfaceAnchor, values: PointFormValues) => {
    if (editing) await props.onUpdatePoint?.(editing.id, values, anchor);
    else await props.onAddPoint?.(anchor, values);
  };
  const removePoint =
    props.onRemovePoint && canEdit
      ? async (id: string) => {
          await props.onRemovePoint?.(id);
          setHighlighted(null);
        }
      : null;

  // ------------------------------------------------------------------ actions
  const saveMap =
    permissions.saveMap && props.onSaveMap
      ? async () => {
          setSaving(true);
          try {
            await props.onSaveMap?.();
            toast.success(t('common.saved'));
          } catch {
            toast.error(t('studio.saveMapError'));
          } finally {
            setSaving(false);
          }
        }
      : null;

  const exportImage =
    permissions.exportImage && viewer && headState === 'ready'
      ? async () => {
          try {
            const blob = await viewer.screenshot();
            const url = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = `${patient ? slug(patient.name) : 'modelo'}-3d.png`;
            a.click();
            setTimeout(() => URL.revokeObjectURL(url), 10_000);
            toast.success(t('studio.camera.exported'));
          } catch {
            toast.error(t('studio.camera.exportError'));
          }
        }
      : null;

  const applyPreset = (p: CameraPreset) => {
    viewer?.setCameraPreset(p);
    setPreset(p);
  };

  // ------------------------------------------------------------------ text alternative
  const visibleLayerNames = rows
    .filter((r) => r.visible && !r.disabled)
    .map((r) => layerLabel(t, r.id))
    .concat(wireframe ? [t('studio.layer.mesh')] : []);
  const description = (
    <>
      <p>{t('studio.viewer.descSource', { source: source ? t(`studio.origin.${source.id}`) : '—' })}</p>
      <p>
        {visibleLayerNames.length > 0
          ? t('studio.viewer.descLayers', { list: listSentence(visibleLayerNames, locale) })
          : t('studio.viewer.descNoLayers')}
      </p>
      <p>
        {points.length > 0 && pointsVisible
          ? t('studio.viewer.descPoints', {
              list: listSentence(
                points.map(
                  (p) =>
                    `${p.label} ${pointTitle(p, p.regionId ? regionName(p.regionId) : null, t)} ${quantityText(t, p.quantity.value, p.quantity.unit, locale)}`,
                ),
                locale,
              ),
            })
          : t('studio.viewer.descNoPoints')}
      </p>
      {structureAnchors.length > 0 && (
        <p>
          {t('studio.viewer.descStructures', {
            list: listSentence(
              structureAnchors.map(
                (a) => (a.label as Record<string, string | undefined>)[locale] ?? a.label['pt-BR'],
              ),
              locale,
            ),
          })}
        </p>
      )}
    </>
  );

  // ------------------------------------------------------------------ layout pieces
  const showNotice = anatomyShown(rows) && (tab === 'anatomy' || tab === 'planning');
  const leftPanel = (
    <>
      <LayersPanel
        rows={rows}
        loading={loadingLayers}
        failed={failedLayers}
        wireframe={wireframe}
        onVisibleChange={setVisible}
        onOpacityChange={setOpacity}
        onWireframeChange={setWireframe}
      />
      <OriginCard source={source} />
      {head?.measurementsUrl && <MeasurementsPanel key={head.reconstructionId} head={head} />}
      {showNotice && <EstimatedNotice />}
    </>
  );
  const modePanel =
    tab === 'evolution' ? (
      <EvolutionPanel
        evolution={evolution}
        mismatch={evolutionMismatch}
        onCompare={permissions.compareSessions && props.onCompareSessions ? props.onCompareSessions : null}
      />
    ) : tab === 'simulation' && permissions.simulate ? (
      <SimulationPanel
        values={simValues}
        onChange={setSimValues}
        unavailable={new Set<SimulationProfile['id']>(simulationPlan.unavailable)}
        hasRegions={headState === 'ready' ? (headInfo?.regions ?? null) !== null : null}
      />
    ) : tab === 'ar' && permissions.ar ? (
      <ArPanel arHref={arHref} />
    ) : null;
  const rightPanel = (
    <>
      <FaceMapPanel
        mapping={mapping}
        showCosts={permissions.viewCosts}
        highlightedId={highlighted}
        canEdit={canEdit}
        regionName={regionName}
        muscleName={muscleName}
        onSelectPoint={selectPoint}
        onEditPoint={editPoint}
      />
      {safety && <SafetyCard items={safety.items} emergencyHref={safety.emergencyHref} />}
    </>
  );

  const hint =
    tab === 'anatomy'
      ? coarse
        ? t('studio.hint.anatomyTouch')
        : t('studio.hint.anatomy')
      : tab === 'planning'
        ? canEdit
          ? coarse
            ? t('studio.hint.planningTouch')
            : t('studio.hint.planning')
          : t('studio.hint.readOnly')
        : null;

  const tabs = STUDIO_TABS.filter(
    (x) => (x !== 'ar' || permissions.ar) && (x !== 'simulation' || permissions.simulate),
  );
  const changeTab = (next: StudioTab) => {
    if (tabs.includes(next)) onTabChange(next);
  };

  const pointsCount = points.length;
  const phonePanel = (panelParam as PhonePanel | null) ?? null;

  return (
    <Theme
      theme="theatre"
      className="studio"
      data-tab={tab}
      data-left={leftOpen ? 'open' : 'closed'}
      data-right={rightOpen ? 'open' : 'closed'}
    >
      <StudioTopBar
        patient={patient}
        backHref={backHref}
        tab={tab}
        tabs={tabs}
        onTabChange={changeTab}
        safetyItems={safety?.items ?? null}
        {...(props.checklistHref ? { checklistHref: props.checklistHref } : {})}
        saving={saving}
        actions={{
          compare: permissions.compareSessions && props.onCompareSessions ? props.onCompareSessions : null,
          save: saveMap ? () => void saveMap() : null,
          present: permissions.present && props.onPresent ? props.onPresent : null,
        }}
      />
      <div className="studio-body">
        <aside className="studio-side studio-side--left" aria-label={t('studio.layers.title')}>
          <IconButton
            className="studio-side__toggle"
            size="sm"
            aria-expanded={leftOpen}
            aria-label={leftOpen ? t('studio.panels.collapseLeft') : t('studio.panels.expandLeft')}
            icon={<Icon icon={leftOpen ? CaretLeft : Stack} size={16} />}
            onClick={() => setLeftChoice(!leftOpen)}
          />
          {leftOpen && <div className="studio-side__content">{leftPanel}</div>}
        </aside>
        <section className="studio-center" aria-label={t('studio.title')}>
          <StudioViewport
            canvasRef={canvasRef}
            viewer={viewer}
            viewerState={viewerState}
            headState={head || headState !== 'none' ? headState : 'not_available'}
            tracked={tracked}
            callouts={callouts}
            activeCalloutId={shownStructure ? shownStructure.key : highlighted ? `p:${highlighted}` : null}
            label={patient ? t('studio.viewer.label', { name: patient.name }) : t('studio.viewer.labelModel')}
            description={description}
            onRetry={() => setRetry((r) => r + 1)}
          >
            {hint && (
              <div className="studio-hint">
                <span className="studio-chip">
                  <Icon icon={coarse ? HandTap : CursorClick} size={14} />
                  {hint}
                </span>
                {tab === 'planning' && canEdit && headState === 'ready' && (
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={addAtCenter}
                    leadingIcon={<Icon icon={Crosshair} size={14} />}
                  >
                    {t('studio.hint.addAtCenter')}
                  </Button>
                )}
              </div>
            )}
            <CameraRail
              active={preset}
              onPreset={applyPreset}
              onZoom={(factor) => viewer?.zoomBy(factor)}
              onExport={exportImage ? () => void exportImage() : null}
              disabled={headState !== 'ready'}
            />
            <div className="studio-bottom-float">
              <FaceSelector sources={sources} active={activeSource} onChange={onSourceChange} />
            </div>
            {props.viewportAside}
            {simulating && <SimulationWatermark placement="tiled" className="studio-watermark" />}
            {simulating && <span className="studio-watermark-band">{ui.t.simulation.watermark}</span>}
            {shownStructure && (
              <StructurePopover
                detail={shownStructure}
                onClose={() => {
                  closeStructureParam();
                }}
              />
            )}
          </StudioViewport>
          <div className="studio-phone-bar" role="toolbar" aria-label={t('studio.title')}>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => openPanelParam('camadas')}
              leadingIcon={<Icon icon={Stack} size={16} />}
            >
              {t('studio.panels.layers')}
            </Button>
            {modePanel && (
              <Button variant="ghost" size="sm" onClick={() => openPanelParam('modo')}>
                {t(TAB_LABEL[tab])}
              </Button>
            )}
            <Button
              variant="ghost"
              size="sm"
              onClick={() => openPanelParam('pontos')}
              leadingIcon={<Icon icon={ListBullets} size={16} />}
            >
              {t('studio.panels.points', { count: pointsCount })}
            </Button>
          </div>
        </section>
        <aside className="studio-side studio-side--right" aria-label={t('studio.map.eyebrow')}>
          <IconButton
            className="studio-side__toggle"
            size="sm"
            aria-expanded={rightOpen}
            aria-label={rightOpen ? t('studio.panels.collapseRight') : t('studio.panels.expandRight')}
            icon={<Icon icon={rightOpen ? CaretRight : ListBullets} size={16} />}
            onClick={() => setRightChoice(!rightOpen)}
          />
          {rightOpen && (
            <div className="studio-side__content">
              {modePanel && <div className="studio-mode-side">{modePanel}</div>}
              {rightPanel}
            </div>
          )}
        </aside>
      </div>
      <StudioTimeline items={timeline} arHref={permissions.ar ? arHref : null} />

      <Sheet
        open={phonePanel === 'camadas'}
        onOpenChange={(o) => !o && closePanelParam()}
        title={t('studio.panels.layers')}
        className="studio-sheet"
      >
        <div className="studio-sheet__stack">{leftPanel}</div>
      </Sheet>
      <Sheet
        open={phonePanel === 'pontos'}
        onOpenChange={(o) => !o && closePanelParam()}
        title={t('studio.map.points')}
        className="studio-sheet"
      >
        <div className="studio-sheet__stack">
          {rightPanel}
          <StudioTimeline items={timeline} arHref={permissions.ar ? arHref : null} />
        </div>
      </Sheet>
      <Sheet
        open={phonePanel === 'modo' && modePanel !== null}
        onOpenChange={(o) => !o && closePanelParam()}
        title={t(TAB_LABEL[tab])}
        className="studio-sheet"
      >
        <div className="studio-sheet__stack">{modePanel}</div>
      </Sheet>

      {formOpen && (
        <PointFormOverlay
          open={formOpen}
          mode={editing ? 'edit' : 'new'}
          point={editing}
          anchor={editing ? editing.anchor : (pendingAnchor?.anchor ?? null)}
          regionId={editing ? editing.regionId : (pendingAnchor?.regionId ?? null)}
          regionName={
            editing
              ? regionName(editing.regionId)
              : pendingAnchor?.regionId
                ? regionName(pendingAnchor.regionId)
                : null
          }
          mapping={mapping}
          onClose={closePointParam}
          onSubmit={submitPoint}
          onRemove={removePoint}
        />
      )}
    </Theme>
  );
}

const MODE_TABS: readonly StudioTab[] = ['evolution', 'simulation', 'ar'];

function isPackLayer(id: LayerId): boolean {
  return (PACK_LAYER_IDS as readonly LayerId[]).includes(id);
}

const TAB_LABEL: Record<StudioTab, MessageKey> = {
  anatomy: 'studio.tab.anatomy',
  planning: 'studio.tab.planning',
  evolution: 'studio.tab.evolution',
  ar: 'studio.tab.ar',
  simulation: 'studio.tab.simulation',
};

function structureFromAnchor(
  a: StructureAnchor,
  label: string,
  at: { x: number; y: number } | null,
): StructureDetail {
  return {
    key: `s:${a.id}`,
    layerId: (a.layer as LayerId) in LAYER_COLORS ? (a.layer as LayerId) : 'risk_zones',
    label,
    depthMm: a.depthMm,
    notes: null,
    technique: a.technique,
    riskLevel: a.riskLevel,
    at,
  };
}

function slug(name: string): string {
  return name
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
}

/** Touch-first device (no hover): hints say "Toque" and pick radii grow. */
function useCoarsePointer(): boolean {
  return useMediaQuery('(pointer: coarse)');
}

/** A media query as state (false during server rendering). */
function useMediaQuery(query: string): boolean {
  const subscribe = useCallback(
    (onChange: () => void) => {
      if (typeof matchMedia !== 'function') return () => undefined;
      const list = matchMedia(query);
      list.addEventListener('change', onChange);
      return () => list.removeEventListener('change', onChange);
    },
    [query],
  );
  return useSyncExternalStore(
    subscribe,
    () => typeof matchMedia === 'function' && matchMedia(query).matches,
    () => false,
  );
}

export type { PlannedPointView };
