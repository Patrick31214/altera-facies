import { PortalScreen, LedgerLoader } from '@/features/partners/portal/PortalScreen';

/** Opened directly (notifications link here): the portal with the overlay over it. */
export default function Page() {
  return (
    <>
      <PortalScreen />
      <LedgerLoader mode="page" />
    </>
  );
}
