import { Face3dScreen, PackDetailLoader } from '@/features/founder/face3d/Face3dScreen';

/** A pack opened directly: the 3D engine page with the pack's sheet over it. */
export default async function FacePackPage({ params }: PageProps<'/founder/motor-3d/pacotes/[packId]'>) {
  const { packId } = await params;
  return (
    <>
      <Face3dScreen />
      <PackDetailLoader mode="page" packId={packId} />
    </>
  );
}
