import type { ReactNode } from 'react';
import { NoClinic } from '@/components/NoClinic';
import { PortalShell } from '@/components/shell/PortalShell';
import { activePatient, getHome, requirePortalSession } from '@/lib/api/server';

/**
 * The signed-in portal: the shell (clinic header, notifications, bottom tabs on phones, side
 * navigation on larger screens) around every section. Badges come from the home summary of the
 * clinic shown now (one request, shared with the home page).
 */
export default async function PortalLayout({ children }: { children: ReactNode }) {
  const session = await requirePortalSession();
  const patient = await activePatient();
  if (!patient) return <NoClinic />;
  const home = await getHome(patient.patientId);
  return (
    <PortalShell
      clinics={session.clinics}
      counts={{
        messages: home?.messages.unread ?? 0,
        care: home?.care.filter((c) => c.awaitingAnswer).length ?? 0,
        notifications: home?.notificationsUnread ?? 0,
      }}
    >
      {children}
    </PortalShell>
  );
}
