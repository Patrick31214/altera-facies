import type { Metadata } from 'next';
import { PhotosRoute } from '@/features/face3d/pages/routes/PhotosRoute';
import { getT } from '@/lib/locale';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('face3dPages.photos.titleReconstruction') };
}

/** "Novo 3D por fotos" opened directly (shared link, reload): the flow as a page. */
export default async function StudioPhotosPage({ params, searchParams }: PageProps<'/estudio-3d/[patientId]/fotos'>) {
  const [{ patientId }, sp] = await Promise.all([params, searchParams]);
  const sessao = typeof sp.sessao === 'string' ? sp.sessao : null;
  return <PhotosRoute mode="page" flow="reconstruction" patientId={patientId} sessao={sessao} />;
}
