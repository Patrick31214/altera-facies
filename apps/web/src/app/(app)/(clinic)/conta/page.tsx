import type { Metadata } from 'next';
import { AccountPage } from '@/features/account/AccountPage';
import { getT } from '@/lib/locale';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('account.title') };
}

export default AccountPage;
