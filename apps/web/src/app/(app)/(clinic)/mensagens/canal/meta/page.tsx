import { Suspense } from 'react';
import { MetaCallback } from '@/features/messaging/MetaCallback';

/** Return address of Meta's Embedded Signup (the clinic's own WhatsApp number). */
export default function MetaReturnPage() {
  return (
    <Suspense>
      <MetaCallback />
    </Suspense>
  );
}
