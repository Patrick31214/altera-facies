import { Suspense } from 'react';
import { TemplateSheet } from '@/features/documents/TemplateSheet';

export default function Page() {
  return (
    <Suspense>
      <TemplateSheet mode="intercepted" templateId={null} />
    </Suspense>
  );
}
