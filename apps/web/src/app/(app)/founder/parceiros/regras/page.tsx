import { PartnersScreen } from '@/features/partners/PartnersScreen/PartnersScreen';
import { RulesLoader } from '@/features/partners/PartnersScreen/RulesLoader';

/** Commission rules and the program, opened directly. */
export default function Page() {
  return (
    <>
      <PartnersScreen kind="partner" />
      <RulesLoader mode="page" kind="partner" />
    </>
  );
}
