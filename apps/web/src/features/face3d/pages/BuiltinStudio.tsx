'use client';

import dynamic from 'next/dynamic';
import { EngineLoading } from '@/components/EngineLoading';
import { Button, GlassPanel, Icon, Sheet } from '@af/ui';
import { MagnifyingGlass } from '@af/ui/icons';
import { useMemo } from 'react';
import { useApp } from '@/lib/app-context';
import type { FaceSourceId } from '../model';
import { STUDIO_TABS, type StudioSource, type StudioTab } from '../studio/types';
import { useUrlParam } from '../studio/urlState';
import { ActionError } from './ActionError';
import { muscleChoices } from './choices';
import { PatientSearch } from './PatientSearch';
import { activeSourceOf, headOf } from './studioData';
import type { ApiBuiltinList } from './apiTypes';
import './pages.css';

// Client-only engine (camera, WebGL): loaded after the page is interactive (first-load budget).
const FaceStudio = dynamic(() => import('../studio/FaceStudio').then((m) => m.FaceStudio), {
  ssr: false,
  loading: () => <EngineLoading height="100%" />,
});

export interface BuiltinStudioProps {
  /** null: the person may not use the reference models (or the plan does not include the Studio). */
  readonly builtin: ApiBuiltinList['items'] | null;
  readonly builtinError: string | null;
  readonly canSearchPatients: boolean;
  readonly canAr: boolean;
}

/**
 * /estudio-3d: the Studio on the platform's reference heads (female and male), to explain treatments without any
 * photo of the patient, and the patient search that opens a patient's own Studio. Models whose licensed pack is not
 * installed show "Em breve" (law 14); nothing is synthesised in their place.
 */
export function BuiltinStudio({ builtin, builtinError, canSearchPatients, canAr }: BuiltinStudioProps) {
  const { t } = useApp();
  const [tabParam, openTab] = useUrlParam('aba');
  const [faceParam, openFace] = useUrlParam('rosto');
  const [searchParam, openSearch, closeSearch] = useUrlParam('buscar');
  const tab: StudioTab = STUDIO_TABS.includes(tabParam as StudioTab) ? (tabParam as StudioTab) : 'anatomy';

  const sources = useMemo<StudioSource[]>(
    () =>
      (['model_female', 'model_male'] as const).map((id) => {
        const label = t(id === 'model_female' ? 'face3d.source.model_female' : 'face3d.source.model_male');
        // Not allowed to use the reference models: unavailable here (never "Em breve", which means not built).
        if (!builtin) return { id, status: 'not_available', label };
        const item = builtin.find((b) => b.id === id);
        if (!item) return { id, status: 'not_installed', label };
        if (item.status === 'ready' && item.head) return { id, status: 'ready', head: headOf(item.head), label };
        if (item.status === 'processing') return { id, status: 'processing', label };
        if (item.status === 'failed') return { id, status: 'not_available', label };
        return { id, status: 'not_installed', label };
      }),
    [builtin, t],
  );
  const active = activeSourceOf(sources, faceParam);

  return (
    <div className="f3p-theatre">
      <FaceStudio
        patient={null}
        backHref="/inicio"
        sources={sources}
        activeSource={active}
        onSourceChange={(s: FaceSourceId) => openFace(s)}
        tab={tab}
        onTabChange={(next) => openTab(next)}
        mapping={{
          sessionLabel: null,
          points: [],
          costs: null,
          history: [],
          editable: false,
          products: [],
          depths: [],
          techniques: [],
          muscles: muscleChoices(t),
        }}
        safety={null}
        timeline={[]}
        evolution={null}
        permissions={{
          editPoints: false,
          saveMap: false,
          present: false,
          compareSessions: false,
          simulate: true,
          viewCosts: false,
          exportImage: true,
          ar: canAr,
        }}
        arHref={canAr ? '/espelho-ar' : null}
        viewportAside={
          canSearchPatients || builtinError ? (
            <div className="f3p-aside">
              {builtinError && (
                <GlassPanel intensity="strong" padding="sm">
                  <ActionError error={{ code: builtinError }} />
                </GlassPanel>
              )}
              {canSearchPatients && (
                <GlassPanel intensity="strong" padding="sm" eyebrow={t('face3dPages.builtin.patientEyebrow')}>
                  <p className="f3p-muted">{t('face3dPages.builtin.patientBody')}</p>
                  <div className="f3p-aside__actions">
                    <Button size="sm" variant="nacre" leadingIcon={<Icon icon={MagnifyingGlass} />} onClick={() => openSearch('1')}>
                      {t('face3dPages.builtin.openPatient')}
                    </Button>
                  </div>
                </GlassPanel>
              )}
            </div>
          ) : null
        }
      />
      <Sheet
        open={searchParam !== null && canSearchPatients}
        onOpenChange={(o) => !o && closeSearch()}
        title={t('face3dPages.builtin.searchTitle')}
        description={t('face3dPages.builtin.searchBody')}
      >
        {searchParam !== null && <PatientSearch basePath="/estudio-3d" />}
      </Sheet>
    </div>
  );
}
