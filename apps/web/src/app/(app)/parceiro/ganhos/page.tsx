import { PortalScreen } from '@/features/partners/portal/PortalScreen/PortalScreen';
import { LedgerLoader } from '@/features/partners/portal/PortalScreen/LedgerLoader';

/** Opened directly (notifications link here): the portal with the overlay over it. */
export default function Page() {
  return (
    <>
      <PortalScreen />
      <LedgerLoader mode="page" />
    </>
  );
}
