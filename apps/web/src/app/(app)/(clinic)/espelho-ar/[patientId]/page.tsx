import type { Metadata } from 'next';
import { MirrorPage } from '@/features/face3d/pages/MirrorPage';
import { Face3dState } from '@/features/face3d/pages/routes/Face3dState';
import { stateOf } from '@/features/face3d/pages/routes/stateOf';
import { face3dContext, isUuid, loadMirror, param } from '@/features/face3d/pages/server';
import { getT } from '@/lib/locale';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('face3dPages.mirror.title') };
}

/** The web AR mirror for a patient (screen 7): web layer packs, the session's planned points, consented recording. */
export default async function PatientMirrorPage({ params, searchParams }: PageProps<'/espelho-ar/[patientId]'>) {
  const [{ patientId }, sp] = await Promise.all([params, searchParams]);
  const { can, selection } = await face3dContext();
  const back = { href: '/espelho-ar', label: 'face3dPages.state.backMirror' } as const;
  if (!selection.clinicId) return <Face3dState title="face3dPages.mirror.title" kind="no_clinic" back={back} />;
  if (!isUuid(patientId)) return <Face3dState title="face3dPages.mirror.title" kind="not_found" back={back} />;
  const sessao = param(sp, 'sessao');
  const loaded = await loadMirror(patientId, sessao, can);
  if (!loaded.ok) return <Face3dState title="face3dPages.mirror.title" kind={stateOf(loaded) ?? 'denied'} back={back} />;
  const d = loaded.data;
  return (
    <MirrorPage
      packs={d.packs}
      patient={d.patient}
      sessionId={d.sessionId}
      sessionNumber={d.sessionNumber}
      professionalName={d.professionalName}
      points={d.points}
      consents={d.consents}
      can={{ record: can.arRecord, consentRecord: can.consentRecord }}
      backHref={`/estudio-3d/${patientId}${d.sessionId ? `?sessao=${d.sessionId}` : ''}`}
    />
  );
}
