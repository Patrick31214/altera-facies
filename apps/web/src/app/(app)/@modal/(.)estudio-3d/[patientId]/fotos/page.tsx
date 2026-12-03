import { PhotosRoute } from '@/features/face3d/pages/routes/PhotosRoute';

/** "Novo 3D por fotos" opened from the Studio: a sheet over it (closing returns exactly there). */
export default async function InterceptedStudioPhotos({ params, searchParams }: PageProps<'/estudio-3d/[patientId]/fotos'>) {
  const [{ patientId }, sp] = await Promise.all([params, searchParams]);
  const sessao = typeof sp.sessao === 'string' ? sp.sessao : null;
  return <PhotosRoute mode="intercepted" flow="reconstruction" patientId={patientId} sessao={sessao} />;
}
