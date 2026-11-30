'use client';

import { Button, CalloutLayer, EmptyState, Icon, Skeleton, Spinner, type CalloutSpec } from '@af/ui';
import { Cube, WarningCircle } from '@phosphor-icons/react';
import { useEffect, useMemo, useState, type ReactNode, type RefObject } from 'react';
import { useApp } from '@/lib/app-context';
import type { FaceViewer } from '../viewer/FaceViewer';
import type { TrackedAnchor, ViewerFrame } from '../viewer/types';
import { layoutCallouts } from './calloutLayout';
import type { ViewerHostState } from './useFaceViewer';

export interface StudioCallout {
  readonly id: string;
  readonly title: string;
  readonly detail?: string;
  readonly color: string;
  /** Planned points outrank structures when a column is full. */
  readonly priority: number;
  readonly onSelect: (at: { x: number; y: number }) => void;
  readonly selectLabel: string;
}

export type HeadState = 'none' | 'loading' | 'ready' | 'error' | 'processing' | 'not_available';

export interface StudioViewportProps {
  readonly canvasRef: RefObject<HTMLCanvasElement | null>;
  readonly viewer: FaceViewer | null;
  readonly viewerState: ViewerHostState;
  readonly headState: HeadState;
  readonly tracked: readonly TrackedAnchor[];
  readonly callouts: readonly StudioCallout[];
  readonly activeCalloutId: string | null;
  /** Accessible name of the 3D ("Rosto 3D de Helena Duarte"). */
  readonly label: string;
  /** The text alternative (rendered visually hidden and referenced by the canvas). */
  readonly description: ReactNode;
  readonly onRetry: () => void;
  /** Floating content over the canvas (hint chip, camera rail, face selector, popovers, watermark). */
  readonly children?: ReactNode;
}

interface FramePositions {
  readonly width: number;
  readonly height: number;
  readonly headX: number;
  readonly headRadius: number;
  readonly byId: ReadonlyMap<string, { x: number; y: number; visible: boolean }>;
}

const EMPTY_FRAME: FramePositions = { width: 0, height: 0, headX: 0, headRadius: 0, byId: new Map() };

function copyFrame(frame: ViewerFrame): FramePositions {
  const byId = new Map<string, { x: number; y: number; visible: boolean }>();
  frame.ids.forEach((id, i) =>
    byId.set(id, { x: frame.x[i]!, y: frame.y[i]!, visible: frame.visible[i] === 1 }),
  );
  return { width: frame.width, height: frame.height, headX: frame.headX, headRadius: frame.headRadius, byId };
}

/**
 * The canvas and everything drawn over it. The canvas fills its box from the first paint (the skeleton sits on
 * top of it until the head is ready), so nothing shifts when the 3D appears.
 */
export function StudioViewport({
  canvasRef,
  viewer,
  viewerState,
  headState,
  tracked,
  callouts,
  activeCalloutId,
  label,
  description,
  onRetry,
  children,
}: StudioViewportProps) {
  const { t } = useApp();
  const [frame, setFrame] = useState<FramePositions>(EMPTY_FRAME);

  useEffect(() => {
    viewer?.setTrackedAnchors(tracked);
  }, [viewer, tracked]);

  useEffect(() => {
    if (!viewer) return;
    return viewer.subscribe((f) => setFrame(copyFrame(f)));
  }, [viewer]);

  const specs = useMemo<CalloutSpec[]>(() => {
    if (frame.width <= 0 || frame.height <= 0 || headState !== 'ready') return [];
    const visible = callouts.filter((c) => frame.byId.get(c.id)?.visible);
    if (visible.length === 0) return [];
    // Labels stand in columns just outside the head's silhouette (the sphere is a little wider than the face).
    const half = frame.headRadius * 0.78;
    const placements = layoutCallouts(
      visible.map((c) => {
        const p = frame.byId.get(c.id)!;
        return { id: c.id, x: p.x, y: p.y, priority: c.priority };
      }),
      {
        width: frame.width,
        height: frame.height,
        centerX: frame.headX,
        headLeft: frame.headX - half,
        headRight: frame.headX + half,
        gap: 24,
      },
    );
    const byId = new Map(callouts.map((c) => [c.id, c]));
    return placements.map((p) => {
      const c = byId.get(p.id)!;
      return {
        id: p.id,
        anchor: { x: (p.anchorX / frame.width) * 100, y: (p.anchorY / frame.height) * 100 },
        label: { x: (p.labelX / frame.width) * 100, y: (p.labelY / frame.height) * 100 },
        title: c.title,
        ...(c.detail ? { detail: c.detail } : {}),
        color: c.color,
        onSelect: () => c.onSelect({ x: p.labelX, y: p.labelY }),
        selectLabel: c.selectLabel,
      };
    });
  }, [frame, callouts, headState]);

  const unsupported = viewerState === 'unsupported';
  const failed = viewerState === 'failed' || headState === 'error' || viewerState === 'error';
  const busy =
    !unsupported &&
    !failed &&
    (viewerState === 'starting' ||
      headState === 'loading' ||
      (viewerState === 'loading' && headState !== 'ready'));
  const restoring = viewerState === 'context-lost';
  return (
    <div className="studio-viewport" data-state={headState} aria-busy={busy || undefined}>
      <CalloutLayer
        callouts={specs}
        {...(activeCalloutId ? { activeId: activeCalloutId } : {})}
        className="studio-callouts"
      >
        <canvas
          ref={canvasRef}
          className="studio-canvas"
          tabIndex={0}
          aria-label={`${label} (${t('studio.viewer.roleDescription')})`}
          aria-describedby="studio-canvas-keys studio-canvas-desc"
          data-testid="studio-canvas"
        />
      </CalloutLayer>
      <p id="studio-canvas-keys" className="af-visually-hidden">
        {t('studio.viewer.keyboard')}
      </p>
      <div id="studio-canvas-desc" className="af-visually-hidden" aria-live="polite">
        {description}
      </div>
      {busy && (
        <div className="studio-viewport__state studio-viewport__state--skeleton" role="status">
          <Skeleton className="studio-viewport__skeleton" radius="md" />
          <span className="studio-viewport__loading">
            <Spinner size={16} label={null} />
            {t('studio.viewer.loading')}
          </span>
        </div>
      )}
      {restoring && (
        <div className="studio-viewport__toast" role="status">
          <Spinner size={14} label={null} />
          {t('studio.viewer.contextLost')}
        </div>
      )}
      {unsupported && (
        <div className="studio-viewport__state" data-testid="studio-no-webgl">
          <EmptyState
            size="roomy"
            icon={<Icon icon={Cube} size={28} />}
            title={t('studio.viewer.noWebgl')}
            description={t('studio.viewer.noWebglHint')}
          />
        </div>
      )}
      {failed && !unsupported && (
        <div className="studio-viewport__state">
          <EmptyState
            size="roomy"
            icon={<Icon icon={WarningCircle} size={28} />}
            title={t('studio.viewer.error')}
            action={
              <Button variant="ghost" size="sm" onClick={onRetry}>
                {t('studio.viewer.retry')}
              </Button>
            }
          />
        </div>
      )}
      {(headState === 'processing' || headState === 'not_available') && !unsupported && (
        <div className="studio-viewport__state">
          <EmptyState
            size="roomy"
            icon={<Icon icon={Cube} size={28} />}
            title={
              headState === 'processing' ? t('studio.viewer.processing') : t('studio.viewer.notAvailable')
            }
          />
        </div>
      )}
      {children}
    </div>
  );
}
