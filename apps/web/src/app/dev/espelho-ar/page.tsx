import { notFound } from 'next/navigation';
import { MirrorDemo } from './MirrorDemo';

export const metadata = { title: 'Espelho AR · desenvolvimento' };

/** Web AR Live Muscle Mirror with seed data: development only (end-to-end tests use Chromium's fake camera). */
export default function MirrorDevPage() {
  if (process.env.NODE_ENV === 'production') notFound();
  return <MirrorDemo />;
}
