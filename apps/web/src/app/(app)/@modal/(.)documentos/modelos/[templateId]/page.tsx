import { notFound } from 'next/navigation';
import { Suspense } from 'react';
import { TemplateSheet } from '@/features/documents/TemplateSheet';
import { UUID } from '@/features/documents/types';

export default async function Page({ params }: PageProps<'/documentos/modelos/[templateId]'>) {
  const { templateId } = await params;
  if (!UUID.test(templateId)) notFound();
  return (
    <Suspense>
      <TemplateSheet mode="intercepted" templateId={templateId} />
    </Suspense>
  );
}
