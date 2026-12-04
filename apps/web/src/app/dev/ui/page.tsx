import { notFound } from 'next/navigation';
import { GalleryLoader } from './GalleryLoader';

export const metadata = { title: 'Nacre · UI gallery' };

/** The component gallery: development only. */
export default function UiGalleryPage() {
  if (process.env.NODE_ENV === 'production') notFound();
  return <GalleryLoader />;
}
