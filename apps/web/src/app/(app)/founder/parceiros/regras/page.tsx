import { PartnersScreen, RulesLoader } from '@/features/partners/PartnersScreen';

/** Commission rules and the program, opened directly. */
export default function Page() {
  return (
    <>
      <PartnersScreen kind="partner" />
      <RulesLoader mode="page" kind="partner" />
    </>
  );
}
