import type { Metadata } from 'next';
import { AccountPage } from '@/features/account/AccountPage';
import { PasswordOverlayRoute } from '@/features/account/routes/PasswordOverlayRoute';
import { getT } from '@/lib/locale';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('account.password.title') };
}

/** Opened directly (link or reload): "Minha conta" with the overlay over it. */
export default function Page() {
  return (
    <>
      <AccountPage />
      <PasswordOverlayRoute mode="page" />
    </>
  );
}
