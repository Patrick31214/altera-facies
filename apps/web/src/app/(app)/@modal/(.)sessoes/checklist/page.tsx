import { Suspense } from 'react';
import { ChecklistTemplateSheet } from '@/features/sessions/ChecklistTemplateSheet';

/** The Clinical Checklist template over the session (or page) it was opened from. */
export default function InterceptedChecklistTemplate() {
  return (
    <Suspense>
      <ChecklistTemplateSheet mode="intercepted" />
    </Suspense>
  );
}
