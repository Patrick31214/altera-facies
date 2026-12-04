import { PortalScreen } from '@/features/partners/portal/PortalScreen/PortalScreen';
import { TaxLoader } from '@/features/partners/portal/PortalScreen/TaxLoader';

/** Opened directly (notifications link here): the portal with the overlay over it. */
export default function Page() {
  return (
    <>
      <PortalScreen />
      <TaxLoader mode="page" />
    </>
  );
}
