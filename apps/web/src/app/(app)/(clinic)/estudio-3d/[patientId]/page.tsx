import type { Metadata } from 'next';
import { PatientStudio } from '@/features/face3d/pages/PatientStudio';
import { Face3dState } from '@/features/face3d/pages/routes/Face3dState';
import { stateOf } from '@/features/face3d/pages/routes/stateOf';
import { face3dContext, isUuid, loadPatientStudio } from '@/features/face3d/pages/server';
import { getT } from '@/lib/locale';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('face3dPages.studio.title') };
}

/**
 * A patient's 3D Face Studio (screen 2). URL: `rosto` (face source), `reconstrucao` (a specific head), `sessao`
 * (the session whose Smart Face Map is shown), `aba` (mode), and the overlays' own parameters.
 */
export default async function PatientStudioPage({ params, searchParams }: PageProps<'/estudio-3d/[patientId]'>) {
  const [{ patientId }, sp] = await Promise.all([params, searchParams]);
  const { can, selection } = await face3dContext();
  const back = { href: '/estudio-3d', label: 'face3dPages.state.backStudio' } as const;
  if (!selection.clinicId) return <Face3dState title="face3dPages.studio.title" kind="no_clinic" back={back} />;
  if (!isUuid(patientId)) return <Face3dState title="face3dPages.studio.title" kind="not_found" back={back} />;
  const loaded = await loadPatientStudio(patientId, sp, can, selection.clinicId);
  if (!loaded.ok) return <Face3dState title="face3dPages.studio.title" kind={stateOf(loaded) ?? 'denied'} back={back} />;
  return <PatientStudio patientId={patientId} data={loaded.data} can={can} now={new Date().toISOString()} />;
}
