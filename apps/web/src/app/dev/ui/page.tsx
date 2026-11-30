import { notFound } from 'next/navigation';
import { Gallery } from '@af/ui/gallery';

export const metadata = { title: 'Nacre · UI gallery' };

/** The component gallery: development only. */
export default function UiGalleryPage() {
  if (process.env.NODE_ENV === 'production') notFound();
  return <Gallery />;
}
