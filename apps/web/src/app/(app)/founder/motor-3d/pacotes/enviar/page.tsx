import { Face3dScreen } from '@/features/founder/face3d/Face3dScreen/Face3dScreen';
import { PackUploadOverlay } from '@/features/founder/face3d/PackUpload';

/** "Enviar pacote" opened directly: the 3D engine page with the upload sheet over it. */
export default function FacePackUploadPage() {
  return (
    <>
      <Face3dScreen />
      <PackUploadOverlay mode="page" />
    </>
  );
}
