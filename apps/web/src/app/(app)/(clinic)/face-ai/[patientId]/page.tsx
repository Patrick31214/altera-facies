import type { Metadata } from 'next';
import { FaceAiPage } from '@/features/face3d/pages/FaceAiPage';
import { Face3dState } from '@/features/face3d/pages/routes/Face3dState';
import { stateOf } from '@/features/face3d/pages/routes/stateOf';
import { face3dContext, isUuid, loadFaceAi } from '@/features/face3d/pages/server';
import { getT } from '@/lib/locale';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('faceAi.title') };
}

/** Face AI · analysis and proposals of one patient (screen 3). `plano=<tier>` opens the plan draft over it. */
export default async function PatientFaceAiPage({ params }: PageProps<'/face-ai/[patientId]'>) {
  const { patientId } = await params;
  const { can, selection } = await face3dContext();
  const back = { href: '/face-ai', label: 'face3dPages.state.backFaceAi' } as const;
  if (!selection.clinicId) return <Face3dState title="faceAi.title" kind="no_clinic" back={back} />;
  if (!isUuid(patientId)) return <Face3dState title="faceAi.title" kind="not_found" back={back} />;
  const loaded = await loadFaceAi(patientId, can);
  if (!loaded.ok) return <Face3dState title="faceAi.title" kind={stateOf(loaded) ?? 'denied'} back={back} />;
  const d = loaded.data;
  return (
    <FaceAiPage
      patientId={patientId}
      patientName={d.patientName}
      data={d.faceAi}
      inputs={d.inputs}
      currency={d.currency}
      prices={d.prices}
      consents={d.consents}
      can={{
        analyse: can.faceAiCreate,
        explain: can.faceAiRead,
        photos: can.photoCreate,
        plan: can.planWrite,
        studio: can.reconstructionRead,
        consentRecord: can.consentRecord,
      }}
    />
  );
}
