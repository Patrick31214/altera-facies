import type { Metadata } from 'next';
import { Suspense } from 'react';
import { ChecklistTemplateSheet } from '@/features/sessions/ChecklistTemplateSheet';
import { getT } from '@/lib/locale';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('sessions.template.title') };
}

/** The unit's Clinical Checklist template, opened directly. */
export default function ChecklistTemplatePage() {
  return (
    <Suspense>
      <ChecklistTemplateSheet mode="page" />
    </Suspense>
  );
}
