import type { Metadata } from 'next';
import { PhotosRoute } from '@/features/face3d/pages/routes/PhotosRoute';
import { getT } from '@/lib/locale';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('face3dPages.photos.titleStandardized') };
}

/** Standardized and expression photos for Face AI, opened directly: the flow as a page. */
export default async function FaceAiPhotosPage({ params, searchParams }: PageProps<'/face-ai/[patientId]/fotos'>) {
  const [{ patientId }, sp] = await Promise.all([params, searchParams]);
  const sessao = typeof sp.sessao === 'string' ? sp.sessao : null;
  return <PhotosRoute mode="page" flow="standardized" patientId={patientId} sessao={sessao} />;
}
