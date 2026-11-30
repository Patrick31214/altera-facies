import type { ReactNode } from 'react';
import { Suspense } from 'react';
import { InboxShell } from '@/features/messaging/InboxShell';

/** The inbox list stays mounted while conversations and overlays open beside it (law 11). */
export default function InboxLayout({ children }: { children: ReactNode }) {
  return (
    <Suspense>
      <InboxShell>{children}</InboxShell>
    </Suspense>
  );
}
