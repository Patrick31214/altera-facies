import type { Metadata } from 'next';
import { MirrorPage } from '@/features/face3d/pages/MirrorPage';
import { Face3dState } from '@/features/face3d/pages/routes/Face3dState';
import { stateOf } from '@/features/face3d/pages/routes/stateOf';
import { face3dContext, loadMirror } from '@/features/face3d/pages/server';
import { getT } from '@/lib/locale';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('face3dPages.mirror.title') };
}

/** The web AR mirror with the installed layer packs only (no patient: no plan and no recording). */
export default async function MirrorIndexPage() {
  const { can, selection } = await face3dContext();
  if (!selection.clinicId) return <Face3dState title="face3dPages.mirror.title" kind="no_clinic" />;
  const loaded = await loadMirror(null, null, can);
  if (!loaded.ok) return <Face3dState title="face3dPages.mirror.title" kind={stateOf(loaded) ?? 'denied'} back={{ href: '/estudio-3d', label: 'face3dPages.state.backStudio' }} />;
  return (
    <MirrorPage
      packs={loaded.data.packs}
      patient={null}
      sessionId={null}
      sessionNumber={null}
      professionalName={null}
      points={[]}
      consents={null}
      can={{ record: false, consentRecord: false }}
      backHref="/estudio-3d"
    />
  );
}
