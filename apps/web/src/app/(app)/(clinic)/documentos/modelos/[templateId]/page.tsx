import { notFound } from 'next/navigation';
import { Suspense } from 'react';
import { TemplateSheet } from '@/features/documents/TemplateSheet';
import { TemplatesBackdrop } from '@/features/documents/TemplatesBackdrop';
import { UUID } from '@/features/documents/types';

/** Opened directly: the templates page with the template over it. */
export default async function TemplatePage({ params }: PageProps<'/documentos/modelos/[templateId]'>) {
  const { templateId } = await params;
  if (!UUID.test(templateId)) notFound();
  return (
    <Suspense>
      <TemplatesBackdrop />
      <TemplateSheet mode="page" templateId={templateId} />
    </Suspense>
  );
}
