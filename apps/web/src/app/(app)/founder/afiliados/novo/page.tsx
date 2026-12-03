import { NewPartnerLoader, PartnersScreen } from '@/features/partners/PartnersScreen';

/** "Novo" opened directly: the list with the overlay over it. */
export default function Page() {
  return (
    <>
      <PartnersScreen kind="affiliate" />
      <NewPartnerLoader mode="page" kind="affiliate" />
    </>
  );
}
