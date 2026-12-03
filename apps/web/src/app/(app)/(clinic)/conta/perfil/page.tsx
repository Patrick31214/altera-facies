import type { Metadata } from 'next';
import { AccountPage } from '@/features/account/AccountPage';
import { ProfileOverlayRoute } from '@/features/account/routes/ProfileOverlayRoute';
import { getT } from '@/lib/locale';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('account.profile.editTitle') };
}

/** Opened directly (link or reload): "Minha conta" with the overlay over it. */
export default function Page() {
  return (
    <>
      <AccountPage />
      <ProfileOverlayRoute mode="page" />
    </>
  );
}
