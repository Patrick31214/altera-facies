import type { ReactNode } from 'react';
import { ClinicShell } from '@/components/shell/ClinicShell';
import { navIcons } from '@/components/shell/icons';
import { CLINIC_NAV_ICONS } from '@/components/shell/modules';

export default function ClinicLayout({ children }: { children: ReactNode }) {
  return <ClinicShell icons={navIcons(CLINIC_NAV_ICONS)}>{children}</ClinicShell>;
}
