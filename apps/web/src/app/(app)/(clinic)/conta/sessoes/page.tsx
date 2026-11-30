import type { Metadata } from 'next';
import { SessionsPage } from '@/features/account/SessionsPage';
import { getT } from '@/lib/locale';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('account.sessions.title') };
}

export default SessionsPage;
