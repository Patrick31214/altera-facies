import type { Metadata } from 'next';
import { Suspense } from 'react';
import { PhotosModule } from '@/features/photos/PhotosModule';
import { getT } from '@/lib/locale';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('photos.module.title') };
}

/** Fotos: the unit's recent photo sessions, filtered in the URL. */
export default function PhotosPage() {
  return (
    <Suspense>
      <PhotosModule />
    </Suspense>
  );
}
