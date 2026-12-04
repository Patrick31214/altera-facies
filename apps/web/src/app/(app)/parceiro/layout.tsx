import type { ReactNode } from 'react';
import { PortalShell } from '@/features/partners/portal/PortalShell';

/** The partner portal (Build 4): its own light shell, mobile first. */
export default function PartnerLayout({ children }: { children: ReactNode }) {
  return <PortalShell>{children}</PortalShell>;
}
