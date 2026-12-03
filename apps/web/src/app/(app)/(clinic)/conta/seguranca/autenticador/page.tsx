import type { Metadata } from 'next';
import { AccountPage } from '@/features/account/AccountPage';
import { AuthenticatorOverlayRoute } from '@/features/account/routes/AuthenticatorOverlayRoute';
import { getT } from '@/lib/locale';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('account.totp.title') };
}

/** Opened directly (link or reload): "Minha conta" with the overlay over it. */
export default function Page() {
  return (
    <>
      <AccountPage />
      <AuthenticatorOverlayRoute mode="page" />
    </>
  );
}
