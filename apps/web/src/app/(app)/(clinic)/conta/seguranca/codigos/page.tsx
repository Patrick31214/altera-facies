import type { Metadata } from 'next';
import { AccountPage } from '@/features/account/AccountPage';
import { RecoveryCodesOverlayRoute } from '@/features/account/routes/RecoveryCodesOverlayRoute';
import { getT } from '@/lib/locale';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('account.codes.title') };
}

/** Opened directly (link or reload): "Minha conta" with the overlay over it. */
export default function Page() {
  return (
    <>
      <AccountPage />
      <RecoveryCodesOverlayRoute mode="page" />
    </>
  );
}
