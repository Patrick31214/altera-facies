import { PackDetailLoader } from '@/features/founder/face3d/Face3dScreen/PackDetailLoader';

export default async function InterceptedFacePack({ params }: PageProps<'/founder/motor-3d/pacotes/[packId]'>) {
  const { packId } = await params;
  return <PackDetailLoader mode="intercepted" packId={packId} />;
}
