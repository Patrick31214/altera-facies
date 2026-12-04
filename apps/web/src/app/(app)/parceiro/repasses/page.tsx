import { PortalScreen } from '@/features/partners/portal/PortalScreen/PortalScreen';
import { PortalPayoutsLoader } from '@/features/partners/portal/PortalScreen/PortalPayoutsLoader';

/** Opened directly (notifications link here): the portal with the overlay over it. */
export default function Page() {
  return (
    <>
      <PortalScreen />
      <PortalPayoutsLoader mode="page" />
    </>
  );
}
