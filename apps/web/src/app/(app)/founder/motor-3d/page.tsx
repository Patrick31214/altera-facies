import type { Metadata } from 'next';
import { Face3dScreen } from '@/features/founder/face3d/Face3dScreen/Face3dScreen';
import { getT } from '@/lib/locale';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('face3d.founder.title') };
}

/** The 3D engine, the built-in reference heads and the licensed packs (Build 3B). */
export default function FounderFace3dPage() {
  return <Face3dScreen />;
}
