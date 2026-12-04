import type { Metadata } from 'next';
import { PhotoGallery } from '@/components/photos/PhotoGallery';
import { activePatient, load, serverApi } from '@/lib/api/server';
import { getT } from '@/lib/locale';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('photos.title') };
}

/** "Minha evolução": the standardized photos the clinic chose to show the patient. */
export default async function PhotosPage() {
  const patient = (await activePatient())!;
  const api = await serverApi();
  const [page, t] = await Promise.all([load(api.GET('/portal/patients/{patientId}/photos', { params: { path: { patientId: patient.patientId }, query: {} } })), getT()]);
  return (
    <div className="page">
      <div>
        <h1 className="portal-title">{t('photos.title')}</h1>
        <p className="muted">{t('photos.subtitle')}</p>
      </div>
      <PhotoGallery first={page ?? { items: [], nextCursor: null }} />
    </div>
  );
}
