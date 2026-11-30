import { PartnersScreen, RulesLoader } from '@/features/partners/PartnersScreen';

/** Commission rules and the program, opened directly. */
export default function Page() {
  return (
    <>
      <PartnersScreen kind="affiliate" />
      <RulesLoader mode="page" kind="affiliate" />
    </>
  );
}
