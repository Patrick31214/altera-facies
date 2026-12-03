import type { Metadata } from 'next';
import { AccountPage } from '@/features/account/AccountPage';
import { PasskeyAddOverlayRoute } from '@/features/account/routes/PasskeyAddOverlayRoute';
import { getT } from '@/lib/locale';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('account.passkeys.addTitle') };
}

/** Opened directly (link or reload): "Minha conta" with the overlay over it. */
export default function Page() {
  return (
    <>
      <AccountPage />
      <PasskeyAddOverlayRoute mode="page" />
    </>
  );
}
