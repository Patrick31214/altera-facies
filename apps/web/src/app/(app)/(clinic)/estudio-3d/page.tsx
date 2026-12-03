import type { Metadata } from 'next';
import { BuiltinStudio } from '@/features/face3d/pages/BuiltinStudio';
import { Face3dState } from '@/features/face3d/pages/routes/Face3dState';
import { attempt, face3dContext } from '@/features/face3d/pages/server';
import { serverApi } from '@/lib/api/server';
import { getT } from '@/lib/locale';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('face3dPages.studio.title') };
}

/** 3D Face Studio on the reference models (no patient), with the patient search that opens a patient's Studio. */
export default async function StudioPage() {
  const { can, selection } = await face3dContext();
  if (!selection.orgId) return <Face3dState title="face3dPages.studio.title" kind="no_clinic" />;
  const api = await serverApi();
  const builtin = can.builtinRead ? await attempt(api.GET('/face3d/builtin-models', { params: { query: { include: 'head' } } })) : null;
  return (
    <BuiltinStudio
      builtin={builtin?.ok ? builtin.data.items : null}
      builtinError={builtin && !builtin.ok ? builtin.code : null}
      canSearchPatients={can.patientRead && can.reconstructionRead}
      canAr={can.arUse}
    />
  );
}
