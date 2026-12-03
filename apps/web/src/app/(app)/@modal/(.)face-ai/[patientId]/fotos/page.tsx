import { PhotosRoute } from '@/features/face3d/pages/routes/PhotosRoute';

/** Standardized photos opened from Face AI: a sheet over it (closing returns exactly there). */
export default async function InterceptedFaceAiPhotos({ params, searchParams }: PageProps<'/face-ai/[patientId]/fotos'>) {
  const [{ patientId }, sp] = await Promise.all([params, searchParams]);
  const sessao = typeof sp.sessao === 'string' ? sp.sessao : null;
  return <PhotosRoute mode="intercepted" flow="standardized" patientId={patientId} sessao={sessao} />;
}
