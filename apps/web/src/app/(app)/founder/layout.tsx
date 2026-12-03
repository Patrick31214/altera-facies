import { notFound } from 'next/navigation';
import type { ReactNode } from 'react';
import { FounderShell } from '@/components/shell/FounderShell';
import { navIcons } from '@/components/shell/icons';
import { FOUNDER_NAV_ICONS } from '@/components/shell/modules';
import { requireSession } from '@/lib/api/server';

/** The Founder console: the Founder and platform-team members only (every page is permission-checked by the API too). */
export default async function FounderLayout({ children }: { children: ReactNode }) {
  const session = await requireSession();
  if (!session.platformAccess) notFound();
  return <FounderShell icons={navIcons(FOUNDER_NAV_ICONS)}>{children}</FounderShell>;
}
