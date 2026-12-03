import type { Metadata } from 'next';
import { Suspense } from 'react';
import { TemplatesPage } from '@/features/documents/TemplatesPage';
import { getT } from '@/lib/locale';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('documents.templates.title') };
}

export default function DocumentTemplatesPage() {
  return (
    <Suspense>
      <TemplatesPage />
    </Suspense>
  );
}
