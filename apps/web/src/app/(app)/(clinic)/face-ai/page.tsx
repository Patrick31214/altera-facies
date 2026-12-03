import { Card, TopBar } from '@af/ui';
import type { Metadata } from 'next';
import { ClinicTopActions } from '@/components/shell/ClinicShell';
import { PatientSearch } from '@/features/face3d/pages/PatientSearch';
import { Face3dState } from '@/features/face3d/pages/routes/Face3dState';
import { face3dContext } from '@/features/face3d/pages/server';
import { getT } from '@/lib/locale';
import '@/features/face3d/pages/pages.css';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('faceAi.title') };
}

/** Face AI: choose the patient whose analysis and proposals to open. */
export default async function FaceAiSearchPage() {
  const [t, { can, selection }] = await Promise.all([getT(), face3dContext()]);
  if (!selection.orgId) return <Face3dState title="faceAi.title" kind="no_clinic" />;
  if (!can.faceAiRead || !can.patientRead) return <Face3dState title="faceAi.title" kind="denied" />;
  return (
    <div className="page">
      <TopBar title={t('faceAi.title')} subtitle={t('face3dPages.faceAi.searchSubtitle')} actions={<ClinicTopActions />} />
      <Card eyebrow={t('face3dPages.search.label')}>
        <PatientSearch basePath="/face-ai" />
      </Card>
    </div>
  );
}
