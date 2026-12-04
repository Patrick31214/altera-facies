'use client';

import { clientOnly } from '@/lib/lazy';
import { useState, type ReactNode } from 'react';
import { useUrlParam } from '../studio/urlState';

/*
 * The studio's URL-driven sheets (`?plano=`, `?prontuario=`, `?evolucao=`) load their code the first
 * time their parameter asks for them; once used they stay mounted so they close with their animation.
 */

export const PlanDraftSheet = clientOnly(() => import('./PlanDraftSheet').then((m) => m.PlanDraftSheet));
export const RecordDraftSheet = clientOnly(() => import('./RecordDraftSheet').then((m) => m.RecordDraftSheet));
export const EvolutionSheet = clientOnly(() => import('./EvolutionSheet').then((m) => m.EvolutionSheet));

/** Renders `children` once the URL parameter `param` has been set. */
export function UrlSheetGate({ param, children }: { readonly param: string; readonly children: ReactNode }) {
  const [value] = useUrlParam(param);
  const [used, setUsed] = useState(false);
  if (value !== null && !used) setUsed(true);
  return used || value !== null ? children : null;
}
