import { NewPartnerLoader } from '@/features/partners/PartnersScreen/NewPartnerLoader';
import { PartnersScreen } from '@/features/partners/PartnersScreen/PartnersScreen';

/** "Novo" opened directly: the list with the overlay over it. */
export default function Page() {
  return (
    <>
      <PartnersScreen kind="affiliate" />
      <NewPartnerLoader mode="page" kind="affiliate" />
    </>
  );
}
