import { notFound } from 'next/navigation';
import { CaptureDemo } from './CaptureDemo';

export const metadata = { title: 'Captura guiada · desenvolvimento' };

/** Guided photo capture with seed data: development only (end-to-end tests use Chromium's fake camera). */
export default function CaptureDevPage() {
  if (process.env.NODE_ENV === 'production') notFound();
  return <CaptureDemo />;
}
