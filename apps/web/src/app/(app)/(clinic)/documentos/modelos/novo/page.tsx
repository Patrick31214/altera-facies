import { Suspense } from 'react';
import { TemplateSheet } from '@/features/documents/TemplateSheet';
import { TemplatesBackdrop } from '@/features/documents/TemplatesBackdrop';

/** Opened directly: the templates page with the new template sheet over it. */
export default function NewTemplatePage() {
  return (
    <Suspense>
      <TemplatesBackdrop />
      <TemplateSheet mode="page" templateId={null} />
    </Suspense>
  );
}
