'use client';

import { useEffect, useRef, useState, type RefObject } from 'react';
import type * as ViewerExports from '../viewer';
import type { FaceViewer } from '../viewer/FaceViewer';
import type { ViewerStatus } from '../viewer/types';

/** The lazily loaded engine module (three.js lives only in this chunk). */
export type ViewerModule = typeof ViewerExports;

export type ViewerHostState = 'starting' | 'unsupported' | 'failed' | ViewerStatus;

export interface ViewerHandlers {
  onTap?: (x: number, y: number) => void;
  onInteract?: () => void;
}

export interface UseFaceViewer {
  readonly viewer: FaceViewer | null;
  readonly module: ViewerModule | null;
  readonly state: ViewerHostState;
}

/**
 * Creates the WebGL engine on a canvas after the page is interactive: the engine and three.js are fetched with a
 * dynamic import inside the effect, so they never count against the route's first-load JavaScript.
 */
export function useFaceViewer(
  canvasRef: RefObject<HTMLCanvasElement | null>,
  options: { watermarkText: string; locale: 'pt-BR' | 'en' | 'es' },
  handlers: ViewerHandlers,
): UseFaceViewer {
  const [viewer, setViewer] = useState<FaceViewer | null>(null);
  const [module, setModule] = useState<ViewerModule | null>(null);
  const [state, setState] = useState<ViewerHostState>('starting');
  const handlersRef = useRef(handlers);
  useEffect(() => {
    handlersRef.current = handlers;
  });
  const { watermarkText, locale } = options;

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    let cancelled = false;
    let instance: FaceViewer | null = null;
    import('../viewer')
      .then((mod) => {
        if (cancelled) return;
        if (!mod.FaceViewer.isSupported()) {
          setState('unsupported');
          return;
        }
        try {
          instance = new mod.FaceViewer(canvas, {
            watermarkText,
            locale,
            background: null,
            onStatus: (status) => setState(status),
            onTap: (x, y) => handlersRef.current.onTap?.(x, y),
            onInteract: () => handlersRef.current.onInteract?.(),
          });
        } catch (error) {
          setState(error instanceof mod.WebGL2UnavailableError ? 'unsupported' : 'failed');
          return;
        }
        setModule(mod);
        setViewer(instance);
      })
      .catch(() => {
        if (!cancelled) setState('failed');
      });
    return () => {
      cancelled = true;
      instance?.dispose();
      setViewer(null);
    };
  }, [canvasRef, watermarkText, locale]);

  return { viewer, module, state };
}
